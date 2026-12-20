// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// UPKEEP — the nightly upkeep, in one order
// ============================================================================
// Mounted on App.Upkeep. ONE place says what follows what each night, so no
// step knows the next (user decision, 2026-11-25):
//
//   0. the bootable backup, when one is scheduled — its end starts the rest
//      (Backup._thenUpkeep), whatever its outcome
//   1. the database: checked, compacted when it has earned it, its statistics
//      recorded (Maintenance.nightly)
//   2. the operating system's updates, when switched on (OsUpdates.runScheduled)
//
// Backup first, so a fresh copy exists before anything rewrites the database or
// the system; the database before the updates, because those can restart this
// server or the whole machine.
//
// WHEN: after each scheduled backup. With none scheduled, at the OS updates'
// own time — or at UPKEEP_TIME_SPEC_DEFAULT (3:00 AM) while they are off, or
// when their time has no day picked (then the database is still looked after
// nightly, and the updates wait for Update now). No setting of its own.
// The timer stays armed either way and does nothing at its edge while a backup
// is scheduled, so a backup started or paused needs no re-arming here.
// ============================================================================

import { log }                     from '../../../shared/Utils.js';
import { UPKEEP_TIME_SPEC_DEFAULT } from '../../../shared/Shared.js';
import { isMissedEdge }            from '../../../shared/Day.js';

const _TIMER_KEY = 'upkeep.schedule';

export class Upkeep {
    constructor(app) {
        this.App = app;
        this._running = null;
        this._next_at = null;
        // Whether the armed time is the OS updates' own, so its edge runs them.
        this._updates_due = false;
    }

    start() { this.rearm(); }

    stop() { this.App.Timer?.cancelCountdown(_TIMER_KEY); }

    /** Is the upkeep running? A server update refuses to start meanwhile. */
    get running() {
        return !!this._running;
    }

    /** When the updates next run at a time of their own, or null (none, or after the backup instead). */
    get updates_next_at() {
        return this._updates_due ? this._next_at : null;
    }

    /**
     * Arm the next time the upkeep runs without a backup to follow. Safe to
     * call any time: arming over the same key replaces it. Re-armed on a
     * save of the OS updates' switch or time, and with every clock-driven input.
     */
    rearm() {
        this.App.Timer?.cancelCountdown(_TIMER_KEY);
        this._next_at = null;
        this._updates_due = false;

        const Engine  = this.App.ScheduleDoEngine;
        const Updates = this.App.OsUpdates;
        const now     = new Date();
        let next = Updates?.enabled && Updates.available ? Engine?.nextMomentEdge(Updates.time_spec, now) : null;
        this._updates_due = !!next;
        next = next ?? Engine?.nextMomentEdge(UPKEEP_TIME_SPEC_DEFAULT, now);
        if (!next) {
            log(this.App, 'WARN', 'Upkeep', 'The nightly upkeep has no upcoming time — not armed');
            return;
        }
        this._next_at = this.App.Timer.startCountdown(_TIMER_KEY, next.at, Fire_ => this._scheduled(Fire_));
        log(this.App, 'INFO', 'Upkeep', `Next nightly upkeep at ${this._next_at}${this._updates_due ? ' (with OS updates)' : ''}`);
    }

    // While a backup is scheduled, its end starts the upkeep, so this edge does
    // nothing. A time reached long after it came (a stale clock put right) is
    // skipped: the server would stop for the database check in the day.
    _scheduled({ late_ms = 0 } = {}) {
        const with_updates = this._updates_due;
        this.rearm();
        if (this.App.Backup?.nextScheduledAt()) return;
        if (isMissedEdge(late_ms)) {
            log(this.App, 'INFO', 'Upkeep', 'Nightly upkeep skipped — the server reached its time late');
            return;
        }
        this._run({ trigger: 'schedule', with_updates });
    }

    /** Called by Backup.js once a SCHEDULED backup has ended, whatever its outcome. */
    afterBackup() {
        this._run({ trigger: 'backup', with_updates: true });
    }

    _run({ trigger, with_updates }) {
        if (this._running) {
            log(this.App, 'INFO', 'Upkeep', 'Nightly upkeep not started — it is already running');
            return;
        }
        this._running = (async () => {
            // A server update restarts the server; this upkeep then goes with
            // it, and the next night's runs.
            if (this.App.ServerUpdate?.busy) {
                log(this.App, 'INFO', 'Upkeep', 'Nightly upkeep waiting for the server update in progress');
                await this.App.ServerUpdate.whenIdle();
            }
            // Only a backup started by hand can be running here; a scheduled
            // one's end is what started this.
            if (this.App.Backup?.running) await this.App.Backup.whenIdle();
            // An OS update's restart must not cut a border router's install short.
            if (this.App.BorderRouterInstall?.running) {
                log(this.App, 'INFO', 'Upkeep', 'Nightly upkeep waiting for the border router install in progress');
                await this.App.BorderRouterInstall.whenIdle();
            }
            try {
                await this.App.Maintenance?.nightly();
            } catch (err) {
                log(this.App, 'ERROR', 'Upkeep', 'The nightly database check failed', err);
            }
            if (with_updates) this.App.OsUpdates?.runScheduled(trigger);
        })().finally(() => { this._running = null; });
    }
}
