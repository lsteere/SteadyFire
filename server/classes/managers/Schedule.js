// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SCHEDULE
// ============================================================================
// A Schedule is a first-class, reusable PREDICATE OVER TIME: "is instant T
// inside this schedule?" Every consumer (watches, notes, …) just holds a
// schedule_cid and asks two questions:
//
//   isActive(cid, at)   -> bool                 gating: show a note? allow now?
//   nextEdge(cid, after)-> { at, kind }         firing: arm a timer on on/off
//   status(cid)         -> { active, until }    convenience for UI/notes
//
// A schedule = OR of its segments. Each segment = (which days qualify) x
// (which window within the day). Per-day frames and multiple frames per day
// are simply multiple segments.
//
//   recurrence — which days qualify (see add_schedule.sql):
//     weekly  : day-of-week bitmask + holiday rule (ignore|skip|only)
//     date    : a calendar month/day (annual unless year given)
//     holiday : a named holiday +/- a day offset
//   start_spec / end_spec — the window, resolved by Sun (fixed / sunrise /
//     sunset). NULL start = 00:00, NULL end = 24:00. end <= start = overnight.
//
// Schedule composes App.Sun (time anchors) and App.Calendar (date anchors)
// but owns NO timers and emits NO firing events — consumers that want a point
// fire arm their own generic Timer off nextEdge() and re-arm. This keeps the
// predicate pure and Watch the sole evaluator.
//
// Mounted on App.Schedule. (The legacy schedule-watch arming engine lives
// on App.ScheduleEngine until Phase 3 folds it into Watch.)
// ============================================================================

import { log, buildCid } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { DAYS }           from '../../../shared/Shared.js';

// getDay() (0=Sun..6=Sat) -> the matching DAYS bit.
const _DAY_BITS = [
    DAYS.SUNDAY, DAYS.MONDAY, DAYS.TUESDAY, DAYS.WEDNESDAY,
    DAYS.THURSDAY, DAYS.FRIDAY, DAYS.SATURDAY,
];

// Days to scan for the next edge. Must cover annual recurrences (a birthday or
// a holiday-anchored segment fires once a year), so a full year plus slack.
const _LOOKAHEAD_DAYS = 370;

export class Schedule {
    constructor(App) {
        this.App = App;
    }

    // ========================================================================
    // PREDICATE API
    // ========================================================================

    /**
     * Is the schedule active at `at`? OR across segments. Considers occurrences
     * anchored on `at`'s day and the day before (to catch overnight windows
     * that have wrapped past midnight).
     *
     * @param {string} schedule_cid
     * @param {Date}   [at=now]
     * @returns {Promise<boolean>}
     */
    async isActive(schedule_cid, at = new Date()) {
        const segments = await this._loadSegments(schedule_cid);
        if (segments.length === 0) return false;

        const today = this._startOfDay(at);
        const intervals = [
            ...this._dayIntervals(segments, this._addDays(today, -1)),
            ...this._dayIntervals(segments, today),
        ];
        return intervals.some(i => at >= i.from && at < i.to);
    }

    /**
     * The next on/off transition strictly after `after`, or null when none is
     * found within the lookahead. Days are scanned in order, so the first day
     * yielding any edge holds the earliest.
     *
     * @param {string}      schedule_cid
     * @param {Date}        [after=now]
     * @param {'on'|'off'}  [kind=null]  restrict to on- or off-edges only
     * @returns {Promise<{at: Date, kind: 'on'|'off'}|null>}
     */
    async nextEdge(schedule_cid, after = new Date(), kind = null) {
        const segments = await this._loadSegments(schedule_cid);
        if (segments.length === 0) return null;

        const base = this._startOfDay(after);
        for (let d = -1; d <= _LOOKAHEAD_DAYS; d++) {
            const day = this._addDays(base, d);
            let best = null;

            for (const interval of this._dayIntervals(segments, day)) {
                for (const edge of [{ at: interval.from, kind: 'on' },
                                    { at: interval.to,   kind: 'off' }]) {
                    if (kind && edge.kind !== kind) continue;
                    if (edge.at > after && (!best || edge.at < best.at)) best = edge;
                }
            }
            if (best) return best;
        }
        return null;
    }

    /**
     * Whether the schedule is active now and when that state next changes.
     *
     * @param {string} schedule_cid
     * @returns {Promise<{active: boolean, until: Date|null}>}
     */
    async status(schedule_cid) {
        const now      = new Date();
        const segments = await this._loadSegments(schedule_cid);

        const today = this._startOfDay(now);
        const around = [
            ...this._dayIntervals(segments, this._addDays(today, -1)),
            ...this._dayIntervals(segments, today),
        ];
        const current = around.find(i => now >= i.from && now < i.to);
        if (current) return { active: true, until: current.to };

        const next = await this.nextEdge(schedule_cid, now);
        return { active: false, until: next ? next.at : null };
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    async getAll() {
        const rows = await this.App.Database.all(
            `SELECT schedule_cid, name, description, created_at FROM schedule ORDER BY name`
        );
        for (const row of rows) {
            row.segments = await this._loadSegments(row.schedule_cid);
        }
        return rows;
    }

    async getById(schedule_cid) {
        const row = await this.App.Database.get(
            `SELECT schedule_cid, name, description, created_at FROM schedule WHERE schedule_cid = ?`,
            [schedule_cid]
        );
        if (!row) return null;
        row.segments = await this._loadSegments(schedule_cid);
        return row;
    }

    async create(name, description = null, segments = []) {
        if (!name?.trim()) throw new Error('Schedule name cannot be empty');
        segments.forEach(s => this._validateSegment(s));

        const schedule_cid = buildCid(ENTITY.SCHEDULE);
        await this.App.Database.run(
            `INSERT INTO schedule (schedule_cid, name, description, created_at) VALUES (?, ?, ?, ?)`,
            [schedule_cid, name.trim(), description ?? null, new Date().toISOString()]
        );
        await this._writeSegments(schedule_cid, segments);

        log(this.App, 'INFO', 'Schedule', `Schedule created: ${name}`);
        return await this.getById(schedule_cid);
    }

    async update(schedule_cid, name, description = null, segments = []) {
        const existing = await this.getById(schedule_cid);
        if (!existing) throw new Error(`Schedule not found: ${schedule_cid}`);
        if (!name?.trim()) throw new Error('Schedule name cannot be empty');
        segments.forEach(s => this._validateSegment(s));

        await this.App.Database.run(
            `UPDATE schedule SET name = ?, description = ? WHERE schedule_cid = ?`,
            [name.trim(), description ?? null, schedule_cid]
        );

        // Segments are replaced wholesale, like watch_mod.
        await this.App.Database.run(
            `DELETE FROM schedule_segment WHERE schedule_cid = ?`, [schedule_cid]
        );
        await this._writeSegments(schedule_cid, segments);

        log(this.App, 'INFO', 'Schedule', `Schedule updated: ${name}`);
        return await this.getById(schedule_cid);
    }

    async delete(schedule_cid) {
        await this.App.Database.run(
            `DELETE FROM schedule_segment WHERE schedule_cid = ?`, [schedule_cid]
        );
        await this.App.Database.run(
            `DELETE FROM schedule WHERE schedule_cid = ?`, [schedule_cid]
        );
        log(this.App, 'INFO', 'Schedule', `Schedule deleted: ${schedule_cid}`);
    }

    // ========================================================================
    // PRIVATE — occurrence math
    // ========================================================================

    /**
     * Active intervals for occurrences anchored on a single calendar day.
     * An overnight window (end <= start) extends its end into the next day.
     * Unresolvable sun bounds skip that occurrence with a warning (matching the
     * watch time_range behaviour: a misconfigured window blocks, not passes).
     *
     * @returns {{from: Date, to: Date, segment: object}[]}
     */
    _dayIntervals(segments, day) {
        const out = [];
        for (const seg of segments) {
            if (!this._dayQualifies(seg.recurrence, day)) continue;

            const from = seg.start_spec
                ? this.App.Sun.resolveSpecToDate(seg.start_spec, day)
                : this._startOfDay(day);
            let to = seg.end_spec
                ? this.App.Sun.resolveSpecToDate(seg.end_spec, day)
                : this._addDays(day, 1);   // end of day = next midnight

            if (!from || !to) {
                log(this.App, 'WARN', 'Schedule',
                    `Segment window bound unresolvable (home location unset?) — occurrence skipped`);
                continue;
            }
            if (to <= from) to = this._addDays(to, 1);   // overnight wrap

            out.push({ from, to, segment: seg });
        }
        return out;
    }

    /** Does a recurrence rule include this calendar day? */
    _dayQualifies(recurrence, day) {
        switch (recurrence.type) {
            case 'weekly': {
                if (!(recurrence.days & _DAY_BITS[day.getDay()])) return false;
                const rule = recurrence.holidays || 'ignore';
                if (rule === 'ignore') return true;
                const isHoliday = Boolean(this.App.Calendar?.isHoliday(day));
                return rule === 'only' ? isHoliday : !isHoliday;   // else 'skip'
            }
            case 'date':
                if ((day.getMonth() + 1) !== recurrence.month) return false;
                if (day.getDate() !== recurrence.day)          return false;
                return recurrence.year == null || recurrence.year === day.getFullYear();

            case 'holiday': {
                const offset = recurrence.offset_days || 0;
                // Check neighbouring years too — an offset can push the effective
                // date across a year boundary (e.g. New Year's Day - 1 day).
                for (const year of [day.getFullYear() - 1, day.getFullYear(), day.getFullYear() + 1]) {
                    const base = this.App.Calendar?.getHolidayDate(recurrence.name, year);
                    if (!base) continue;
                    if (this._sameDay(this._addDays(base, offset), day)) return true;
                }
                return false;
            }
            default:
                return false;
        }
    }

    // ========================================================================
    // PRIVATE — persistence + helpers
    // ========================================================================

    async _loadSegments(schedule_cid) {
        const rows = await this.App.Database.all(
            `SELECT segment_id, recurrence, start_spec, end_spec, label
             FROM schedule_segment WHERE schedule_cid = ?`,
            [schedule_cid]
        );

        const segments = [];
        for (const row of rows) {
            const recurrence = this._parse(row.recurrence, schedule_cid);
            if (!recurrence) continue;   // malformed — already logged
            segments.push({
                segment_id: row.segment_id,
                recurrence,
                start_spec: row.start_spec != null ? this._parse(row.start_spec, schedule_cid) : null,
                end_spec:   row.end_spec   != null ? this._parse(row.end_spec,   schedule_cid) : null,
                label:      row.label ?? null,
            });
        }
        return segments;
    }

    async _writeSegments(schedule_cid, segments) {
        for (const seg of segments) {
            await this.App.Database.run(
                `INSERT INTO schedule_segment
                   (segment_id, schedule_cid, recurrence, start_spec, end_spec, label)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [
                    buildCid(ENTITY.SEGMENT),
                    schedule_cid,
                    JSON.stringify(seg.recurrence),
                    seg.start_spec != null ? JSON.stringify(seg.start_spec) : null,
                    seg.end_spec   != null ? JSON.stringify(seg.end_spec)   : null,
                    seg.label ?? null,
                ]
            );
        }
    }

    _validateSegment(seg) {
        const r = seg?.recurrence;
        if (!r || !['weekly', 'date', 'holiday'].includes(r.type)) {
            throw new Error('Segment recurrence must be weekly, date, or holiday');
        }
        if (r.type === 'weekly' && !(Number.isInteger(r.days) && r.days > 0)) {
            throw new Error('Weekly segment needs a non-empty day-of-week bitmask');
        }
        if (r.type === 'date' && !(r.month >= 1 && r.month <= 12 && r.day >= 1 && r.day <= 31)) {
            throw new Error('Date segment needs a valid month and day');
        }
        if (r.type === 'holiday' && !r.name?.trim()) {
            throw new Error('Holiday segment needs a holiday name');
        }
    }

    _parse(json, schedule_cid) {
        try {
            return JSON.parse(json);
        } catch {
            log(this.App, 'ERROR', 'Schedule',
                `Invalid JSON in schedule_segment for ${schedule_cid}: ${json}`);
            return null;
        }
    }

    _startOfDay(d) {
        return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    }

    _addDays(d, n) {
        return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n,
                        d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
    }

    _sameDay(a, b) {
        return a.getFullYear() === b.getFullYear()
            && a.getMonth()    === b.getMonth()
            && a.getDate()     === b.getDate();
    }
}
