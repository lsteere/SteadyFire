// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// USER OVERRIDE
// ============================================================================
// Don't fight the user: when someone sets an on/off service by hand, routine/
// watch/mode control of that service is suppressed. Enforcement lives at the
// two command chokepoints in DeviceService (processClusterCommand +
// writeClusterAttribute), the sole callers of the adapter's send/write, which
// ask isSuppressed. Origin is read from initiated_by: {watch, routine, mode}
// are suppressed; {ui, physical, timer} pass. Two modes, selected per service
// (and resolved from user_override_seconds):
//
//   TIMER  (> 0 seconds): suppression for a fixed window, then auto-release.
//                         Rides the 'override' timer in App.Timer.
//   TOGGLE (OVERRIDE_TOGGLE sentinel): an indefinite latch armed only when the
//                         user COUNTERMANDS the last routine state, released
//                         when they flip the service back. No clock; the latch
//                         lives in HELD and persists across restart.
//
// A hold can also drive a per-service indicator (e.g. a night light) on while
// held and off on release, and a toggle hold broadcasts OVERRIDE_HOLD_CHANGED
// so the home screen and any future watch can react to it.
//
// What a cluster IS — on/off, overridable, its configured level — is still
// DeviceService's; this asks it.
// ============================================================================

import { EVENTS, ORIGIN, LOG_EVENT } from '../../../shared/Shared.js';
import { log } from '../../../shared/Utils.js';
import { parseId, isGroupCid, TARGET } from '../../../shared/cid.js';
import { STEP } from '../../../shared/RoutineBlocks.js';

export class UserOverride {
    /** initiated_by values that a user override suppresses. 'curve-follow' is the
     *  standing curve re-assertion (App.CurveFollower) — an autonomous actor, so it
     *  yields to a held service. (The one-shot activation swap uses 'curve', which
     *  is NOT suppressed: it only ever completes a manual/routine on the user just
     *  asked for.)
     *
     *  ⚠ 'alert' IS DELIBERATELY ABSENT, and it is the one omission worth stating.
     *  The override exists so routine control does not fight a user over a
     *  service's ongoing STATE — a light they turned off staying off. An alert is
     *  not control of a device; it is the system telling a person something they
     *  asked to be told, and it reaches them THROUGH a device. Suppressing it
     *  would mean someone who once silenced a speaker never hears the smoke
     *  alarm. Alerts already carry their own policy — severity, quiet hours,
     *  channels — and that is where "should this be heard now" is decided.
     *
     *  ★ THAT EXCLUSION IS NOW A BELT BESIDE BRACES, not the mechanism. It said
     *  "a speaker is not the kind of thing an override protects" using the only
     *  vocabulary available at the time — WHO sent the command. Migration 2032
     *  states the same fact where it belongs, on the TYPE
     *  (endpoint_type_dict.is_overridable, checked by
     *  DeviceService.isOverridableService), so the answer no longer depends on
     *  an alert being recognisable as an alert. That is what lets alerts become
     *  routines without a held speaker swallowing the leak alarm. */
    static _AUTONOMOUS_ORIGINS = [ORIGIN.WATCH, ORIGIN.SCHEDULE_DO, ORIGIN.ROUTINE, ORIGIN.MODE, ORIGIN.CURVE_FOLLOW];

    /** user_override_seconds sentinel selecting the indefinite toggle latch. */
    static OVERRIDE_TOGGLE = -1;

    constructor(app) {
        this.app = app;
        this.HELD            = {};  // on/off cluster_cid -> { held_state, held_since } (active toggle holds)
        this.LAST_AUTO_STATE = {};  // on/off cluster_cid -> 'on'|'off' last set by watch/routine/mode
    }

    /**
     * Whether a command from `initiated_by` to `cluster_cid` should be skipped
     * because the service is under a user override — either an active toggle hold
     * or a timer window. Logs the skip.
     *
     * @param {string} cluster_cid
     * @param {string} initiated_by
     * @returns {boolean}
     */
    isSuppressed(cluster_cid, initiated_by) {
        if (!UserOverride._AUTONOMOUS_ORIGINS.includes(initiated_by)) return false;
        if (!this.app.DeviceService.isOverridableService(cluster_cid)) return false;

        // The override is keyed on the service's on/off cluster, but an autonomous
        // command can land on a sibling cluster of the same service — e.g. Matter
        // swaps an "On" into MoveToLevelWithOnOff on the LevelControl cluster, which
        // would still turn the service on. Resolve back to the on/off cluster so the
        // held state is found no matter which cluster of the service is targeted.
        const { endpoint_cid } = parseId(cluster_cid);
        const onOffCid = this.app.DeviceService.getOnOffClusterCid(endpoint_cid) ?? cluster_cid;

        const held = !!this.HELD[onOffCid];
        if (!held && !this.app.Timer?.getActiveOverride(onOffCid)) return false;

        log(this.app, 'INFO', 'UserOverride',
            `Command to ${cluster_cid} suppressed — user override ${held ? 'hold' : 'window'} active (origin: ${initiated_by})`);
        return true;
    }

    /**
     * Resolve a service's override setting (seconds). NULL — never set — is Off:
     * there is no house-wide default, so a service holds only when someone
     * chose that for it.
     *   0 → off · OVERRIDE_TOGGLE → toggle latch · > 0 → timer window seconds
     *
     * @param {string} cluster_cid
     * @returns {Promise<number>}
     */
    async _resolveSeconds(cluster_cid) {
        const { endpoint_cid } = parseId(cluster_cid);
        const row = await this.app.Database.get(
            `SELECT user_override_seconds FROM service_settings WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        return row?.user_override_seconds ?? 0;
    }

    /**
     * Would a manual change to this service engage a hold? True only when all
     * three hold: it is an on/off service, its TYPE is overridable, and its mode
     * is anything but Off (NULL, never set, is Off — as in _resolveOverrideSeconds).
     *
     * ★ THE SERVICE, NOT JUST THE VALUE. This used to look at the mode alone, so
     * with the (since removed) house-wide default on it answered true for a
     * speaker or a sensor that can never hold. Its only consumer then was a row inside a card that had
     * already gated on type, so nothing showed it; once the device page drew a
     * hold icon from it, the loose answer would have put the icon on everything.
     * Same two gates handleUserOnOffChange arms behind, so the projection and the
     * runtime cannot disagree.
     *
     * @param {string}      endpoint_cid
     * @param {number|null} user_override_seconds  the raw per-service setting
     * @returns {boolean}
     */
    engagesHold(endpoint_cid, user_override_seconds) {
        if (!this.app.DeviceService.getOnOffClusterCid(endpoint_cid)) return false;
        if (!this.app.DeviceService.isOverridableService(endpoint_cid)) return false;
        return (user_override_seconds ?? 0) !== 0;
    }

    /**
     * Is anything autonomous wired to control this service? The user override only
     * exists to stop an routine from undoing a manual change, so if nothing can
     * act on this service there is nothing to suppress and no override should arm.
     *
     * Counts (inclusive — under-counting would silently drop the user's protection):
     *  1. an assigned level curve — App.CurveFollower re-asserts it on the clock
     *     (and a 0% row switches the service off), which is exactly the fight the
     *     override exists to stop, with no routine or watch involved,
     *  2. a routine action targeting this on/off cluster or any cluster on its
     *     endpoint (target_cid = cluster_cid or endpoint_cid.%),
     *  3. a routine action targeting a group this cluster belongs to, and
     *  4. a watch on this service, or on a group it belongs to, whose Run reaches
     *     an action on '@watch' — "if it's left on, turn IT off" drives the
     *     service without any routine naming it. Through Run Routine too: the
     *     nested routine inherits the firing source.
     *
     * ★ A watch that only READS the service is not a driver: "when it turns on,
     *   notify me" has nothing to suppress, and counting it armed a hold that sat
     *   on Active Timers and lit its indicator while holding nothing back.
     * ★ Disabled routines and watches COUNT. Switching off the thing the override
     *   protects against for a while is not the same as it not existing.
     * ★ The behaviors page asks the same question to decide whether to show the
     *   User Override card (its Controls lens, behavior.js) — change both.
     *
     * @param {string} cluster_cid  the on/off cluster the user just set
     * @returns {Promise<boolean>}
     */
    async _serviceHasRoutineTarget(cluster_cid) {
        const { endpoint_cid } = parseId(cluster_cid);
        const endpointLike = `${endpoint_cid}.%`;

        // 1. A level curve the service follows. Checked first — it's an in-memory
        //    lookup, and it's the one autonomous actor that needs no wiring at all.
        if (this.app.DeviceService.LEVEL_CURVE_CIDS?.[endpoint_cid]) return true;

        // 2. A routine action targeting this service directly.
        const directRoutine = await this.app.Database.get(
            `SELECT 1 FROM routine_action
             WHERE target_cid = ? OR target_cid LIKE ?
             LIMIT 1`,
            [cluster_cid, endpointLike]
        );
        if (directRoutine) return true;

        // 3. A routine action targeting a group this cluster is a member of.
        const groupCids = this.app.Group.getGroupsContaining(cluster_cid)
            .map(g => g.cluster_group_cid);
        if (groupCids.length > 0) {
            const placeholders = groupCids.map(() => '?').join(', ');
            const groupRoutine = await this.app.Database.get(
                `SELECT 1 FROM routine_action
                 WHERE target_cid IN (${placeholders})
                 LIMIT 1`,
                groupCids
            );
            if (groupRoutine) return true;
        }

        // 4. A watch fired by this service (or a group it is in) whose Run
        //    reaches an '@watch' action, following run_routine links.
        const sourceMatch = ['(s.target_cid LIKE ?)'];
        const sourceArgs  = [endpointLike];
        for (const g of groupCids) {
            sourceMatch.push(`(s.target_type = 'group' AND (s.target_cid = ? OR s.target_cid LIKE ?))`);
            sourceArgs.push(g, `${g}:%`);
        }
        const firerRoutine = await this.app.Database.get(
            `WITH RECURSIVE reach(routine_cid) AS (
                 SELECT a.action_cid
                 FROM action a
                 JOIN watch_source s ON s.source_cid = a.owner_cid
                 WHERE s.fire_mode <> 'schedule_do'
                   AND (${sourceMatch.join(' OR ')})
                 UNION
                 SELECT ra.target_routine_cid
                 FROM routine_action ra
                 JOIN reach r ON r.routine_cid = ra.routine_cid
                 WHERE ra.action_type = ? AND ra.target_routine_cid IS NOT NULL
             )
             SELECT 1 FROM routine_action ra
             JOIN reach r ON r.routine_cid = ra.routine_cid
             WHERE ra.target_cid = ?
             LIMIT 1`,
            [...sourceArgs, STEP.RUN_ROUTINE, TARGET.WATCH]
        );
        return !!firerRoutine;
    }

    /**
     * Record the on/off state an autonomous actor (watch/routine/mode) just set.
     * This is the reference toggle mode countermands against. Called from Event on
     * autonomous on/off changes.
     *
     * @param {string} cluster_cid
     * @param {*}      new_value
     */
    recordAutoOnOffState(cluster_cid, new_value) {
        const state = this.app.DeviceService.onOffState(new_value);
        if (state) this.LAST_AUTO_STATE[cluster_cid] = state;
    }

    /**
     * Handle a user (physical/ui) on/off change: release an active toggle hold if
     * the user flipped back, otherwise arm the configured override (timer window
     * or toggle latch). Called from Event BEFORE watch evaluation so a routine
     * this very change would fire can't beat the suppression.
     *
     * @param {string} cluster_cid   the on/off cluster the user just set
     * @param {*}      new_value     resolved new state
     * @param {string} [initiated_by='physical']  the acting origin ('physical' | 'ui'),
     *                 recorded on the hold's audit event
     */
    async handleUserOnOffChange(cluster_cid, new_value, initiated_by = ORIGIN.PHYSICAL) {
        if (!this.app.DeviceService.isOnOffCluster(cluster_cid)) return;

        const state = this.app.DeviceService.onOffState(new_value);
        if (!state) return;

        // An active toggle hold releases the moment the user flips the service off
        // its held state (the "toggle it back" gesture). While held, we leave
        // arming/timers alone — the user is already in control.
        const held = this.HELD[cluster_cid];
        if (held) {
            if (state !== held.held_state) await this.releaseHold(cluster_cid, 'user');
            return;
        }

        // A type that cannot be overridden never arms. Suppression already
        // refuses it (isSuppressed), so a hold armed here would sit
        // on Active Timers and light its indicator while suppressing nothing.
        // Below the release above on purpose: a latch stranded by a type flip
        // must still let go when the user flips it back.
        if (!this.app.DeviceService.isOverridableService(cluster_cid)) return;

        // Nothing autonomous can fight the user on this service — no curve,
        // routine, group routine, or '@watch' Run reaches it — so there is
        // nothing to suppress. Skip
        // arming the override entirely (no timer window, no toggle latch).
        if (!(await this._serviceHasRoutineTarget(cluster_cid))) return;

        const seconds = await this._resolveSeconds(cluster_cid);

        if (seconds === UserOverride.OVERRIDE_TOGGLE) {
            // Toggle mode arms only on a COUNTERMAND — a manual flip contradicting
            // the last state an routine set. With no prior routine state
            // there is nothing to fight, so a plain manual touch never latches
            // (this is what prevents a one-time touch locking routines out).
            //
            // A 0 curve is itself a STANDING automatic "off" assertion (presence
            // etc. will keep sending Off), so a manual on during a 0 window is
            // always a countermand even before any Off has fired — treat the
            // curve's intent as the last-auto state so the latch engages and
            // routine can't immediately undo the user.
            const { endpoint_cid } = parseId(cluster_cid);
            const curveIntent = this.app.DeviceService.getConfiguredLevel(endpoint_cid) === 0 ? 'off' : null;
            const lastAuto    = this.LAST_AUTO_STATE[cluster_cid] ?? curveIntent;
            if (lastAuto && state !== lastAuto) await this.engageHold(cluster_cid, state, initiated_by);
            return;
        }

        if (seconds > 0) {
            await this.app.Timer.armOverride(cluster_cid, seconds, state);
            // A timed window is a hold too, so it drives the same indicator as a
            // toggle latch — on for the duration, off when the window ends (see
            // onWindowEnded, called back from Timer on expiry/cancel).
            const { endpoint_cid } = parseId(cluster_cid);
            await this._fireIndicator(endpoint_cid, true);
            this._logHoldEvent(cluster_cid, true, { mode: 'timer', held_state: state, seconds, initiated_by });
        }
        // seconds === 0 → override disabled for this service.
    }

    /**
     * Record an override-hold transition in the audit log so it appears in the
     * per-service event timeline alongside the value changes. One writer for both
     * hold modes (toggle latch + timed window); fire-and-forget via EventLog.
     *
     * The hold is keyed on the on/off cluster, so target_cid = cluster_cid — it
     * matches the endpoint prefix the event-log query scopes by.
     *
     * @param {string}  cluster_cid       on/off cluster the hold is keyed on
     * @param {boolean} engaged           true = engaged, false = released
     * @param {object}  [info]
     * @param {string}  [info.mode]         'toggle' | 'timer'
     * @param {string}  [info.held_state]   'on' | 'off' (engage)
     * @param {number}  [info.seconds]      window length (timed engage)
     * @param {string}  [info.reason]       release reason ('expired' | 'cancelled' | 'user')
     * @param {string}  [info.initiated_by] acting origin for an engage ('physical' | 'ui')
     */
    _logHoldEvent(cluster_cid, engaged, info = {}) {
        const { mode, held_state = null, seconds = null, reason = null, initiated_by = null } = info;
        // Timer expiry is the system letting go; every other transition is the user.
        const byTimer = reason === 'expired';
        const metadata = { mode };
        if (held_state) metadata.held_state = held_state;
        if (seconds)    metadata.seconds    = seconds;
        if (reason)     metadata.reason     = reason;
        this.app.EventLog?.record({
            event_type:   LOG_EVENT.OVERRIDE_HOLD,
            source:       byTimer ? 'system' : 'user',
            target_cid:   cluster_cid,
            new_value:    engaged ? 'engaged' : 'released',
            initiated_by: engaged ? (initiated_by ?? ORIGIN.PHYSICAL) : (byTimer ? ORIGIN.TIMER : ORIGIN.PHYSICAL),
            metadata,
        });
    }

    /**
     * Engage an indefinite toggle hold: latch the held state, persist it (survives
     * restart), switch the configured indicator on, and broadcast the change.
     *
     * @param {string} cluster_cid
     * @param {string} state  'on' | 'off' the user is being held at
     */
    async engageHold(cluster_cid, state, initiated_by = ORIGIN.PHYSICAL) {
        const { endpoint_cid } = parseId(cluster_cid);
        const held_since = new Date().toISOString();
        this.HELD[cluster_cid] = { held_state: state, held_since };

        await this.app.Database.run(
            `INSERT INTO service_settings (endpoint_cid, override_held, override_held_state, override_held_since)
             VALUES (?, 1, ?, ?)
             ON CONFLICT(endpoint_cid) DO UPDATE SET
                 override_held       = 1,
                 override_held_state = excluded.override_held_state,
                 override_held_since = excluded.override_held_since`,
            [endpoint_cid, state, held_since]
        );

        log(this.app, 'INFO', 'UserOverride',
            `User override hold engaged on ${cluster_cid} (held ${state}) — routines suppressed until the user flips it back`);

        await this._fireIndicator(endpoint_cid, true);
        this._logHoldEvent(cluster_cid, true, { mode: 'toggle', held_state: state, initiated_by });

        this.app.broadcastEvent(EVENTS.OVERRIDE_HOLD_CHANGED, {
            cluster_cid, endpoint_cid, active: true, held_state: state, held_since,
        });
    }

    /**
     * Release an active toggle hold (user flipped back, or manual release from the
     * home screen): clear the latch, persist, switch the indicator off, broadcast.
     *
     * @param {string} cluster_cid
     * @param {string} [reason='user']
     * @returns {Promise<boolean>} true if a hold was active and cleared
     */
    async releaseHold(cluster_cid, reason = 'user') {
        if (!this.HELD[cluster_cid]) return false;

        const { endpoint_cid } = parseId(cluster_cid);
        delete this.HELD[cluster_cid];

        await this.app.Database.run(
            `UPDATE service_settings SET override_held = 0, override_held_state = NULL, override_held_since = NULL
             WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );

        log(this.app, 'INFO', 'UserOverride',
            `User override hold released on ${cluster_cid} (reason: ${reason}) — routines may control it again`);

        await this._fireIndicator(endpoint_cid, false);
        this._logHoldEvent(cluster_cid, false, { mode: 'toggle', reason });

        this.app.broadcastEvent(EVENTS.OVERRIDE_HOLD_CHANGED, {
            cluster_cid, endpoint_cid, active: false,
        });
        return true;
    }

    /**
     * A timed override window on `cluster_cid` has ended (expired or cancelled) —
     * switch its hold indicator off. The timer window is the suppression state for
     * timed mode (there is no HELD latch), so this only mirrors the
     * indicator; Timer calls it back from the two window-end paths. A re-arm is
     * skipped there so the indicator stays on across it.
     *
     * @param {string} cluster_cid  the on/off cluster the window was keyed on
     * @param {string} [reason='expired']  'expired' (ran out) | 'cancelled' (ended early)
     */
    async onWindowEnded(cluster_cid, reason = 'expired') {
        const { endpoint_cid } = parseId(cluster_cid);
        await this._fireIndicator(endpoint_cid, false);
        this._logHoldEvent(cluster_cid, false, { mode: 'timer', reason });
    }

    /**
     * Forget a service's hold indicator — called when its override is saved to a
     * mode that engages no hold (engagesHold false: Off, or a type that
     * cannot be held). An indicator only means something while a hold can run;
     * left saved it did nothing, yet still listed as a used-by on the indicator
     * service's page, with no card left to clear it from (migration 3022).
     *
     * ★ A hold or window already running when the mode goes Off keeps running
     * until it ends, as before. Its indicator is switched off FIRST: the release
     * reads the indicator from the table, so clearing it unlit would leave the
     * light on for good.
     *
     * @param {string} endpoint_cid
     * @returns {Promise<boolean>} true if an indicator was set and is now cleared
     */
    async dropIndicator(endpoint_cid) {
        const row = await this.app.Database.get(
            `SELECT override_indicator_cid FROM service_settings WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        if (!row?.override_indicator_cid) return false;

        const onOffCid = this.app.DeviceService.getOnOffClusterCid(endpoint_cid);
        if (onOffCid && (this.HELD[onOffCid] || this.app.Timer?.getActiveOverride(onOffCid))) {
            await this._fireIndicator(endpoint_cid, false);
        }
        await this.app.Database.run(
            `UPDATE service_settings SET override_indicator_cid = NULL WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        return true;
    }

    /**
     * Switch a service's configured hold indicator on or off. No-op when none is
     * set. Commanded with a non-autonomous origin so it is never itself suppressed.
     *
     * ★ The column names the SERVICE (or group) that was picked; its on/off
     * cluster is found here, now. It once held the cluster, so the app could name
     * the choice only by finding that cluster in the live device list, and a
     * device missing from memory showed as a raw cid (migration 4013).
     *
     * @param {string}  endpoint_cid  the held service
     * @param {boolean} on
     */
    async _fireIndicator(endpoint_cid, on) {
        const row = await this.app.Database.get(
            `SELECT override_indicator_cid FROM service_settings WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        const target_cid = row?.override_indicator_cid;
        if (!target_cid) return;

        const command = on ? 'On' : 'Off';

        // Never the held service itself: switching it would undo what the hold
        // protects. Saving refuses it, but a group can gain the service as a member
        // after it was picked, and a row may predate the refusal. Silent: nothing is
        // left for anyone to fix.
        const isHeld = cid => parseId(cid).endpoint_cid === endpoint_cid;

        try {
            if (isGroupCid(target_cid)) {
                for (const member_cid of this.app.Group?.getGroup(target_cid)?.members ?? []) {
                    if (isHeld(member_cid)) continue;
                    await this.app.DeviceService.processClusterCommand(member_cid, command, null, 'override', { origin: ORIGIN.INDICATOR });
                }
                return;
            }
            if (isHeld(target_cid)) return;
            const on_off_cid = this.app.DeviceService.getOnOffClusterCid(target_cid);
            if (!on_off_cid) {
                log(this.app, 'WARN', 'UserOverride',
                    `Override hold indicator ${target_cid} cannot be switched ${command}: it is not available`);
                return;
            }
            await this.app.DeviceService.processClusterCommand(on_off_cid, command, null, 'override', { origin: ORIGIN.INDICATOR });
        } catch (error) {
            log(this.app, 'ERROR', 'UserOverride',
                `Override hold indicator ${command} failed on ${target_cid}: ${error.message}`);
        }
    }

    /**
     * Active toggle holds, projected for the client (home screen "manual hold"
     * rows). Names are resolved client-side from the cid, as for timers.
     *
     * @returns {Array<{cluster_cid: string, endpoint_cid: string, held_state: string, held_since: string}>}
     */
    listManualHolds() {
        return Object.entries(this.HELD).map(([cluster_cid, h]) => ({
            cluster_cid,
            endpoint_cid: parseId(cluster_cid).endpoint_cid,
            held_state:   h.held_state,
            held_since:   h.held_since,
        }));
    }

    /**
     * Restore persisted toggle holds into memory at startup. Must run after device
     * sync so the on/off cluster of each held service can be resolved. Called by
     * Server.js alongside Timer.load().
     */
    async load() {
        const rows = await this.app.Database.all(
            `SELECT endpoint_cid, override_held_state, override_held_since
             FROM service_settings WHERE override_held = 1`,
            []
        );

        let restored   = 0;
        const unresolved = [];
        for (const row of rows) {
            const cluster_cid = this.app.DeviceService.getOnOffClusterCid(row.endpoint_cid);
            if (!cluster_cid) {
                // The service is gone, is no longer on/off, or its fabric is not
                // in the index yet. Dropping it silently was indistinguishable
                // from the user's hold never having been saved, so say it —
                // a later sync re-runs this and will pick it up if it resolves.
                unresolved.push(row.endpoint_cid);
                continue;
            }
            this.HELD[cluster_cid] = {
                held_state: row.override_held_state,
                held_since: row.override_held_since,
            };
            restored++;
        }

        if (unresolved.length) {
            log(this.app, 'WARN', 'UserOverride',
                `${unresolved.length} user-override hold(s) could not be resolved to an on/off ` +
                `service — not restored: ${unresolved.join(', ')}`);
        }

        // Quiet on the common no-op: this now re-runs after every adapter sync,
        // and an unchanging "0 restored" every time would be noise.
        log(this.app, restored > 0 ? 'INFO' : 'DEBUG', 'UserOverride',
            `${restored} user-override hold(s) restored`);
    }
}
