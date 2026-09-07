// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MAINTENANCE
// ============================================================================
// Self-maintaining housekeeping, mounted on App.Maintenance. Each sweep:
//   - rolls raw telemetry up into hourly buckets
//   - repairs rows pointing at cids that no longer exist (see CidReferences)
//   - purges old rows from the log tables per the retention_policy table
//
// Rather than scattering a prune onto each table, all retention lives here and
// is driven by data (retention_policy), so windows are tunable without code
// changes and new log streams (e.g. telemetry in Phase 3) join the sweep by
// adding a row.
//
// Retention model (see add_retention_policy.sql):
//   - Each retention_policy row is a rule. A rule with match_column = NULL is
//     the table-wide default; a rule with match_column/match_value set is an
//     override governing only rows where <match_column> = <match_value>.
//   - Rules are evaluated most-specific-first (priority DESC). A row is purged
//     by the highest-priority rule that matches it; once a higher rule has
//     "claimed" a set of rows, lower rules (including the default) exclude them.
//     This lets you keep ERROR diagnostics, or one device's telemetry, far
//     longer than the table default.
//
// Config (config.json "maintenance", all optional):
//   interval_hours        sweep cadence            (default 6)
//   run_on_start          sweep shortly after boot (default true)
//   initial_delay_seconds delay before that first sweep so startup settles
//                         (default 60)
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { Periodic } from '../Periodic.js';
import { sweepCidReferences } from '../storage/CidReferences.js';

// SQL identifiers (table/column names) come from retention_policy and are
// interpolated, not parameterized — Postgres can't bind identifiers. The data
// is admin-controlled, but we still whitelist the shape so a malformed row can
// never inject SQL; a failing identifier just skips the rule.
const _SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class Maintenance {
    // A sweep costs 48 full-table scans plus the retention deletes, so asking for
    // one more often than this is all cost and no answer. See Periodic for why a
    // floor is not optional on a cadence that comes from config.
    static MIN_INTERVAL_SECONDS     = 15 * 60;
    static DEFAULT_INTERVAL_SECONDS =  6 * 60 * 60;

    constructor(app) {
        this.App = app;

        this._Sweep = new Periodic(app, {
            name:            'Maintenance sweep',
            run:             () => this._runSweep(),
            default_seconds: Maintenance.DEFAULT_INTERVAL_SECONDS,
            min_seconds:     Maintenance.MIN_INTERVAL_SECONDS,
        });

        this._initialTimer = null;
        this._readConfig();
    }

    // The cadence is configured in HOURS here and in seconds everywhere else, so
    // the conversion happens at this one boundary. `null` rather than NaN when
    // the key is absent — an omitted key is not a bad value and must not warn.
    _readConfig() {
        const cfg = this.App.config?.maintenance ?? {};
        this._Sweep.setSeconds(cfg.interval_hours == null ? null : cfg.interval_hours * 3600);
        this._runOnStart     =  cfg.run_on_start          ?? true;
        this._initialDelayMs = (cfg.initial_delay_seconds ?? 60) * 1000;
    }

    start() {
        this._Sweep.start();

        if (this._runOnStart && !this._initialTimer) {
            this._initialTimer = setTimeout(() => {
                this._initialTimer = null;
                this._runSweep().catch(() => {});
            }, this._initialDelayMs);
            this._initialTimer.unref?.();
        }

        log(this.App, 'INFO', 'Maintenance',
            `Started - log retention sweep every ${this._Sweep.seconds / 3600}h`);
    }

    stop() {
        this._Sweep.stop();
        if (this._initialTimer) { clearTimeout(this._initialTimer); this._initialTimer = null; }
    }

    // Re-read the sweep cadence from config and re-arm. Called by App.Config
    // after a live config.maintenance edit. Deliberately does NOT fire an
    // immediate sweep (unlike start's run_on_start path) — re-arming the
    // schedule shouldn't cause a surprise prune just because a value changed.
    reload() {
        const wasRunning = this._Sweep.is_running;
        this.stop();
        this._readConfig();

        if (wasRunning) {
            this._Sweep.start();
            log(this.App, 'INFO', 'Maintenance',
                `Reloaded - log retention sweep every ${this._Sweep.seconds / 3600}h`);
        }
    }

    // ========================================================================
    // SWEEP
    // ========================================================================

    async _runSweep() {
        // Downsample raw telemetry into hourly rollups BEFORE pruning, so raw is
        // always preserved in aggregate before retention ages it out.
        await this._rollupTelemetry();

        // Referential integrity: drop rows pointing at cids that no longer exist.
        // Removal cleans up as it goes, so this normally finds nothing — it is the
        // net for debris left by a crash mid-removal, or by a version that predates
        // the reference registry. Same cadence as retention, one housekeeping pass.
        try {
            await sweepCidReferences(this.App, { reason: 'maintenance sweep' });
        } catch (error) {
            log(this.App, 'ERROR', 'Maintenance', 'Reference sweep failed', error);
        }

        let rules;
        try {
            rules = await this.App.Database.all(
                `SELECT * FROM retention_policy
                 WHERE is_active = 1
                 ORDER BY log_table, priority DESC`);
        } catch (error) {
            log(this.App, 'ERROR', 'Maintenance', 'Failed to load retention_policy', error);
            return;
        }
        if (!rules || rules.length === 0) return;

        // Group rules by table, preserving the priority-DESC order.
        const byTable = new Map();
        for (const rule of rules) {
            if (!byTable.has(rule.log_table)) byTable.set(rule.log_table, []);
            byTable.get(rule.log_table).push(rule);
        }

        const summary = [];
        for (const [table, tableRules] of byTable) {
            const purged = await this._pruneTable(table, tableRules);
            if (purged !== null) summary.push(`${table} -${purged}`);
        }

        if (summary.length) {
            log(this.App, 'INFO', 'Maintenance', `Sweep complete: ${summary.join(', ')}`);
        }
    }

    // ========================================================================
    // TELEMETRY ROLLUP
    // ========================================================================

    // Downsample raw telemetry into hourly min/max/avg/count buckets. Only
    // complete (past) hours are rolled — the in-progress hour is left until it
    // closes. A past hour's raw never changes, so ON CONFLICT DO NOTHING makes
    // this idempotent: already-rolled buckets are skipped, new ones inserted
    // (which also rolls up freshly backfilled history on the next sweep).
    async _rollupTelemetry() {
        // Start of the current UTC hour, as ISO — the exclusive upper bound.
        const now = new Date();
        const hourStart = new Date(Date.UTC(
            now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours()
        )).toISOString();

        // Hour bucket label, dialect-resolved by the adapter (PG date_trunc vs
        // SQLite string truncation) — group by the same expression.
        const hourBucket = this.App.Database.bucketExpr('hour', 'recorded_at');

        try {
            const res = await this.App.Database.run(
                `INSERT INTO telemetry_rollup
                     (target_cid, granularity, bucket,
                      min_value, max_value, avg_value, sample_count)
                 SELECT target_cid, 'hour', ${hourBucket},
                        min(value), max(value), avg(value), count(*)
                 FROM telemetry
                 WHERE recorded_at < ?
                 GROUP BY target_cid, ${hourBucket}
                 ON CONFLICT (target_cid, granularity, bucket) DO NOTHING`,
                [hourStart]
            );
            if (res?.changes) {
                log(this.App, 'INFO', 'Maintenance', `Telemetry rollup: +${res.changes} hourly bucket(s)`);
            }
        } catch (error) {
            log(this.App, 'ERROR', 'Maintenance', 'Telemetry rollup failed', error);
        }
    }

    // Prune one table by its rules (already priority DESC). Returns rows purged,
    // or null if the table was skipped (bad identifier / no usable rule).
    async _pruneTable(table, tableRules) {
        if (!_SAFE_IDENT.test(table)) {
            log(this.App, 'WARN', 'Maintenance', `Skipping unsafe table name "${table}"`);
            return null;
        }

        // timestamp_column only needs setting on one rule per table; inherit it.
        const tsColumn = tableRules.find(r => r.timestamp_column)?.timestamp_column;
        if (!tsColumn || !_SAFE_IDENT.test(tsColumn)) {
            log(this.App, 'WARN', 'Maintenance',
                `Skipping ${table} - no valid timestamp_column on any policy row`);
            return null;
        }

        let purged = 0;
        const claimed = [];   // predicates already governed by higher-priority rules

        for (const rule of tableRules) {
            const days = Number(rule.retain_days);
            if (!Number.isFinite(days) || days <= 0) continue;   // guard: never wipe a table

            const where  = [`${tsColumn} < ?`];
            const params = [new Date(Date.now() - days * 86_400_000).toISOString()];

            // This rule's own match (default rule has none → governs everything left).
            let ownClause = null;
            if (rule.match_column) {
                if (!_SAFE_IDENT.test(rule.match_column)) {
                    log(this.App, 'WARN', 'Maintenance',
                        `Skipping policy ${rule.policy_id} - unsafe match_column "${rule.match_column}"`);
                    continue;
                }
                ownClause = `${rule.match_column} = ?`;
                where.push(ownClause);
                params.push(rule.match_value);
            }

            // Exclude rows already claimed by higher-priority rules.
            if (claimed.length) {
                where.push(`NOT (${claimed.map(c => c.clause).join(' OR ')})`);
                for (const c of claimed) params.push(...c.params);
            }

            try {
                const res = await this.App.Database.run(
                    `DELETE FROM ${table} WHERE ${where.join(' AND ')}`, params);
                purged += res?.changes ?? 0;
            } catch (error) {
                log(this.App, 'ERROR', 'Maintenance',
                    `Prune failed for ${table} (policy ${rule.policy_id})`, error);
            }

            // Register this rule so lower-priority rules don't re-govern its rows.
            claimed.push(ownClause
                ? { clause: ownClause, params: [rule.match_value] }
                : { clause: '1 = 1',   params: [] });
        }

        return purged;
    }
}
