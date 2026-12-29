// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// TIMER ENGINE
// ============================================================================
// Three responsibilities, all pure scheduling — no condition logic, no
// routine/action knowledge:
//
//   1. Ad-hoc one-shot timers ('adhoc')
//        One-shot timer set by the user in the moment. fire_at is computed at
//        creation time (now + user duration) so it survives restarts without
//        drift. On fire it sends a direct command to its target, then removes
//        itself. Persisted in the `timer` table.
//
//   2. Reminder scheduler (generic)
//        A band watch's "remind every N min while it stays". Watch.js owns
//        every condition: it arms startReminder() after a fire, and supplies
//        the onFire callback (modifiers, routines, the next reminder) and a
//        stillDue predicate pruneReminders() asks when the reading's band
//        moves. Reminders are in-memory only — there is no `timer` table row;
//        Watch.resumeReminders re-arms them after a restart.
//
//   3. Generic one-shot countdowns
//        Absolute-time countdowns with no DB row and no broadcasts — the caller
//        owns all semantics. Used by the Do engine, the curve follower, held
//        Whens and the backup schedule.
//
// ★★ ALL THREE ARE DRIVEN BY ONE TICK. Every armed thing is a map row carrying
// an absolute fire_at; once a second the engine asks which of them are due and
// fires those. There is no per-entry setTimeout, and therefore no delay computed
// from a duration anywhere in this file — which is what makes overflow, clock
// drift and stale cancel handles structurally impossible rather than handled.
// See _TICK_MS for the failure that produced this design.
//
// Attribute change notification:
//   Event.onEndpointAttributeChange() calls Timer._onAttributeChange() for the
//   ad-hoc same-state auto-cancel. Reminders are driven by Watch, not here.
//
// Does NOT know about:
//   - Protocol wire formats (that's the adapter)
//   - Condition/edge evaluation for reminders (that's Watch)
//   - How routines execute (that's Routine)
// ============================================================================

import { log, buildCid, cidName, scrubCids } from '../../../shared/Utils.js';
import { ENTITY, baseCid } from '../../../shared/cid.js';
import { newRunReport, addProblem, failureFields, throwIfStepFailed,
         fanOutToGroup } from './RunReport.js';
import { EVENTS, LOG_EVENT, ORIGIN, formatDurationHMS } from '../../../shared/Shared.js';

/**
 * How often the engine asks "what is due?".
 *
 * ★★ THERE IS ONE TIMER IN THIS CLASS, AND THIS IS ITS INTERVAL. Every armed
 * thing — an ad-hoc timer, a reminder, a schedule countdown — is a map row carrying
 * an absolute `fire_at`, and the tick fires whatever that time has passed. No
 * per-entry setTimeout exists, so no delay is ever computed from a duration.
 *
 * ⚠ THE PREVIOUS DESIGN HELD ONE setTimeout PER ENTRY, AND IT BRICKED A HOUSE.
 * setTimeout takes a millisecond delay and silently coerces anything above
 * 2^31-1 ms (~24.8 days) to **1 ms** — it does not throw and it does not clamp.
 * A "sunrise on New Year's Day" schedule armed 138 days out therefore fired
 * instantly, re-armed, fired instantly, and wrote a setpoint to a real
 * thermostat on every pass of the event loop. Millions of log rows.
 *
 * ★ THE MILLISECONDS WERE NEVER WANTED. Every entry point here takes SECONDS
 * (duration_seconds) or an absolute timestamp; nothing in this system has ever
 * asked for sub-second precision. The millisecond delay existed only because
 * setTimeout demands one — a property of the primitive, not of the domain.
 *
 * What comparing absolute times makes IMPOSSIBLE rather than merely handled:
 *   · overflow — no delay is computed, so there is nothing to overflow;
 *   · drift from an NTP correction, a DST shift or a suspended machine — the
 *     next tick compares against the real clock and fires what it finds overdue,
 *     rather than honouring an offset calculated months earlier;
 *   · a cancel that loses its timer — cancelling is deleting a map row, and
 *     there is no handle to go stale.
 *
 * One second because that is the finest unit anything can EXPRESS, so one tick
 * serves all three kinds with one code path. The scan is a few map entries.
 */
const _TICK_MS = 1000;

export class Timer {
    constructor(app) {
        this.app = app;

        // Ad-hoc timers: timer_cid → DB row (fire_at is the schedule)
        this.TIMER_MAP = {};

        // Reminders (generic scheduler): reminderKey → entry
        //   reminderKey = `${watch_cid}::${source_cid}::${member_cid}`
        //   entry       = { watch_cid, source_cid, member_cid, started_at,
        //                   fire_at, _onFire, _stillDue }
        // member_cid is the READING that fired — a group source reminds per
        // member, and a watch per source.
        this.REMINDER_MAP = {};

        // Generic one-shot countdowns (no broadcasts, no DB): key → entry
        //   entry = { key, fire_at, _onFire }
        // Used by the Do engine, the curve follower, held Whens and the backup.
        this.COUNTDOWN_MAP = {};

        // The single interval that fires all three maps. Started on first use
        // rather than in the constructor, so constructing a Timer never starts
        // one, and stopped by shutdown().
        this._tick = null;
    }

    // ========================================================================
    // INITIALIZATION
    // ========================================================================

    /**
     * Load all active ad-hoc timers from the database and reconstruct in-memory
     * state. Reminders are NOT loaded — they live only in memory, and
     * Watch.resumeReminders re-arms them once each reading is in its band.
     * Called once by Server.js after DeviceService and Event are ready.
     */
    async load() {
        const rows = await this.app.Database.all(
            `SELECT * FROM timer WHERE status = 'active' AND timer_type IN ('adhoc', 'override')`,
            []
        );

        for (const row of rows) {
            await this._loadAdhoc(row);
        }

        log(this.app, 'INFO', 'Timer', `${rows.length} active timer(s) loaded`);
    }

    /**
     * The timer table changed underneath the map — a re-pair rewrote a timer's
     * target onto the unit's new cid, or the cid sweep deleted one whose target
     * was removed (CidReferences.refreshMemory). Each armed timer takes its
     * row's target again, and one whose row is no longer active leaves the map:
     * left alone, a re-paired light's timer fired at the old cid and failed,
     * and a removed device's timer reported a failure for a device that is gone.
     *
     * ★ IT NEVER ADDS A TIMER, only refreshes or drops what is armed, because
     * every active row is put in the map by the path that writes it (_insert,
     * load). A row that is active but absent is a fire finishing: _fireTimer
     * takes the entry out before it marks the row fired, and re-adding it then
     * would fire the timer twice. An entry mid-fire is its handler's, and is
     * left alone too.
     */
    async reload() {
        const rows = await this.app.Database.all(
            `SELECT * FROM timer WHERE status = 'active' AND timer_type IN ('adhoc', 'override')`,
            []
        );
        const Active_ = new Map(rows.map(row => [row.timer_cid, row]));

        for (const [timer_cid, timer] of Object.entries(this.TIMER_MAP)) {
            if (timer._firing) continue;
            const row = Active_.get(timer_cid);
            if (!row) {
                delete this.TIMER_MAP[timer_cid];
                log(this.app, 'INFO', 'Timer', `Timer ${timer_cid} on ${timer.target_cid} dropped — its row is gone`);
                this.app.broadcastEvent(EVENTS.TIMER_CANCELLED,
                    { timer_cid, target_cid: timer.target_cid, reason: 'removed' });
                continue;
            }
            if (row.target_cid !== timer.target_cid || row.target_type !== timer.target_type) {
                this.TIMER_MAP[timer_cid] = { ...row };
                log(this.app, 'INFO', 'Timer', `Timer ${timer_cid} moved ${timer.target_cid} → ${row.target_cid}`);
                this.app.broadcastEvent(EVENTS.TIMER_UPDATED, { timer: this.projectForClient(row) });
            }
        }
    }

    /**
     * Restore a single ad-hoc timer.
     * If fire_at is already in the past, fire immediately on the next tick.
     *
     * @param {object} row - timer table row
     */
    async _loadAdhoc(row) {
        const now_ms       = Date.now();
        const fire_at_ms   = new Date(row.fire_at).getTime();
        const remaining_ms = fire_at_ms - now_ms;

        this.TIMER_MAP[row.timer_cid] = { ...row };

        if (remaining_ms <= 0) {
            // No special case: an overdue row is simply due, and the next tick
            // fires it — which also defers past load(), so every timer is in the
            // map before any of them runs.
            log(this.app, 'INFO', 'Timer',
                `Ad-hoc timer ${row.timer_cid} overdue by ${Math.abs(Math.round(remaining_ms / 1000))}s — fires on the next tick`);
            this._ensureTick();
        } else {
            this._ensureTick();
            log(this.app, 'INFO', 'Timer',
                `Loaded ad-hoc timer ${row.timer_cid} — fires in ${Math.round(remaining_ms / 1000)}s`);
        }
    }

    // ========================================================================
    // PUBLIC API — AD-HOC TIMERS
    // ========================================================================

    /**
     * Create a new ad-hoc one-shot timer.
     *
     * Enforces one active timer per target_cid (also enforced in the DB),
     * inserts the row, adds to TIMER_MAP and schedules it.
     *
     * @param {object} timer_data
     * @param {string} timer_data.timer_type              must be 'adhoc'
     * @param {string} timer_data.target_cid              cluster_cid or group_cid
     * @param {string} [timer_data.target_type='cluster'] 'cluster' | 'group'
     * @param {string} timer_data.action                  'on' | 'off'
     * @param {string} timer_data.fire_at                 ISO timestamp
     * @param {object} [timer_data.by]                    actingPerson() of who set it
     * @returns {Promise<{success: boolean, timer?: object, error?: string}>}
     */
    async add(timer_data) {
        const { timer_type, target_cid, action } = timer_data;
        const target_type = timer_data.target_type ?? 'cluster';

        if (!timer_type || !target_cid || !action) {
            return { success: false, error: 'Missing required fields: timer_type, target_cid, action' };
        }

        if (timer_type !== 'adhoc') {
            return { success: false, error: `Unsupported timer_type "${timer_type}"` };
        }

        // One active ad-hoc timer per target (enforced in DB too).
        const existing = await this.app.Database.get(
            `SELECT timer_cid FROM timer
             WHERE target_cid = ? AND timer_type = 'adhoc' AND status = 'active'`,
            [target_cid]
        );
        if (existing) {
            return {
                success:   false,
                error:     'CONFLICT',
                message:   `An active adhoc timer already exists for ${target_cid}`,
                timer_cid: existing.timer_cid
            };
        }

        const timer = await this._insert({
            timer_type:  'adhoc',
            target_cid,
            target_type,
            action,
            fire_at:     timer_data.fire_at ?? null,
        });

        log(this.app, 'INFO', 'Timer',
            `Created ad-hoc timer ${timer.timer_cid} — action=${action} target=${target_cid}`);
        this._recordRow(timer, 'set', { by: timer_data.by });

        return { success: true, timer };
    }

    /**
     * Cancel an active ad-hoc timer: clear its timeout, remove from TIMER_MAP,
     * mark the DB row 'cancelled' and broadcast TIMER_CANCELLED.
     *
     * @param {string} timer_cid
     * @param {string} [reason='user']  'user' | 'auto'
     * @param {object} [by]             actingPerson() of who cancelled it
     * @returns {Promise<boolean>} true if found and cancelled
     */
    async cancel(timer_cid, reason = 'user', by = null) {
        const timer = this.TIMER_MAP[timer_cid];

        if (!timer) {
            log(this.app, 'WARN', 'Timer',
                `Cancel requested for unknown or already-removed timer: ${timer_cid}`);
            return false;
        }

        return this._fullDelete(timer_cid, timer, reason, by);
    }

    /**
     * Internal: remove from TIMER_MAP, mark DB cancelled, and broadcast
     * TIMER_CANCELLED.
     */
    async _fullDelete(timer_cid, timer, reason, by = null) {
        // Removing the row IS the cancel — the tick fires what is in the map.
        delete this.TIMER_MAP[timer_cid];

        await this.app.Database.run(
            `UPDATE timer SET status = 'cancelled' WHERE timer_cid = ?`,
            [timer_cid]
        );

        log(this.app, 'INFO', 'Timer', `Timer ${timer_cid} deleted (reason: ${reason})`);
        this._recordRow(timer, 'cancelled', { reason, by });

        // A cancelled override window clears its hold indicator. 'auto' is the
        // internal re-arm delete (armOverride replacing its own active window) —
        // the fresh window keeps the indicator on, so skip the off there.
        if (timer.timer_type === 'override' && reason !== 'auto') {
            await this.app.UserOverride.onWindowEnded(timer.target_cid, 'cancelled');
        }

        this.app.broadcastEvent(EVENTS.TIMER_CANCELLED, {
            timer_cid,
            target_cid: timer.target_cid,
            reason,
        });

        return true;
    }

    // An override window's rows are UserOverride's (LOG_EVENT.OVERRIDE_HOLD).
    _recordRow(timer, what, { reason = null, by = null }) {
        if (timer.timer_type !== 'adhoc') return;
        this.app.EventLog?.record({
            event_type:   LOG_EVENT.TIMER,
            source:       by ? 'client' : 'system',
            initiated_by: by ? ORIGIN.UI : ORIGIN.DEVICE,
            target_cid:   timer.target_cid,
            new_value:    what,
            metadata: { action: timer.action, fire_at: timer.fire_at,
                        ...(reason ? { reason } : {}), ...(by ? { by } : {}) },
        });
    }

    /**
     * Return all active TIMER_MAP entries for a given target_cid.
     * Used by Commands.js when handling TIMER_LIST.
     *
     * @param {string} target_cid
     * @returns {object[]}
     */
    getActive(target_cid) {
        return Object.values(this.TIMER_MAP).filter(t => t.target_cid === target_cid);
    }

    /**
     * Canonical client-facing shape for an ad-hoc timer. Strips internal-only
     * fields. Single point of truth: any handler returning a timer to the client
     * should go through this method.
     *
     * @param {object} timer - TIMER_MAP entry (or a stripped copy)
     * @returns {object|null}
     */
    projectForClient(timer) {
        if (!timer) return null;

        return {
            timer_cid:   timer.timer_cid,
            timer_type:  timer.timer_type,
            target_cid:  timer.target_cid,
            target_type: timer.target_type,
            action:      timer.action,
            status:      timer.status,
            fire_at:     timer.fire_at    ?? null,
            created_at:  timer.created_at ?? null,
        };
    }

    // ========================================================================
    // PUBLIC API — USER OVERRIDE
    // ========================================================================
    // An 'override' timer is a suppression window, not an action. While it is
    // active, DeviceService suppresses autonomous (watch/routine/mode) commands
    // to its target on/off cluster so the system doesn't fight a user who just
    // set the state by hand. On expiry it fires NO command — it simply releases
    // (see _fireTimer). It rides the same table/scheduling/home-screen plumbing
    // as ad-hoc timers.

    /**
     * Arm (or re-arm) a user-override window on a target on/off cluster.
     *
     * Every fresh user touch resets the window: any in-progress override on the
     * same target is cancelled first (DB row → 'cancelled'), then a new active
     * row is inserted. Broadcasts TIMER_UPDATED so the home screen refreshes.
     *
     * @param {string} target_cid        on/off cluster_cid the user just set
     * @param {number} duration_seconds  window length
     * @param {string} action            state the user set ('on'/'off'), for the label
     * @returns {Promise<object>} the new TIMER_MAP entry
     */
    async armOverride(target_cid, duration_seconds, action) {
        // Re-arm: clear any existing active override on this target first so the
        // unique (target_cid) WHERE override+active index doesn't reject the insert.
        const existing = this.getActiveOverride(target_cid);
        if (existing) await this._fullDelete(existing.timer_cid, existing, 'auto');

        const timer = await this._insert({
            timer_type:  'override',
            target_cid,
            target_type: 'cluster',
            action,
            fire_at:     new Date(Date.now() + Math.max(0, duration_seconds ?? 0) * 1000).toISOString(),
        });

        log(this.app, 'INFO', 'Timer',
            `Armed user override ${timer.timer_cid} on ${target_cid} (${action}) for ${formatDurationHMS(duration_seconds ?? 0)}`);

        this.app.broadcastEvent(EVENTS.TIMER_UPDATED, {
            timer: this.projectForClient(timer),
        });

        return timer;
    }

    /**
     * The active override window for a target on/off cluster, or null.
     * Used by DeviceService to gate autonomous commands.
     *
     * @param {string} target_cid
     * @returns {object|null}
     */
    getActiveOverride(target_cid) {
        return Object.values(this.TIMER_MAP).find(
            t => t.timer_type === 'override' && t.target_cid === target_cid && t.status === 'active'
        ) ?? null;
    }

    // ========================================================================
    // PUBLIC API — REMINDER SCHEDULER (generic, driven by Watch)
    // ========================================================================

    /** Composite map key for a reminder. */
    _reminderKey(watch_cid, source_cid, member_cid) {
        return `${watch_cid}::${source_cid ?? '_'}::${member_cid ?? '_'}`;
    }

    /**
     * Arm (or re-arm) a band watch's next reminder.
     *
     * Watch calls this after a fire; on expiry the onFire callback runs, which
     * re-arms the one after it. Timer itself never re-arms — it stays a pure
     * scheduler. `stillDue` is Watch's answer to "does the reading's band still
     * answer this source?", asked by pruneReminders.
     *
     * @param {string}   watch_cid
     * @param {string}   source_cid
     * @param {string}   member_cid        the reading that fired
     * @param {number}   duration_seconds
     * @param {Function} onFire    async () => void
     * @param {Function} stillDue  () => boolean
     * @returns {string} fire_at ISO timestamp
     */
    startReminder(watch_cid, source_cid, member_cid, duration_seconds, onFire, stillDue) {
        const key = this._reminderKey(watch_cid, source_cid, member_cid);

        // Replace any armed reminder for this key — assigning the new entry
        // below is the whole of it, with no handle to clear first.
        const duration_ms = Math.max(0, (duration_seconds ?? 0) * 1000);
        const started_at  = new Date().toISOString();
        const fire_at     = new Date(Date.now() + duration_ms).toISOString();

        this.REMINDER_MAP[key] = {
            watch_cid,
            source_cid: source_cid ?? null,
            member_cid: member_cid ?? null,
            started_at,
            fire_at,
            _onFire:   onFire,
            _stillDue: stillDue,
        };
        this._ensureTick();

        log(this.app, 'INFO', 'Timer',
            `Reminder armed for ${key} — fires in ${formatDurationHMS(duration_seconds ?? 0)}`);

        this.app.broadcastEvent(EVENTS.WATCH_REMINDER_STARTED, {
            watch_cid,
            source_cid: source_cid ?? null,
            member_cid: member_cid ?? null,
            fire_at,
        });

        return fire_at;
    }

    /**
     * Fire a reminder: remove the slot first (so onFire can cleanly re-arm),
     * broadcast WATCH_REMINDER_FIRED, then run the callback.
     *
     * @param {string} key
     */
    async _fireReminder(key) {
        const entry = this.REMINDER_MAP[key];
        if (!entry) return;

        delete this.REMINDER_MAP[key];

        this.app.broadcastEvent(EVENTS.WATCH_REMINDER_FIRED, {
            watch_cid:  entry.watch_cid,
            source_cid: entry.source_cid,
            member_cid: entry.member_cid,
        });

        try {
            await entry._onFire?.();
        } catch (error) {
            log(this.app, 'ERROR', 'Timer',
                `Reminder ${key} onFire failed: ${error.message}`);
        }
    }

    /**
     * Cancel one armed reminder.
     *
     * @returns {boolean} true if one was armed and cleared
     */
    cancelReminder(watch_cid, source_cid, member_cid) {
        const key   = this._reminderKey(watch_cid, source_cid, member_cid);
        const entry = this.REMINDER_MAP[key];
        if (!entry) return false;

        delete this.REMINDER_MAP[key];

        log(this.app, 'INFO', 'Timer', `Reminder cleared for ${key}`);

        this.app.broadcastEvent(EVENTS.WATCH_REMINDER_CLEARED, {
            watch_cid,
            source_cid: source_cid ?? null,
            member_cid: member_cid ?? null,
        });

        return true;
    }

    /**
     * Cancel a watch's armed reminders, optionally narrowed to one reading.
     * Used when a watch is deleted/disabled/edited (no member) or a person
     * cancels one reading's reminders (member given).
     *
     * @param {string}      watch_cid
     * @param {string|null} [member_cid]
     */
    cancelRemindersForWatch(watch_cid, member_cid = null) {
        for (const entry of Object.values(this.REMINDER_MAP)) {
            if (entry.watch_cid !== watch_cid) continue;
            if (member_cid && entry.member_cid !== member_cid) continue;
            this.cancelReminder(watch_cid, entry.source_cid, entry.member_cid);
        }
    }

    /**
     * A reading's band moved: every reminder on it whose source the new band
     * no longer answers is cancelled.
     *
     * @param {string} member_cid
     */
    pruneReminders(member_cid) {
        for (const entry of Object.values(this.REMINDER_MAP)) {
            if (entry.member_cid !== member_cid) continue;
            let due = false;
            try { due = !!entry._stillDue?.(); } catch { /* unanswerable: not due */ }
            if (!due) this.cancelReminder(entry.watch_cid, entry.source_cid, entry.member_cid);
        }
    }

    /** Is a reminder armed for this source and reading? */
    hasReminder(watch_cid, source_cid, member_cid) {
        return !!this.REMINDER_MAP[this._reminderKey(watch_cid, source_cid, member_cid)];
    }

    /**
     * A watch's armed reminders, for client projection.
     *
     * @param {string} watch_cid
     * @returns {Array<{source_cid: string|null, member_cid: string|null, started_at: string, fire_at: string}>}
     */
    getActiveReminders(watch_cid) {
        return Object.values(this.REMINDER_MAP)
            .filter(e => e.watch_cid === watch_cid)
            .map(e => ({
                source_cid: e.source_cid,
                member_cid: e.member_cid,
                started_at: e.started_at,
                fire_at:    e.fire_at,
            }));
    }

    // ========================================================================
    // PUBLIC API — GENERIC ONE-SHOT COUNTDOWNS
    // ========================================================================
    // Pure scheduling, like reminders, but with no event broadcasts or DB rows —
    // the caller owns all semantics. Replaces any existing countdown for the
    // same key.

    /**
     * Arm (or re-arm) a one-shot countdown to an absolute time.
     *
     * @param {string}      key      caller-scoped unique key
     * @param {string|Date} fire_at  absolute fire time
     * @param {Function}    onFire   async ({ late_ms }) => void, invoked at fire_at;
     *                               late_ms is how far past fire_at it ran
     * @returns {string} fire_at as ISO timestamp
     */
    startCountdown(key, fire_at, onFire) {
        const fire_at_ms = new Date(fire_at).getTime();

        // ⚠ THE HORIZON IS UNBOUNDED AND THAT IS FINE. A schedule anchored to a
        // holiday is routinely months out; nothing here computes a delay, so the
        // distance costs exactly one comparison per tick. Assigning over any
        // previous entry for this key IS the re-arm — there is no handle to
        // clear, and therefore no way to leave one armed by mistake.
        this.COUNTDOWN_MAP[key] = {
            key,
            fire_at: new Date(fire_at_ms).toISOString(),
            _onFire: onFire,
        };
        this._ensureTick();

        return this.COUNTDOWN_MAP[key].fire_at;
    }

    /**
     * Cancel a countdown.
     *
     * @param {string} key
     * @returns {boolean} true if one was armed
     */
    cancelCountdown(key) {
        const entry = this.COUNTDOWN_MAP[key];
        if (!entry) return false;

        delete this.COUNTDOWN_MAP[key];
        return true;
    }

    /** The armed fire_at ISO timestamp for a key, or null. */
    getCountdownFireAt(key) {
        return this.COUNTDOWN_MAP[key]?.fire_at ?? null;
    }

    /**
     * Fire a countdown: free the slot first so onFire can cleanly re-arm.
     *
     * onFire is told how late it is. The tick is at most a second behind, so
     * anything more means the clock moved under the entry or the process
     * stalled — and whether a late fire still counts is the caller's to say
     * (Day.js isMissedEdge), not this scheduler's.
     */
    async _fireCountdown(key) {
        const entry = this.COUNTDOWN_MAP[key];
        if (!entry) return;

        delete this.COUNTDOWN_MAP[key];
        const late_ms = Math.max(0, Date.now() - new Date(entry.fire_at).getTime());

        try {
            await entry._onFire?.({ late_ms });
        } catch (error) {
            log(this.app, 'ERROR', 'Timer',
                `Countdown ${key} onFire failed: ${error.message}`);
        }
    }

    // ========================================================================
    // SHUTDOWN
    // ========================================================================

    /**
     * Stop the tick and drop every armed entry, so nothing fires after
     * teardown. One interval to clear, because there is only one. Called by
     * Server.js during shutdown.
     */
    shutdown() {
        clearInterval(this._tick);
        this._tick = null;
        this.TIMER_MAP     = {};
        this.REMINDER_MAP  = {};
        this.COUNTDOWN_MAP = {};
        log(this.app, 'INFO', 'Timer', 'Timer engine stopped');
    }

    // ========================================================================
    // PRIVATE: PERSISTENCE
    // ========================================================================

    /**
     * Write one timer row, index it, and make sure the tick is running.
     *
     * ★ The three steps go together or not at all. A row in the table that is
     * not in TIMER_MAP is a timer nothing will fire until the next restart, and
     * a map entry with no tick is one that never fires at all — which is why
     * they were spelled out identically in both arming paths and why they are
     * spelled out once now. `timer_cid` and `status` are minted here rather
     * than passed in: a caller has no business inventing either.
     *
     * @param {object} Row  timer_type, target_cid, target_type, action, fire_at
     * @returns {Promise<object>} the indexed timer
     */
    async _insert(Row) {
        const timer = { timer_cid: buildCid(ENTITY.TIMER), ...Row, status: 'active' };

        await this.app.Database.run(
            `INSERT INTO timer (timer_cid, timer_type, target_cid, target_type, action, fire_at, status)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [timer.timer_cid, timer.timer_type, timer.target_cid, timer.target_type,
             timer.action, timer.fire_at, timer.status]
        );

        this.TIMER_MAP[timer.timer_cid] = timer;
        this._ensureTick();
        return timer;
    }

    // ========================================================================
    // PRIVATE: THE TICK
    // ========================================================================

    /**
     * Start the tick if it is not already running. Idempotent, and called from
     * every path that arms something, so nothing depends on load() having run
     * first — a reminder armed by a watch during boot ticks like anything else.
     */
    _ensureTick() {
        if (this._tick) return;
        this._tick = setInterval(() => this._onTick(), _TICK_MS);
        // Node keeps the process alive for a pending interval; this one must not
        // be the reason a shutting-down server lingers.
        this._tick.unref?.();
    }

    /**
     * Fire everything whose time has passed.
     *
     * ⚠ MARKED BEFORE INVOKED, NOT DELETED BEFORE INVOKED. The handlers own
     * their own map rows — _fireTimer in particular reads its row, AWAITS the
     * command and only removes the row afterwards — so deleting here would pull
     * the entry out from under them. `_firing` is what stops the NEXT tick
     * re-firing an entry whose handler is still in flight: without it a device
     * that takes longer than a second to ack would have its command re-sent
     * every second, which is the overflow's failure reached from the other
     * direction.
     *
     * ⚠ NOT AWAITED. One slow fire must not delay everything else due in the
     * same tick, and a rejection must not become an unhandled one — so each is
     * dispatched and its failure caught here. The handlers log their own errors;
     * this catch is the backstop for a throw before they get that far.
     */
    _onTick() {
        const now = Date.now();

        const fireDue = (Map_, fire) => {
            for (const [key, entry] of Object.entries(Map_)) {
                if (entry._firing) continue;
                if (new Date(entry.fire_at).getTime() > now) continue;
                entry._firing = true;
                Promise.resolve(fire(key)).catch(error =>
                    log(this.app, 'ERROR', 'Timer', `Fire failed for ${key}`, error));
            }
        };

        fireDue(this.TIMER_MAP,     (cid) => this._fireTimer(cid));
        fireDue(this.REMINDER_MAP,  (key) => this._fireReminder(key));
        fireDue(this.COUNTDOWN_MAP, (key) => this._fireCountdown(key));
    }

    // ========================================================================
    // PRIVATE: AD-HOC FIRING
    // ========================================================================

    /**
     * Execute an ad-hoc timer's action, mark it fired, remove it and broadcast.
     * Called by the tick when fire_at has passed.
     *
     * @param {string} timer_cid
     */
    async _fireTimer(timer_cid) {
        const timer = this.TIMER_MAP[timer_cid];

        if (!timer) {
            log(this.app, 'WARN', 'Timer',
                `Fire called for unknown or already-removed timer: ${timer_cid}`);
            return;
        }

        // An override window fires NO command — it just expires and releases the
        // suppression, letting routines control the target again.
        const isOverride = timer.timer_type === 'override';

        log(this.app, 'INFO', 'Timer', isOverride
            ? `User override ${timer_cid} expired on ${timer.target_cid} — releasing suppression`
            : `Firing timer ${timer_cid}: ${timer.action} → ${timer.target_cid}`);

        // ⚠ REMOVED IN A finally, SO A THROW CANNOT STRAND IT. The tick marked
        // this entry _firing and will never touch it again, so an entry left
        // behind by a throw stayed forever — and for an override that is not
        // cosmetic: getActiveOverride reads the map without looking at fire_at,
        // so routines stayed locked out of the device until a restart.
        try {
            if (!isOverride) {
                // ★ A TIMER IS A RUN OF ONE STEP, with nobody watching when it fires,
                // so it reports the way any such run does: the report closes into a
                // `run.failed` notice (Notification.closeRunReport). This used to be a
                // log line, so "turn the heater off in 30 minutes" could fail silently.
                const report = newRunReport();
                try {
                    await this._sendCommand(timer.target_cid, timer.target_type, timer.action, report);
                } catch (error) {
                    log(this.app, 'ERROR', 'Timer',
                        `Timer ${timer_cid} fire failed: ${error.message}`);
                    const why = await scrubCids(this.app, error.message);
                    addProblem(report, {
                        ...failureFields(error, timer.target_cid),
                        text: `The timer to turn ${await cidName(this.app, baseCid(timer.target_cid))} ` +
                              `${timer.action}: ${error.code === 'UNCONFIRMED' ? why : `failed — ${why}`}`,
                        key:  timer_cid,
                    });
                }
                await this.app.Notification?.closeRunReport(report);
            } else {
                // Window elapsed — DeviceService clears the hold indicator (if any).
                await this.app.UserOverride.onWindowEnded(timer.target_cid);
            }
        } finally {
            delete this.TIMER_MAP[timer_cid];
        }

        await this.app.Database.run(
            `UPDATE timer SET status = 'fired', fired_at = ? WHERE timer_cid = ?`,
            [new Date().toISOString(), timer_cid]
        );

        log(this.app, 'INFO', 'Timer', `Ad-hoc timer ${timer_cid} complete`);

        this.app.broadcastEvent(EVENTS.TIMER_FIRED, {
            timer_cid,
            target_cid: timer.target_cid,
            action:     timer.action,
        });
    }

    /**
     * Send an ad-hoc timer's action command to its target.
     * Fans out to all group members when target_type is 'group'.
     *
     * @param {string} target_cid
     * @param {string} target_type  'cluster' | 'group'
     * @param {string} action       'on' | 'off'
     * @param {object} report       the fire's run report — see _fireTimer
     */
    async _sendCommand(target_cid, target_type, action, report) {
        // Capitalize to match protocol command dictionary names ('On', 'Off')
        const command = action.charAt(0).toUpperCase() + action.slice(1);

        if (target_type === 'group') {
            await this._sendCommandToGroup(target_cid, command, report);
            return;
        }

        // The report rides the context so a refusing interlock leaves the saying
        // to this run (Interlocks.refusal).
        const result = await this.app.DeviceService.processClusterCommand(
            target_cid, command, null, 'timer', { report }
        );
        throwIfStepFailed(result, `Command "${command}"`, target_cid);
    }

    /**
     * Fan-out a command to all members of a group in parallel — the routine
     * engine's own fan-out (RunReport.fanOutToGroup), which is what makes a
     * member an interlock refused count as a failure here too, and names each
     * failed member and why.
     *
     * @param {string} group_cid
     * @param {string} command
     * @param {object} report
     */
    async _sendCommandToGroup(group_cid, command, report) {
        const what = `Command "${command}"`;
        await fanOutToGroup(this.app, group_cid, async cluster_cid => {
            const result = await this.app.DeviceService.processClusterCommand(
                cluster_cid, command, null, 'timer', { report });
            throwIfStepFailed(result, what, cluster_cid);
            return result;
        }, {
            skipped: `command "${command}"`,
            settled: what,
            source:  'Timer',
            onEmpty: group => addProblem(report, {
                text:  `The timer for group "${group.name}" did nothing — the group has no members`,
                key:   group_cid,
                cause: `empty:${group_cid}`,
            }),
        });
    }

    // ========================================================================
    // PRIVATE: ATTRIBUTE CHANGE HANDLER (ad-hoc same-state auto-cancel)
    // ========================================================================

    /**
     * Evaluate active ad-hoc timers against an incoming attribute change.
     * Called by Event.onEndpointAttributeChange() after state has updated.
     *
     * Reminders are NOT handled here — Watch drives those.
     *
     * @param {string} attribute_cid - Full attribute-level composite ID (depth 6)
     * @param {*}      old_value     - Previous attribute value (unused; kept for call parity)
     * @param {*}      new_value     - Current resolved attribute value
     */
    async _onAttributeChange(attribute_cid, old_value, new_value) {
        for (const timer_cid of Object.keys(this.TIMER_MAP)) {
            const timer = this.TIMER_MAP[timer_cid];
            if (timer) this._handleAdhocAttributeChange(timer_cid, timer, attribute_cid, new_value);
        }
    }

    /**
     * Auto-cancel an ad-hoc timer if the target cluster is already in the
     * desired state (the timer would fire a no-op command).
     *
     * Only applies to cluster targets — group fan-out is too complex for
     * a simple same-state check in V1.
     *
     * @param {string} timer_cid
     * @param {object} timer      - TIMER_MAP entry
     * @param {string} attribute_cid
     * @param {*}      new_value
     */
    _handleAdhocAttributeChange(timer_cid, timer, attribute_cid, new_value) {
        // Override windows are not state-seeking — a matching state must NOT
        // cancel them (the whole point is to hold against routines, not a value).
        if (timer.timer_type !== 'adhoc') return;
        // Firing now: this is the change it is making.
        if (timer._firing) return;

        // Only handle cluster targets (group auto-cancel is deferred to V2)
        if (timer.target_type !== 'cluster') return;

        // The changed attribute must belong to this timer's target cluster
        if (!attribute_cid.startsWith(timer.target_cid + '.')) return;

        // If the device is already in the state the timer would set, cancel it
        if (String(new_value).toLowerCase() === timer.action.toLowerCase()) {
            log(this.app, 'INFO', 'Timer',
                `Auto-cancelling ad-hoc timer ${timer_cid} — ` +
                `target already in state "${timer.action}"`);

            this.cancel(timer_cid, 'auto').catch(err => {
                log(this.app, 'ERROR', 'Timer',
                    `Auto-cancel failed for ${timer_cid}: ${err.message}`);
            });
        }
    }
}
