// ============================================================================
// SCHEDULE ENGINE (schedule-source armer)
// ============================================================================
// Arms the clock-driven SOURCES of watches (trigger_source.fire_mode='schedule').
// A schedule source fires on an inline clock moment (target_type='moment',
// time_spec=<TimeSpec JSON> — a fixed time / sunrise / sunset ± offset, optionally
// gated to certain weekdays). This engine computes the next edge, arms a generic
// Timer countdown for it, and on fire hands off to Trigger.fireScheduleSource()
// (which evaluates modifiers and runs the source's run-list) before re-arming for
// the following edge.
//
// A named reusable Schedule is NOT a trigger source: a Schedule is a window /
// predicate used to GATE a device-change watch (App.Schedule.isActive), never to
// drive one. The "On a schedule" watch fork offers only moments.
//
// Division of labour:
//   App.Sun        — resolves an inline TimeSpec (fixed / sunrise / sunset ± offset) to a Date
//   ScheduleEngine — arming lifecycle, per schedule SOURCE
//   Timer          — pure countdown scheduling (startCountdown/cancelCountdown)
//   Trigger        — sole evaluator: modifiers gate which fires actually run
//
// Nothing about the next fire is persisted — it is always recomputed, so a
// restart simply re-derives. Fires missed while the server was down are skipped
// (only future edges are armed).
//
// Mounted on App.ScheduleEngine. Commands.js calls rearm(trigger_cid) after any
// save/toggle/delete of a watch; Config calls reloadAll() when the home location
// or region changes (sun/holiday-relative edges shift). The per-trigger ARMED
// index lets rearm/cancel work by trigger_cid even though arming is per source
// (a watch's sources are deleted+reinserted with fresh source_cids on update).
// ============================================================================

import { log }    from '../../../shared/Utils.js';
import { EVENTS } from '../../../shared/Shared.js';

const _LOOKAHEAD_DAYS = 366;   // matches App.Schedule: resolve up to a year out

export class Schedule {
    constructor(app) {
        this.app = app;
        // trigger_cid → Set(source_cid) of its currently armed schedule sources.
        this.ARMED = {};
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** Arm every enabled schedule source. Called once by Server.js at startup. */
    async load() {
        const rows = await this.app.Database.all(
            `SELECT DISTINCT ts.trigger_cid
             FROM trigger_source ts
             JOIN trigger t ON t.trigger_cid = ts.trigger_cid
             WHERE ts.fire_mode = 'schedule' AND ts.enabled = 1 AND t.enabled = 1`,
            []
        );
        for (const row of rows) await this.rearm(row.trigger_cid);
        log(this.app, 'INFO', 'ScheduleEngine', `${rows.length} watch(es) with schedule sources loaded`);
    }

    /**
     * Recompute and arm the next edge for every schedule source of one watch,
     * replacing any armed countdowns. Reads from the DB so it is safe after any
     * create/update/toggle — a watch that is disabled, deleted, or has no
     * schedule sources simply ends up unarmed.
     *
     * @param {string} trigger_cid
     */
    async rearm(trigger_cid) {
        this.cancel(trigger_cid);

        const sources = await this.app.Database.all(
            `SELECT ts.source_cid, ts.target_cid, ts.target_type, ts.time_spec,
                    t.name
             FROM trigger_source ts
             JOIN trigger t ON t.trigger_cid = ts.trigger_cid
             WHERE ts.trigger_cid = ? AND ts.fire_mode = 'schedule'
               AND ts.enabled = 1 AND t.enabled = 1`,
            [trigger_cid]
        );

        for (const row of sources) {
            await this._armSource({ trigger_cid, name: row.name }, row);
        }
    }

    /** Cancel every armed countdown for a watch (delete/disable/pre-rearm). */
    cancel(trigger_cid) {
        const armed = this.ARMED[trigger_cid];
        if (!armed) return;
        for (const source_cid of armed) {
            this.app.Timer.cancelCountdown(this._key(source_cid));
        }
        delete this.ARMED[trigger_cid];
    }

    /**
     * Re-arm every schedule source. Called when the home location or region
     * changes — armed sun/holiday-relative edges were computed with old data.
     */
    async reloadAll() {
        const rows = await this.app.Database.all(
            `SELECT DISTINCT ts.trigger_cid
             FROM trigger_source ts
             WHERE ts.fire_mode = 'schedule'`,
            []
        );
        for (const row of rows) await this.rearm(row.trigger_cid);
        log(this.app, 'INFO', 'ScheduleEngine', `Re-armed ${rows.length} watch(es) with schedule sources`);
    }

    /**
     * The armed next-fire ISO timestamp for one schedule source, or null.
     * (Client projection — attached per source.)
     */
    nextFireForSource(source_cid) {
        return this.app.Timer.getCountdownFireAt(this._key(source_cid));
    }

    /**
     * The earliest armed next-fire across all of a watch's schedule sources, or
     * null. (Client projection — the watch's headline next fire.)
     */
    nextFireAt(trigger_cid) {
        const armed = this.ARMED[trigger_cid];
        if (!armed) return null;
        let earliest = null;
        for (const source_cid of armed) {
            const at = this.app.Timer.getCountdownFireAt(this._key(source_cid));
            if (at && (!earliest || at < earliest)) earliest = at;
        }
        return earliest;
    }

    /** Nothing to tear down — Timer.shutdown() clears the countdowns. */
    shutdown() {
        this.ARMED = {};
        log(this.app, 'INFO', 'ScheduleEngine', 'Schedule engine stopped');
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    _key(source_cid) {
        return `schedule::${source_cid}`;
    }

    /**
     * Arm the next edge for a single schedule source.
     *
     * @param {{trigger_cid: string, name: string}} trigger
     * @param {object} source  - { source_cid, target_cid, target_type, time_spec }
     */
    async _armSource(trigger, source) {
        const next = await this._nextEdge(source);
        if (!next) {
            log(this.app, 'WARN', 'ScheduleEngine',
                `Schedule source on "${trigger.name}" has no upcoming edge (empty/unresolvable) — not armed`);
            return;
        }

        const label   = this._label(next.at);
        const fire_at = this.app.Timer.startCountdown(
            this._key(source.source_cid),
            next.at,
            () => this._fire(source.source_cid, label)
        );

        (this.ARMED[trigger.trigger_cid] ??= new Set()).add(source.source_cid);

        log(this.app, 'INFO', 'ScheduleEngine',
            `Schedule source on "${trigger.name}" armed (${label}) — fires at ${fire_at}`);

        this.app.broadcastEvent(EVENTS.SCHEDULE_ARMED, {
            trigger_cid: trigger.trigger_cid,
            source_cid:  source.source_cid,
            fire_at,
        });
    }

    /**
     * Compute the next clock edge for a schedule source (an inline moment).
     *
     * @param {object} source
     * @returns {Promise<{at: Date, kind: string}|null>}
     */
    async _nextEdge(source) {
        // A schedule source fires only on an inline clock moment. (A named Schedule
        // is a gating predicate, never a trigger — App.Schedule.isActive.)
        if (source.time_spec) {
            return this._nextMomentEdge(this._parseSpec(source.time_spec), new Date());
        }
        return null;
    }

    /**
     * Next occurrence of an inline moment after `after`. The moment is a TimeSpec
     * (fixed / sunrise / sunset ± offset) with an optional `days` array (0=Sun)
     * gating which weekdays it fires on; absent = every day.
     *
     * @param {object} spec   parsed time_spec
     * @param {Date}   after
     * @returns {{at: Date, kind: string}|null}
     */
    _nextMomentEdge(spec, after) {
        if (!spec) return null;
        const days = Array.isArray(spec.days) ? spec.days : null;
        const base = this._startOfDay(after);

        for (let d = 0; d <= _LOOKAHEAD_DAYS; d++) {
            const day = this._addDays(base, d);
            if (days && !days.includes(day.getDay())) continue;
            const at = this.app.Sun.resolveSpecToDate(spec, day);
            if (at && at > after) return { at, kind: 'on' };
        }
        return null;
    }

    _parseSpec(time_spec) {
        if (time_spec == null) return null;
        if (typeof time_spec === 'object') return time_spec;
        try { return JSON.parse(time_spec); } catch { return null; }
    }

    /** Human label for a fire instant ("21:30") — logs and the event log. */
    _label(date) {
        const hh = String(date.getHours()).padStart(2, '0');
        const mm = String(date.getMinutes()).padStart(2, '0');
        return `${hh}:${mm}`;
    }

    /**
     * Countdown callback: reload the source (it may have been disabled/deleted),
     * run it through the evaluator, then re-arm for the next edge — also on
     * failure, so one bad fire doesn't silence it.
     */
    async _fire(source_cid, label) {
        const row = await this.app.Database.get(
            `SELECT ts.source_cid, ts.target_cid, ts.target_type, ts.time_spec,
                    ts.trigger_cid, t.name
             FROM trigger_source ts
             JOIN trigger t ON t.trigger_cid = ts.trigger_cid
             WHERE ts.source_cid = ? AND ts.fire_mode = 'schedule'
               AND ts.enabled = 1 AND t.enabled = 1`,
            [source_cid]
        );

        // Gone (disabled/deleted while armed): drop it from the index, no re-arm.
        if (!row) {
            for (const set of Object.values(this.ARMED)) set.delete(source_cid);
            return;
        }

        const trigger = { trigger_cid: row.trigger_cid, name: row.name };
        try {
            await this.app.Trigger.fireScheduleSource(trigger, row, label);
        } catch (error) {
            log(this.app, 'ERROR', 'ScheduleEngine',
                `Schedule source ${source_cid} fire failed: ${error.message}`);
        }
        await this._armSource(trigger, row);
    }

    _startOfDay(d) {
        return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    }

    _addDays(d, n) {
        return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 0, 0, 0, 0);
    }
}
