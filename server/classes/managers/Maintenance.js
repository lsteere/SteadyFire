// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MAINTENANCE
// ============================================================================
// Self-maintaining housekeeping, mounted on App.Maintenance. Each sweep:
//   - rolls raw telemetry up into hourly buckets
//   - repairs rows pointing at cids that no longer exist (see CidReferences)
//   - purges old rows from the log tables
//
// All retention lives here rather than as a prune scattered onto each table.
// WHAT is swept — which tables, which column dates a row, which rows are never
// aged out — is schema knowledge, so it is the _LOG_TABLES constant below and
// changes with the code. HOW LONG each keeps is the house's choice:
// config.retention_days (System Settings > Data Retention), read at every sweep,
// so an edit applies at the next one with no reload.
//
// Config (config.json "maintenance", all optional):
//   interval_hours        sweep cadence            (default 6)
//   run_on_start          sweep shortly after boot (default true)
//   initial_delay_seconds delay before that first sweep so startup settles
//                         (default 60)
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { retentionDays } from '../../../shared/Shared.js';
import { Periodic } from '../Periodic.js';
import { sweepCidReferences } from '../storage/CidReferences.js';

// Every table the sweep ages out, and the column that dates its rows. `keep`
// names rows that are never purged whatever their age: a pending timer is a
// promise to act, not history.
const _LOG_TABLES = [
    { table: 'system_log',       ts_column: 'timestamp'   },
    { table: 'event_log',        ts_column: 'timestamp'   },
    { table: 'notification_log', ts_column: 'sent_at'     },
    { table: 'telemetry',        ts_column: 'recorded_at' },
    { table: 'telemetry_rollup', ts_column: 'bucket'      },
    { table: 'timer',            ts_column: 'created_at', keep: "status = 'active'" },
];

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

        const days    = retentionDays(this.App.config?.retention_days);
        const summary = [];
        for (const Log_ of _LOG_TABLES) {
            const purged = await this._pruneTable(Log_, days[Log_.table]);
            if (purged) summary.push(`${Log_.table} -${purged}`);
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

    // Delete one table's rows older than `days`. Returns rows purged.
    async _pruneTable({ table, ts_column, keep }, days) {
        const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
        const spared = keep ? ` AND NOT (${keep})` : '';
        try {
            const res = await this.App.Database.run(
                `DELETE FROM ${table} WHERE ${ts_column} < ?${spared}`, [cutoff]);
            return res?.changes ?? 0;
        } catch (error) {
            log(this.App, 'ERROR', 'Maintenance', `Prune failed for ${table}`, error);
            return 0;
        }
    }
}
