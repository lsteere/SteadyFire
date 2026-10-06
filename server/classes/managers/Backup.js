// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BACKUP
// ============================================================================
// Keeps an adopted removable disk as a bootable copy of this whole system.
// Mounted on App.Backup. Spec: design/Backup_Design.md.
//
// One run is, in order:
//   copy      Host.backup('live')  — or 'adopt', which erases the disk first
//   settle    the database snapshot, every adapter held still, Host.backup('settle')
//   verify    Host.backup('verify') — read-only checks on the copy
// and ends with ONE event_log row (LOG_EVENT.BACKUP), which is also where the
// last outcome and the last good backup are read back from: nothing else is
// stored, and a restart loses only the stage of a run it interrupted.
//
// ★★ AN ADAPTER HELD STILL IS ALWAYS RESUMED. resume() runs in a finally, for
// every adapter whose quiesce was attempted, whatever failed in between. Every
// other way a backup can go wrong only means no backup; this one would leave
// Matter stopped. If resume itself fails, the run says so, and the protocol's
// own subsystem alert is what announces the outage — not a second notice here.
//
// ★ ONE RUN AT A TIME. The root script also refuses a second caller (flock),
// but asking twice is answered here, before anything is spawned.
//
// What this class does NOT decide: which disk is safe to write, whether it is
// big enough, which files may be copied as root. Those are the root script's,
// re-checked on every call, because a check made here and acted on there is a
// check on a different string than the one that runs.
// ============================================================================

import os                  from 'os';
import path                from 'path';
import { promises as fsp } from 'fs';
import { log }             from '../../../shared/Utils.js';
import { LOG_EVENT, ORIGIN, featureOn } from '../../../shared/Shared.js';
import { SLUG }            from '../../../shared/Brand.js';

// How many past runs the Backup card lists.
const _HISTORY_LIMIT = 10;

export class Backup {
    constructor(app) {
        this.App = app;

        // The run in flight, if any, and what it is doing. Memory only.
        this._running    = null;
        this._kind       = null;   // 'adopt' | 'run'
        this._stage      = null;   // the script's STAGE: copying | settling | checking
        this._started_at = null;
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** Switched on in Server Config → Features. Off means no backups at all. */
    get enabled() {
        return featureOn(this.App.config?.features, 'backup');
    }

    /** The adopted disk: { ptuuid, label, size }, or null. */
    get target() {
        return this.App.config?.backup?.target ?? null;
    }

    /**
     * Everything the Backup card shows, cheap enough to poll while a run is in
     * progress: no root call, two indexed reads of event_log.
     */
    async getStatus() {
        const History_ = await this._history();
        const last_good = History_.find(Row => Row.ok)
            ?? await this._lastGood();
        return {
            enabled:      this.enabled,
            db_supported: !!this.App.Database?.can_snapshot,
            target:       this.target,
            running:      !!this._running,
            kind:         this._kind,
            stage:        this._stage,
            started_at:   this._started_at,
            last:         History_[0] ?? null,
            last_good_at: last_good?.at ?? null,
            history:      History_,
        };
    }

    /**
     * What the root script sees: whether this host can do bootable backups at
     * all, how big a disk must be, and every removable disk with a verdict.
     */
    async listDisks() {
        this._requireIdle();
        const Report_ = await this.App.Host.backup('probe', this.target ? [this.target.ptuuid] : []);
        if (!Report_.ok) throw this._error(Report_.code, Report_.message);
        return { host: Report_.host, disks: Report_.disks };
    }

    /**
     * ERASE a disk and make it the backup disk. Answers as soon as the run has
     * started; the copy takes minutes and is followed through getStatus().
     *
     * `serial` and `size` are what the person was shown. The root script
     * refuses if the device no longer matches them.
     */
    adopt({ dev, serial, size, label }, actor) {
        this._requireStartable();
        return this._start('adopt', actor, { dev, serial, size, label });
    }

    /** Copy to the adopted disk now. */
    runNow(actor) {
        this._requireStartable();
        if (!this.target) throw this._error('no_target', 'No backup disk has been chosen.');
        return this._start('run', actor);
    }

    /**
     * Stop using the adopted disk. Nothing is erased: it keeps the last copy,
     * which still boots. Allowed with the feature switched off, so a disk is
     * never stuck adopted.
     */
    async forget() {
        this._requireIdle();
        await this.App.Config.write({ backup: { target: null } });
        return { success: true };
    }

    // ========================================================================
    // THE RUN
    // ========================================================================

    _start(kind, actor, Adopt_ = null) {
        this._kind       = kind;
        this._stage      = 'copying';
        this._started_at = new Date().toISOString();
        const started_ms = Date.now();
        const who        = actor?.email || actor?.user_id || 'system';

        log(this.App, 'INFO', 'Backup', `${kind === 'adopt' ? 'Adopting a disk' : 'Backup started'} (${who})`);

        this._running = (async () => {
            let Outcome_;
            try {
                Outcome_ = await this._sequence(kind, Adopt_);
            } catch (err) {
                Outcome_ = { ok: false, code: err.code ?? 'error', message: err.message };
            }
            Outcome_ = { ...Outcome_, kind, stage: this._stage, duration_ms: Date.now() - started_ms };
            this._record(Outcome_, actor);

            log(this.App, Outcome_.ok ? 'INFO' : 'WARN', 'Backup', Outcome_.ok
                ? `Backup finished in ${Math.round(Outcome_.duration_ms / 1000)}s`
                : `Backup failed while ${this._stage}: ${Outcome_.message}`);
        })().finally(() => {
            this._running    = null;
            this._kind       = null;
            this._stage      = null;
            this._started_at = null;
        });

        return { started: true, kind };
    }

    async _sequence(kind, Adopt_) {
        const Host    = this.App.Host;
        const onStage = (stage) => { this._stage = stage; };
        let ptuuid    = this.target?.ptuuid;

        // ── Copy ────────────────────────────────────────────────────────────
        if (kind === 'adopt') {
            const Report_ = await Host.backup('adopt',
                [Adopt_.dev, Adopt_.serial || '-', String(Adopt_.size)], onStage);
            if (!Report_.ok) return this._failed(Report_);
            ptuuid = Report_.adopted;
            // The disk is erased and holds a copy now, so it is ours from here
            // even if a later step fails: the next run finishes the job.
            await this.App.Config.write({ backup: { target: {
                ptuuid,
                label: Adopt_.label || Adopt_.dev,
                size:  Number(Adopt_.size),
            } } });
        } else {
            const Report_ = await Host.backup('live', [ptuuid], onStage);
            if (!Report_.ok) return this._failed(Report_);
        }

        // ── Settle ──────────────────────────────────────────────────────────
        this._stage = 'settling';
        const snapshot_path = path.join(os.tmpdir(), `${SLUG}-backup-snapshot.db`);
        try {
            const { snapshot, source } = await this.App.Database.snapshotTo(snapshot_path);
            const Specs_ = (await Promise.all(this.App.Adapters.map(Adapter => Adapter.backupSettle())))
                .filter(Boolean);
            const args = [
                ptuuid, '--db', snapshot, source,
                ...Specs_.flatMap(Spec => Spec.paths.flatMap(p => ['--path', p])),
                ...Specs_.flatMap(Spec => Spec.exclude.flatMap(n => ['--exclude', n])),
            ];

            const Attempted_ = [];
            let Report_;
            let resume_error = null;
            try {
                for (const Spec of Specs_) {
                    Attempted_.push(Spec);
                    await Spec.quiesce();
                }
                Report_ = await Host.backup('settle', args, onStage);
            } finally {
                for (const Spec of Attempted_) {
                    try {
                        await Spec.resume();
                    } catch (err) {
                        resume_error = err;
                        log(this.App, 'ERROR', 'Backup', 'Could not restart a protocol after the backup', err);
                    }
                }
            }
            if (resume_error) {
                throw this._error('resume_failed', `A protocol could not be restarted after the copy: ${resume_error.message}`);
            }
            if (!Report_.ok) return this._failed(Report_);
        } finally {
            await fsp.rm(snapshot_path, { force: true }).catch(() => {});
        }

        // ── Verify ──────────────────────────────────────────────────────────
        const Report_ = await Host.backup('verify', [ptuuid], onStage);
        if (!Report_.ok) return { ...this._failed(Report_), checks: Report_.checks };
        return { ok: true, checks: Report_.checks };
    }

    _failed(Report_) {
        return { ok: false, code: Report_.code, message: Report_.message };
    }

    // ========================================================================
    // RECORD — event_log is the only memory of past runs
    // ========================================================================

    _record(Outcome_, actor) {
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.BACKUP,
            source:       'system',
            target_cid:   null,
            new_value:    Outcome_.ok ? 'ok' : 'failed',
            initiated_by: actor ? ORIGIN.UI : ORIGIN.TIMER,
            metadata: {
                kind:        Outcome_.kind,
                stage:       Outcome_.ok ? null : Outcome_.stage,
                code:        Outcome_.ok ? null : Outcome_.code,
                message:     Outcome_.ok ? null : Outcome_.message,
                duration_ms: Outcome_.duration_ms,
                checks:      Outcome_.checks ?? [],
                target:      this.target?.label ?? null,
            },
        });
    }

    async _history() {
        const Rows_ = await this.App.Database.all(
            `SELECT timestamp, new_value, initiated_by, metadata FROM event_log
              WHERE event_type = ? ORDER BY timestamp DESC LIMIT ?`,
            [LOG_EVENT.BACKUP, _HISTORY_LIMIT]);
        return Rows_.map(Backup._row);
    }

    // The last good backup can be older than the history window.
    async _lastGood() {
        const Row = await this.App.Database.get(
            `SELECT timestamp, new_value, initiated_by, metadata FROM event_log
              WHERE event_type = ? AND new_value = 'ok' ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.BACKUP]);
        return Row ? Backup._row(Row) : null;
    }

    static _row(Row) {
        let Meta_ = {};
        try { Meta_ = JSON.parse(Row.metadata ?? '{}') ?? {}; } catch { /* unreadable: show the verdict alone */ }
        return { at: Row.timestamp, ok: Row.new_value === 'ok', by_hand: Row.initiated_by === ORIGIN.UI, ...Meta_ };
    }

    // ========================================================================
    // GUARDS
    // ========================================================================

    _requireIdle() {
        if (this._running) throw this._error('busy', 'A backup is already running.');
    }

    _requireStartable() {
        this._requireIdle();
        if (!this.enabled) throw this._error('disabled', 'Backups are switched off in Server Config → Features.');
        if (!this.App.Database?.can_snapshot) {
            throw this._error('unsupported', 'This database cannot be included in a bootable backup.');
        }
    }

    _error(code, message) {
        const err = new Error(message);
        err.code  = code;
        return err;
    }
}
