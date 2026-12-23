// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SCHEDULE ENGINE (schedule-source armer)
// ============================================================================
// Arms the clock-driven SOURCES of watches (watch_source.fire_mode='schedule_do').
// A schedule source fires on an inline clock moment (target_type='moment',
// time_spec=<TimeSpec JSON> — a fixed time / sunrise / sunset ± offset, optionally
// gated to certain weekdays, to a holiday rule, or anchored to a named special
// date). This engine computes the next edge, arms a generic
// Timer countdown for it, and on fire hands off to Watch.fireScheduleSource()
// (which evaluates modifiers and runs the source's run-list) before re-arming for
// the following edge.
//
// A named reusable Schedule is NOT a watch source: a Schedule is a window /
// predicate used to GATE a device-change watch (App.ScheduleAllow.isActive), never to
// drive one. The "On a schedule" watch fork offers only moments.
//
// Division of labour:
//   App.Sun          — resolves an inline TimeSpec (fixed / sunrise / sunset ± offset) to a Date
//   ScheduleDoEngine — arming lifecycle, per schedule SOURCE
//   Timer            — pure countdown scheduling (startCountdown/cancelCountdown)
//   Watch            — sole evaluator: modifiers gate which fires actually run
//
// Nothing about the next fire is persisted — it is always recomputed, so a
// restart simply re-derives. Fires missed while the server was down are skipped
// (only future edges are armed), and so is one that comes due long after its
// time with the server up — a clock corrected under it (Day.js isMissedEdge).
//
// Mounted on App.ScheduleDoEngine. Watch.changed() calls rearm(watch_cid) after
// any save/toggle/delete of a watch; App.rearmClockDriven() calls reloadAll()
// when the home location, the holiday sets or the special dates change
// (sun/holiday-relative edges shift). The per-watch ARMED
// index lets rearm/cancel work by watch_cid even though arming is per source
// (a watch's sources are deleted+reinserted with fresh source_cids on update).
// ============================================================================

import { log, scrubCids } from '../../../shared/Utils.js';
import { EVENTS, formatDurationWords } from '../../../shared/Shared.js';
import { momentSpec } from '../../../shared/TimeSpec.js';
import { startOfDay, addDays, clockLabel, LOOKAHEAD_DAYS, isMissedEdge } from '../../../shared/Day.js';
import { newRunReport, addProblem } from './RunReport.js';

export class ScheduleDoEngine {
    constructor(app) {
        this.app = app;
        // watch_cid → Set(source_cid) of its currently armed schedule sources.
        this.ARMED = {};
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** Arm every enabled schedule source. Called once by Server.js at startup. */
    async load() {
        const rows = await this.app.Database.all(
            `SELECT DISTINCT ts.watch_cid
             FROM watch_source ts
             JOIN watch t ON t.watch_cid = ts.watch_cid
             WHERE ts.fire_mode = 'schedule_do' AND ts.enabled = 1 AND t.enabled = 1`,
            []
        );
        for (const row of rows) await this.rearm(row.watch_cid);
        log(this.app, 'INFO', 'ScheduleEngine', `${rows.length} watch(es) with schedule sources loaded`);
    }

    /**
     * Recompute and arm the next edge for every schedule source of one watch,
     * replacing any armed countdowns. Reads from the DB so it is safe after any
     * create/update/toggle — a watch that is disabled, deleted, or has no
     * schedule sources simply ends up unarmed.
     *
     * @param {string} watch_cid
     */
    async rearm(watch_cid) {
        this.cancel(watch_cid);

        const sources = await this.app.Database.all(
            `SELECT ts.source_cid, ts.target_cid, ts.target_type, ts.time_spec,
                    ts.special_date_cid, ts.special_offset_days,
                    t.name
             FROM watch_source ts
             JOIN watch t ON t.watch_cid = ts.watch_cid
             WHERE ts.watch_cid = ? AND ts.fire_mode = 'schedule_do'
               AND ts.enabled = 1 AND t.enabled = 1`,
            [watch_cid]
        );

        for (const row of sources) {
            await this._armSource({ watch_cid, name: row.name }, row);
        }
    }

    /** Cancel every armed countdown for a watch (delete/disable/pre-rearm). */
    cancel(watch_cid) {
        const armed = this.ARMED[watch_cid];
        if (!armed) return;
        for (const source_cid of armed) {
            this.app.Timer.cancelCountdown(this._key(source_cid));
        }
        delete this.ARMED[watch_cid];
    }

    /**
     * Re-arm every schedule source. Called when the home location or region
     * changes — armed sun/holiday-relative edges were computed with old data.
     */
    async reloadAll() {
        const rows = await this.app.Database.all(
            `SELECT DISTINCT ts.watch_cid
             FROM watch_source ts
             WHERE ts.fire_mode = 'schedule_do'`,
            []
        );
        for (const row of rows) await this.rearm(row.watch_cid);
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
    nextFireAt(watch_cid) {
        const armed = this.ARMED[watch_cid];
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
     * @param {{watch_cid: string, name: string}} watch
     * @param {object} source  - { source_cid, target_cid, target_type, time_spec, special_date_cid, special_offset_days }
     */
    async _armSource(watch, source) {
        const next = await this._nextEdge(source);
        if (!next) {
            log(this.app, 'WARN', 'ScheduleEngine',
                `Schedule source on "${watch.name}" has no upcoming edge (empty/unresolvable) — not armed`);
            return;
        }

        const label   = clockLabel(next.at);
        const fire_at = this.app.Timer.startCountdown(
            this._key(source.source_cid),
            next.at,
            ({ late_ms } = {}) => this._fire(source.source_cid, label, late_ms)
        );

        (this.ARMED[watch.watch_cid] ??= new Set()).add(source.source_cid);

        log(this.app, 'INFO', 'ScheduleEngine',
            `Schedule source on "${watch.name}" armed (${label}) — fires at ${fire_at}`);

        this.app.broadcastEvent(EVENTS.SCHEDULE_DO_ARMED, {
            watch_cid: watch.watch_cid,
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
        // is a gating predicate, never a watch — App.ScheduleAllow.isActive.)
        if (source.time_spec) {
            return this.nextMomentEdge(momentSpec(source), new Date());
        }
        return null;
    }

    /**
     * Next occurrence of an inline moment after `after`. The moment is a TimeSpec
     * (fixed / sunrise / sunset ± offset) whose TIME-of-day is resolved by Sun;
     * which DAYS it may land on is gated one of two ways:
     *
     *   special_date: { special_date_cid, offset_days }  — fires only on that date,
     *       shifted by the offset. The date IS the anchor, so `days`/`holidays`
     *       do not apply.
     *   days: [0..6] (0=Sun), absent = every day — optionally narrowed by
     *       `holidays` ('ignore' | 'skip' | 'only').
     *
     * Both questions are answered by App.Calendar, the same one "Allow" spans
     * ask, so a holiday means the same thing in both substrates.
     *
     * ★ PUBLIC because it is THE rule for "when does this moment next come
     * round", and App.Backup's schedule and App.CurveFollower's row edges ask
     * the same question. A second copy would be free to disagree about
     * holidays or sun anchors.
     *
     * @param {object} spec   parsed time_spec
     * @param {Date}   after
     * @returns {{at: Date, kind: string}|null}
     */
    nextMomentEdge(spec, after) {
        if (!spec) return null;
        const days    = Array.isArray(spec.days) ? spec.days : null;
        const special = spec.special_date?.special_date_cid ? spec.special_date : null;
        const base    = startOfDay(after);

        // From YESTERDAY: "sunset + 8h" belongs to the day before the one it
        // lands on, so a search made between midnight and then must ask for it.
        for (let d = -1; d <= LOOKAHEAD_DAYS; d++) {
            const day = addDays(base, d);

            if (special) {
                if (!this.app.Calendar?.matchesDateAnchor(
                    day, special.special_date_cid, special.offset_days)) continue;
            } else {
                if (days && !days.includes(day.getDay())) continue;
                if (!(this.app.Calendar?.passesHolidayRule(day, spec.holidays) ?? true)) continue;
            }

            const at = this.app.Sun.resolveSpecToDate(spec, day);
            if (at && at > after) return { at, kind: 'on' };
        }
        return null;
    }

    /**
     * Countdown callback: reload the source (it may have been disabled/deleted),
     * arm the next edge, then run it through the evaluator — armed first so
     * neither a failed fire nor one that never finishes can silence it.
     *
     * @param {number} [late_ms]  how far past its time the countdown fired
     */
    async _fire(source_cid, label, late_ms = 0) {
        const row = await this.app.Database.get(
            `SELECT ts.source_cid, ts.target_cid, ts.target_type, ts.time_spec,
                    ts.special_date_cid, ts.special_offset_days,
                    ts.watch_cid, t.name
             FROM watch_source ts
             JOIN watch t ON t.watch_cid = ts.watch_cid
             WHERE ts.source_cid = ? AND ts.fire_mode = 'schedule_do'
               AND ts.enabled = 1 AND t.enabled = 1`,
            [source_cid]
        );

        // Gone (disabled/deleted while armed): drop it from the index, no re-arm.
        if (!row) {
            for (const set of Object.values(this.ARMED)) set.delete(source_cid);
            return;
        }

        const watch = { watch_cid: row.watch_cid, name: row.name };

        // ★★ ARMED BEFORE IT RUNS, NOT AFTER. The fire below waits for the
        // routines to finish, so arming after it meant a routine that never
        // finished switched this schedule off for good — silently, until a
        // restart, and still off after the stuck run was cleared. Armed first,
        // a stuck run costs only the fires that land while it is stuck (each
        // skipped as "already running"); the first one after it clears runs.
        // Safe to arm now: the countdown fires at or after its edge, and the
        // next edge is computed strictly after `now`.
        await this._armSource(watch, row);

        // ★ A MISSED TIME IS SKIPPED, with the server up as with it down. Re-armed
        // above for the next edge, and not run now: a 6:30 wake-up is not wanted
        // at 7:05 because the clock was behind when it was armed.
        if (isMissedEdge(late_ms)) {
            log(this.app, 'WARN', 'ScheduleEngine',
                `Schedule source on "${row.name}" missed ${label} — it came due ` +
                `${formatDurationWords(Math.round(late_ms / 60000) * 60)} late (the clock moved?) and was skipped`);
            return;
        }

        try {
            await this.app.Watch.fireScheduleSource(watch, row, label);
        } catch (error) {
            log(this.app, 'ERROR', 'ScheduleEngine',
                `Schedule source ${source_cid} fire failed: ${error.message}`);
            // The routines it would have run never started, so no run of theirs
            // can say so: this is a run of its own, reported like one.
            const report = newRunReport();
            addProblem(report, {
                text: `"${row.name}" did not run at its scheduled time — ` +
                      `${await scrubCids(this.app, error.message)}`,
                key:  source_cid,
            });
            await this.app.Notification?.closeRunReport(report, { source_cid: row.watch_cid });
        }
    }
}
