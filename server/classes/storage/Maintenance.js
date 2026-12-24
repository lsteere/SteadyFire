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
// changes with the code. HOW LONG each keeps is the server's choice:
// config.retention_days (System Settings > Data Retention), read at every sweep,
// so an edit applies at the next one with no reload.
//
// NIGHTLY (nightly(), started by App.Upkeep after each scheduled backup, or
// at its own time): the database's health — its size and free space, its own
// consistency check, how many rows each log table holds — written as one
// event_log row (LOG_EVENT.DB_CHECK) and shown on System Maintenance's System
// card. ★ It COMPACTS only when that has been earned: free pages at least
// _COMPACT_FREE_SHARE of the file and _COMPACT_MIN_FREE_BYTES, never on a
// database whose check found a problem — which says so to the admins every
// night it is still there (_notify). Nightly, not in this sweep, because
// the SQLite driver is synchronous: the whole server waits while a database
// is checked or compacted, and at night nobody does.
//
// Config (config.json "maintenance", all optional):
//   interval_hours        sweep cadence            (default 6)
//   run_on_start          sweep shortly after boot (default true)
//   initial_delay_seconds delay before that first sweep so startup settles
//                         (default 60)
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { retentionDays, LOG_EVENT, ORIGIN } from '../../../shared/Shared.js';
import { Periodic } from '../Periodic.js';
import { sweepCidReferences } from './CidReferences.js';

// Every table the sweep ages out, and the column that dates its rows. `keep`
// names rows that are never purged whatever their age: a pending timer is a
// promise to act, not history.
//
// ★ `last_per` keeps, for each value of that column, the newest row past the
// cutoff. A reading is stored only when it CHANGES, so that row is what the
// attribute has read ever since: without it, a value steady for longer than raw
// retention would be known nowhere and Sensor History would have nothing to
// draw. It goes when the hourly history does (telemetry_rollup's days), so a
// removed device's last rows still age out.
const _LOG_TABLES = [
    { table: 'system_log',       ts_column: 'timestamp'   },
    { table: 'event_log',        ts_column: 'timestamp'   },
    { table: 'notification_log', ts_column: 'sent_at'     },
    { table: 'telemetry',        ts_column: 'recorded_at', last_per: 'target_cid' },
    { table: 'telemetry_rollup', ts_column: 'bucket'      },
    { table: 'timer',            ts_column: 'created_at', keep: "status = 'active'" },
];

// Compacting rewrites the whole database, so it waits until there is enough
// to give back: a quarter of the file, and at least 20 MB of it.
const _COMPACT_FREE_SHARE     = 0.25;
const _COMPACT_MIN_FREE_BYTES = 20 * 1024 * 1024;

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

        // The last nightly database check, as its event_log row's metadata.
        this._Last_Check_ = null;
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

        this._loadLastCheck().catch(err =>
            log(this.App, 'ERROR', 'Maintenance', 'Could not read the last database check', err));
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
            const purged = await this._pruneTable(Log_, days);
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

    // ========================================================================
    // NIGHTLY — the database's health, and compaction when it is due
    // ========================================================================

    /**
     * Check the database, compact it if it has earned it, refresh its planner
     * statistics, and record what was found. Called by App.Upkeep. Never
     * throws for a failed step: each says so in the record instead.
     */
    async nightly() {
        const Database = this.App.Database;
        const started  = Date.now();
        const Prior_   = this._Last_Check_ ?? {};

        const Space_     = await this._safely('measure the database', () => Database.spaceReport());
        const Integrity_ = await this._safely('check the database', () => Database.checkIntegrity());
        const tables     = await this._rowCounts();

        // Carried forward, so the newest row always says when the last
        // compaction was, however long ago: rows age out of event_log.
        let compacted_at    = Prior_.compacted_at ?? null;
        let reclaimed_bytes = Prior_.reclaimed_bytes ?? null;
        let compact_error   = null;
        let After_          = Space_;

        if (Integrity_?.ok !== false && this._compactDue(Space_)) {
            try {
                const t0 = Date.now();
                await Database.compact();
                After_ = await Database.spaceReport();
                compacted_at    = new Date().toISOString();
                reclaimed_bytes = Math.max(0, Space_.size_bytes - (After_?.size_bytes ?? Space_.size_bytes));
                log(this.App, 'INFO', 'Maintenance',
                    `Database compacted in ${Date.now() - t0} ms: ${Math.round(reclaimed_bytes / 1048576)} MB freed`);
            } catch (err) {
                compact_error = err.message;
                log(this.App, 'WARN', 'Maintenance', 'Database not compacted', err);
            }
        }

        await this._safely('refresh the database statistics', () => Database.optimize());

        const Check_ = {
            checked_at:      new Date().toISOString(),
            dialect:         Database.dialect,
            size_bytes:      After_?.size_bytes ?? null,
            free_bytes:      After_?.free_bytes ?? null,
            integrity:       Integrity_ ? (Integrity_.ok ? 'ok' : 'problem') : null,
            integrity_detail: Integrity_?.detail ?? null,
            tables,
            compacted_at,
            reclaimed_bytes,
            compact_error,
            duration_ms:     Date.now() - started,
        };
        this._Last_Check_ = Check_;
        if (Check_.integrity === 'problem') {
            log(this.App, 'ERROR', 'Maintenance', `The database check found a problem: ${Check_.integrity_detail}`);
        }
        this._notify(Check_, Prior_);
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.DB_CHECK,
            source:       'system',
            target_cid:   null,
            new_value:    Check_.integrity ?? 'unchecked',
            initiated_by: ORIGIN.TIMER,
            metadata:     Check_,
        });
        return Check_;
    }

    // ★ EVERY NIGHT THE CHECK FINDS A PROBLEM SAYS SO, with what it found —
    // database.integrity, "Database Problem Found" (migration 5019) — and the
    // first night it passes after one sends database.integrity_ok. A warning
    // on the Monitor alone is seen only by someone who looks. Backup's rule.
    _notify(Check_, Prior_) {
        const key = Check_.integrity === 'problem' ? 'database.integrity'
                  : Check_.integrity === 'ok' && Prior_.integrity === 'problem' ? 'database.integrity_ok'
                  : null;
        if (!key) return;
        // quick_check's own words carry no full stop; the notice's sentence goes on.
        const detail = (Check_.integrity_detail ?? '').replace(/[.\s]*$/, '.');
        this.App.Notification?.fireSystem(key, key === 'database.integrity' ? { message: detail } : {})
            .catch(err => log(this.App, 'ERROR', 'Maintenance', `Could not send the ${key} notice`, err));
    }

    /**
     * What System Maintenance's System card shows: the last nightly check, with
     * the size and free space read now (two PRAGMAs — cheap) and whether
     * tonight would compact.
     */
    async databaseReport() {
        const Database = this.App.Database;
        const Space_   = await this._safely('measure the database', () => Database.spaceReport(), 'DEBUG');
        return {
            dialect:      Database?.dialect ?? null,
            can_compact:  !!Database?.can_compact,
            size_bytes:   Space_?.size_bytes ?? null,
            free_bytes:   Space_?.free_bytes ?? null,
            compact_due:  this._compactDue(Space_),
            last_check:   this._Last_Check_,
        };
    }

    /** Gaps for the `database` subsystem: a check that found a problem. */
    databaseGaps() {
        return this._Last_Check_?.integrity === 'problem' ? ['database_integrity'] : [];
    }

    _compactDue(Space_) {
        if (!this.App.Database?.can_compact || Space_?.free_bytes == null || !Space_.size_bytes) return false;
        return Space_.free_bytes >= _COMPACT_MIN_FREE_BYTES
            && Space_.free_bytes / Space_.size_bytes >= _COMPACT_FREE_SHARE;
    }

    // Rows in every table the sweep ages out — what grows, and what retention
    // keeps in check. A table that cannot be counted is left out.
    async _rowCounts() {
        const Counts_ = [];
        for (const { table } of _LOG_TABLES) {
            const Row = await this._safely(`count ${table}`, () =>
                this.App.Database.get(`SELECT COUNT(*) AS n FROM ${table}`));
            if (Row) Counts_.push({ table, rows: Number(Row.n) });
        }
        return Counts_;
    }

    async _loadLastCheck() {
        const Row = await this.App.Database.get(
            `SELECT metadata FROM event_log WHERE event_type = ? ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.DB_CHECK]);
        if (!Row) return;
        try { this._Last_Check_ = JSON.parse(Row.metadata); } catch { /* unreadable: checked again tonight */ }
    }

    async _safely(what, fn, level = 'WARN') {
        try {
            return await fn();
        } catch (err) {
            log(this.App, level, 'Maintenance', `Could not ${what}`, err);
            return null;
        }
    }

    // Delete one table's rows older than its days in `days`. Returns rows purged.
    async _pruneTable({ table, ts_column, keep, last_per }, days) {
        const cutoffOf = (name) => new Date(Date.now() - days[name] * 86_400_000).toISOString();
        const cutoff   = cutoffOf(table);
        const params   = [cutoff];
        let where = `${ts_column} < ?`;
        if (keep) where += ` AND NOT (${keep})`;
        if (last_per) {
            where += ` AND (${ts_column} < ? OR EXISTS (
                SELECT 1 FROM ${table} newer
                 WHERE newer.${last_per} = ${table}.${last_per}
                   AND newer.${ts_column} > ${table}.${ts_column}
                   AND newer.${ts_column} < ?))`;
            params.push(cutoffOf('telemetry_rollup'), cutoff);
        }
        try {
            const res = await this.App.Database.run(`DELETE FROM ${table} WHERE ${where}`, params);
            return res?.changes ?? 0;
        } catch (error) {
            log(this.App, 'ERROR', 'Maintenance', `Prune failed for ${table}`, error);
            return 0;
        }
    }
}
