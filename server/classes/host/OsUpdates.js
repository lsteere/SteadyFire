// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// OS UPDATES
// ============================================================================
// Installs the operating system's own updates — every package, the Raspberry
// Pi's kernel and firmware included — and restarts the machine when one of them
// needs it. Mounted on App.OsUpdates. Switched on in System Settings → Features
// (`features.os_updates`, Backup's model); its time, its status and Update now
// are its card on System Maintenance.
//
// ★★ OFF UNTIL A PERSON SWITCHES IT ON — on a fresh install too: it changes
// the whole machine, and nothing that does that happens unasked (user decision,
// 2026-11-25). The one Features switch whose absence reads OFF (featureOn's
// _ABSENT_OFF); config.example.json writes false. Off, nothing runs — not even
// Update now, as Back up now is refused with backups off — and nothing on the
// machine changes: the packages it needs are installed by its first run.
//
// WHEN (user decision, 2026-11-25):
//   ★★ AFTER EACH SCHEDULED BACKUP, while a backup is scheduled. Backup.js calls
//      afterBackup() once its scheduled run has ended, whatever the outcome — a
//      disk left unplugged must not leave the house unpatched for as long as it
//      stays unplugged, and "Backups Not Working" already says so. The copy just
//      made is then the way back from a bad update, by construction rather than
//      by two clocks agreeing. A backup run BY HAND is never followed: pressing
//      Back up now must not reboot the machine under the person who pressed it.
//   Otherwise at config.os_updates.time_spec (OS_UPDATES_TIME_SPEC_DEFAULT,
//      3:00 AM). That timer stays armed either way and does nothing at its edge
//      while a backup is scheduled, so turning backups on or off needs no
//      re-arming here.
//
// NEVER WITH A BACKUP: an update never starts while a backup runs (it waits,
// or Update now refuses), and Backup.js refuses or waits for a backup while an
// update runs. So a reboot here can never cut a backup short.
//
// THE RUN: the server never runs apt. It starts ONE root-owned unit
// (Host.startOsUpdate, deploy/os-update.sh), then follows it: the unit's
// ActiveState says whether it is still going, and the file the script writes
// says how it went. The script installs unattended-upgrades and needrestart
// on its first run — so a machine with this switched off is left exactly as it
// was — restarts the services that need it, and says whether the machine needs
// a restart. When it does, this reboots it.
//
// ★★ THE SERVER MAY BE RESTARTED IN THE MIDDLE (needrestart restarts it when a
// library it uses is updated). event_log is the memory: a 'started' row when a
// run is asked for, an 'ok' / 'failed' row when it ends. start() finds a started
// row with nothing after it and picks the run back up, wherever it got to.
//
// NOTICES: every SCHEDULED run that fails says so, with its reason — the system
// routine os_updates.unreachable, "OS Updates Not Working" — and the first good
// one after a failure sends os_updates.reachable. A run started by hand sends
// nothing; the person is watching it on the card. Backup.js's rule, for its reason.
//
// HEALTH: health() is the `os_updates` subsystem's probe. It reads only what is
// cached, and sends no notice (Subsystems.js).
// ============================================================================

import os                  from 'os';
import { log }             from '../../../shared/Utils.js';
import { LOG_EVENT, ORIGIN, OS_UPDATES_TIME_SPEC_DEFAULT, featureOn } from '../../../shared/Shared.js';
import { isMissedEdge }    from '../../../shared/Day.js';
import { parseSpec }       from '../../../shared/TimeSpec.js';

// The Timer countdown key for the time it runs at when no backup is scheduled.
const _TIMER_KEY = 'os_updates.schedule';

// How many past runs the card lists, and health() reads.
const _HISTORY_LIMIT = 10;

// How often a run in progress is looked at.
const _POLL_MS = 10_000;

// A unit asked to start that has not been seen running by then never started.
const _START_GRACE_MS = 2 * 60_000;

// The unit's own TimeoutStartSec is 3 hours; past that it has been stopped.
const _MAX_RUN_MS = 3 * 60 * 60_000 + 10 * 60_000;

// Between recording a run that needs a restart and restarting: long enough for
// the row to be written and a failure's notice to go out.
const _REBOOT_PAUSE_MS = 30_000;

// What started a run: after the scheduled backup, at its own time, or by hand.
const TRIGGER = Object.freeze({ BACKUP: 'backup', SCHEDULE: 'schedule', HAND: 'hand' });

const _sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export class OsUpdates {
    constructor(app) {
        this.App = app;

        // The run in flight, if any. Memory only: event_log carries it across
        // a restart.
        this._running    = null;
        this._trigger    = null;
        this._started_at = null;
        // Set once the machine has been asked to restart after a run. It stays
        // set: the process is about to stop, and nothing may start meanwhile.
        this._restarting = false;

        // Finished runs, newest first, as _history() returns them.
        this._Recent_ = [];
        this._next_at = null;
    }

    /** Read past runs, pick up a run a restart interrupted, arm the timer. Once, at boot. */
    async start() {
        try {
            this._Recent_ = await this._history();
            const Open_ = await this._unfinished();
            if (Open_) {
                log(this.App, 'INFO', 'OsUpdates', 'An update run was in progress when the server stopped — following it');
                this._follow(Open_.trigger, Open_.requested_at, { resumed: true });
            }
        } catch (err) {
            log(this.App, 'ERROR', 'OsUpdates', 'Could not read past update runs', err);
        }
        this.rearm();
    }

    stop() {
        this.App.Timer?.cancelCountdown(_TIMER_KEY);
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** Switched on in System Settings → Features. Absent reads OFF (see the header). */
    get enabled() {
        return featureOn(this.App.config?.features, 'os_updates');
    }

    /** Has the installer put the tool in place? Only on a machine that uses apt. */
    get available() {
        return !!this.App.Host?.osUpdateInstalled();
    }

    /** The time it runs at when no backup is scheduled: the saved one, or the default. */
    get time_spec() {
        return parseSpec(this.App.config?.os_updates?.time_spec) ?? OS_UPDATES_TIME_SPEC_DEFAULT;
    }

    /**
     * Is a run in progress, or the machine restarting after one? Backup.js asks,
     * so a backup and an update never overlap.
     */
    get busy() {
        return !!this._running || this._restarting;
    }

    /** Resolves when no run is in progress (busy may still be true: restarting). */
    whenIdle() {
        return this._running ? this._running.then(() => {}, () => {}) : Promise.resolve();
    }

    /** The next scheduled backup, which the updates follow, or null when none is scheduled. */
    _backupNextAt() {
        return this.App.Backup?.nextScheduledAt() ?? null;
    }

    /**
     * Arm the fallback time, or nothing while switched off or unavailable. Safe
     * to call any time: arming over the same key replaces it.
     */
    rearm() {
        this.App.Timer?.cancelCountdown(_TIMER_KEY);
        this._next_at = null;
        if (!this.enabled || !this.available) return;

        const next = this.App.ScheduleDoEngine?.nextMomentEdge(this.time_spec, new Date());
        if (!next) {
            log(this.App, 'WARN', 'OsUpdates', 'The update schedule has no upcoming time — not armed');
            return;
        }
        this._next_at = this.App.Timer.startCountdown(_TIMER_KEY, next.at, Fire_ => this._scheduled(Fire_));
        log(this.App, 'INFO', 'OsUpdates', `Next update time ${this._next_at}`);
    }

    // The fallback time. While a backup is scheduled it is the backup's end that
    // starts a run, so this edge does nothing. A time reached long after it came
    // (a stale clock put right) is skipped: tomorrow's run catches up, and an
    // update with a reboot in the middle of the day is the worse outcome.
    _scheduled({ late_ms = 0 } = {}) {
        this.rearm();
        if (this._backupNextAt()) return;
        if (isMissedEdge(late_ms)) {
            log(this.App, 'INFO', 'OsUpdates', 'Scheduled update skipped — the server reached its time late');
            return;
        }
        this._begin(TRIGGER.SCHEDULE, null);
    }

    /**
     * Called by Backup.js once a SCHEDULED backup has ended, whatever its outcome.
     * Never for a backup started by hand, nor for one recorded as missed.
     */
    afterBackup() {
        if (!this.enabled || !this.available) return;
        this._begin(TRIGGER.BACKUP, null);
    }

    /** Install updates now. */
    runNow(actor) {
        if (!this.enabled)   throw this._error('disabled', 'Operating system updates are switched off in System Settings → Features.');
        if (!this.available) throw this._error('unavailable', 'This system cannot install its updates from here.');
        if (this.busy)       throw this._error('busy', 'Updates are already being installed.');
        if (this.App.Backup?.running) throw this._error('backup_running', 'A backup is running. Try again when it finishes.');
        this._begin(TRIGGER.HAND, actor);
        return { started: true };
    }

    /** Everything the card shows, cheap enough to poll while a run is in progress. */
    async getStatus() {
        const backup_next_at = this._backupNextAt();
        return {
            enabled:         this.enabled,
            available:       this.available,
            time_spec:       this.time_spec,
            follows_backup:  !!backup_next_at,
            // When the next run will be: after the next scheduled backup, or at
            // its own time. Null while switched off.
            next_at:         !this.enabled ? null
                           : backup_next_at ? backup_next_at.toISOString()
                           : this._next_at,
            running:         !!this._running,
            trigger:         this._trigger,
            started_at:      this._started_at,
            restart_pending: this._restartPending(),
            last:            this._Recent_[0] ?? null,
            history:         this._Recent_,
        };
    }

    // ========================================================================
    // HEALTH — the `os_updates` subsystem
    // ========================================================================

    /**
     * { reachable, gaps } for HealthMonitor: null = switched off or unavailable.
     *
     *   down      os_updates_failing        — the last two scheduled runs both failed
     *   degraded  os_updates_last_failed    — the last run failed
     *             os_updates_restart_needed — installed, but the machine has
     *                                         not restarted to finish
     */
    health() {
        if (!this.enabled || !this.available) return { reachable: null, gaps: [] };

        const Scheduled_ = this._Recent_.filter(Row => !Row.by_hand);
        if (Scheduled_.length >= 2 && !Scheduled_[0].ok && !Scheduled_[1].ok) {
            return { reachable: false, gaps: ['os_updates_failing'] };
        }
        const gaps = [];
        if (this._Recent_[0] && !this._Recent_[0].ok) gaps.push('os_updates_last_failed');
        if (this._restartPending()) gaps.push('os_updates_restart_needed');
        return { reachable: true, gaps };
    }

    // A run said the machine needs a restart, and it has not restarted since
    // that run finished. Derived from the boot time, so a restart from anywhere
    // (the Power card, a power cut) clears it.
    _restartPending() {
        const Last_ = this._Recent_.find(Row => Row.reboot_required);
        if (!Last_?.finished_at) return false;
        const booted_ms = Date.now() - os.uptime() * 1000;
        return booted_ms < Date.parse(Last_.finished_at);
    }

    // ========================================================================
    // THE RUN
    // ========================================================================

    // Waits for a backup that is running — only one started by hand can be,
    // since a scheduled backup's end is what starts the other kind of run.
    _begin(trigger, actor) {
        if (this.busy) {
            log(this.App, 'INFO', 'OsUpdates', 'Update not started — one is already running');
            return;
        }
        const requested_at = new Date().toISOString();
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.OS_UPDATE,
            source:       'system',
            target_cid:   null,
            new_value:    'started',
            initiated_by: actor ? ORIGIN.UI : ORIGIN.TIMER,
            metadata:     { trigger, requested_at },
        });
        log(this.App, 'INFO', 'OsUpdates',
            `Update run requested (${actor?.email || actor?.user_id || trigger})`);
        this._follow(trigger, requested_at, { actor });
    }

    _follow(trigger, requested_at, { actor = null, resumed = false } = {}) {
        this._trigger    = trigger;
        this._started_at = requested_at;

        this._running = (async () => {
            let Result_;
            try {
                if (!resumed && this.App.Backup?.running) {
                    log(this.App, 'INFO', 'OsUpdates', 'Waiting for the backup in progress to finish');
                    await this.App.Backup.whenIdle();
                }
                Result_ = await this._run(requested_at, { resumed });
            } catch (err) {
                Result_ = { ok: false, code: err.code ?? 'error', message: err.message };
            }
            await this._conclude(Result_, trigger, requested_at, actor);
        })().catch(err => log(this.App, 'ERROR', 'OsUpdates', 'Update run ended badly', err))
            .finally(() => {
                this._running    = null;
                this._trigger    = null;
                this._started_at = null;
            });
    }

    // Start the unit (unless picking a run back up), then wait for the script's
    // answer to THIS request: a result file whose run began at or after it.
    async _run(requested_at, { resumed }) {
        const Host        = this.App.Host;
        const asked_ms    = Date.parse(requested_at);
        const isAnswer    = (Res_) => Res_?.finished_at && Res_.started_at
                                   && Date.parse(Res_.started_at) >= Math.floor(asked_ms / 1000) * 1000;

        if (!resumed) await Host.startOsUpdate();

        let seen_running = resumed;
        while (Date.now() - asked_ms < _MAX_RUN_MS) {
            const Res_ = await Host.readOsUpdateResult();
            if (isAnswer(Res_)) return Res_;

            const state = await Host.osUpdateUnitState();
            if (state === 'activating' || state === 'active' || state === 'reloading') {
                seen_running = true;
            } else if (seen_running || Date.now() - asked_ms > _START_GRACE_MS) {
                // The unit has stopped (or never started) — one last look for its answer.
                const Last_ = await Host.readOsUpdateResult();
                if (isAnswer(Last_)) return Last_;
                return { ok: false, code: 'no_result',
                         message: 'The update stopped without saying how it went. Its log is in the system journal.' };
            }
            await _sleep(_POLL_MS);
        }
        return { ok: false, code: 'timeout', message: 'The update did not finish within three hours.' };
    }

    // Record the run, say so if it was scheduled, and restart the machine when
    // the run needs it and it has not restarted since.
    async _conclude(Res_, trigger, requested_at, actor) {
        const Prior_ = this._Recent_.find(Row => !Row.by_hand);
        const by_hand = trigger === TRIGGER.HAND;
        const Meta_ = {
            trigger,
            requested_at,
            started_at:      Res_.started_at ?? null,
            finished_at:     Res_.finished_at ?? new Date().toISOString(),
            code:            Res_.ok ? null : (Res_.code ?? 'error'),
            message:         Res_.ok ? null : (Res_.message ?? ''),
            packages:        Array.isArray(Res_.packages) ? Res_.packages : [],
            reboot_required: Res_.reboot_required === true,
        };

        const reboot = Meta_.reboot_required
            && Date.now() - os.uptime() * 1000 < Date.parse(Meta_.finished_at);

        this._record(Res_.ok, Meta_, by_hand);
        log(this.App, Res_.ok ? 'INFO' : 'WARN', 'OsUpdates', Res_.ok
            ? `Updates installed: ${Meta_.packages.length} package(s)${reboot ? ', restart needed' : ''}`
            : `Update run failed (${Meta_.code}): ${Meta_.message}`);

        if (!by_hand) {
            const key = !Res_.ok ? 'os_updates.unreachable'
                      : Prior_ && !Prior_.ok ? 'os_updates.reachable'
                      : null;
            if (key) {
                this.App.Notification?.fireSystem(key, Res_.ok ? {} : { message: Meta_.message })
                    .catch(err => log(this.App, 'ERROR', 'OsUpdates', `Could not send the ${key} notice`, err));
            }
        }

        if (!reboot) return;
        log(this.App, 'WARN', 'OsUpdates', `Restarting in ${_REBOOT_PAUSE_MS / 1000} seconds to finish installing updates`);
        await _sleep(_REBOOT_PAUSE_MS);
        // A backup cannot have started meanwhile (Backup.js waits while busy),
        // and none starts once this is set. A refused restart leaves the run's
        // row as it is: the machine still needs one, which health() says from
        // the boot time (restart_needed), and the card names why from this cache.
        this._restarting = true;
        try {
            await this.App.Host.reboot({ user_id: 'automatic updates' });
        } catch (err) {
            this._restarting = false;
            log(this.App, 'ERROR', 'OsUpdates', 'Could not restart the machine after updates', err);
            this._Recent_[0] = { ...this._Recent_[0], reboot_error: err.message };
        }
    }

    // ========================================================================
    // RECORD — event_log is the only memory of past runs
    // ========================================================================

    _record(ok, Meta_, by_hand) {
        const initiated_by = by_hand ? ORIGIN.UI : ORIGIN.TIMER;
        // The cache health() and the card read, updated now: EventLog.record
        // defers the row itself.
        const Row = OsUpdates._row({
            timestamp: new Date().toISOString(),
            new_value: ok ? 'ok' : 'failed',
            initiated_by,
            metadata:  JSON.stringify(Meta_),
        });
        this._Recent_ = [Row, ...this._Recent_].slice(0, _HISTORY_LIMIT);

        this.App.EventLog?.record({
            event_type:   LOG_EVENT.OS_UPDATE,
            source:       'system',
            target_cid:   null,
            new_value:    ok ? 'ok' : 'failed',
            initiated_by,
            metadata:     Meta_,
        });
    }

    async _history() {
        const Rows_ = await this.App.Database.all(
            `SELECT timestamp, new_value, initiated_by, metadata FROM event_log
              WHERE event_type = ? AND new_value IN ('ok', 'failed')
              ORDER BY timestamp DESC LIMIT ?`,
            [LOG_EVENT.OS_UPDATE, _HISTORY_LIMIT]);
        return Rows_.map(OsUpdates._row);
    }

    // The newest row, when it is a 'started' one: a run asked for and never
    // recorded as ended, because the server stopped in the middle of it.
    async _unfinished() {
        const Row = await this.App.Database.get(
            `SELECT new_value, metadata FROM event_log
              WHERE event_type = ? ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.OS_UPDATE]);
        if (Row?.new_value !== 'started') return null;
        const Meta_ = OsUpdates._meta(Row.metadata);
        return Meta_.requested_at ? { trigger: Meta_.trigger ?? TRIGGER.SCHEDULE, requested_at: Meta_.requested_at } : null;
    }

    static _meta(text) {
        try { return JSON.parse(text ?? '{}') ?? {}; } catch { return {}; }
    }

    static _row(Row) {
        return { at: Row.timestamp, ok: Row.new_value === 'ok', by_hand: Row.initiated_by === ORIGIN.UI,
                 ...OsUpdates._meta(Row.metadata) };
    }

    _error(code, message) {
        const err = new Error(message);
        err.code  = code;
        return err;
    }
}
