// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SCHEDULE — ALLOW
// ============================================================================
// An Allow schedule is a first-class, reusable PREDICATE OVER TIME: "is instant T
// inside this schedule?" Every consumer (a watch, a routine) just holds a
// schedule_allow_cid and asks:
//
//   isActive(cid, at)       -> bool        one schedule
//   anyActive(cids, at)     -> bool        the OR every gate uses
//   nextOpening(cids, after)-> Date|null   when that OR gate next opens
//
// ★ NOTHING FIRES ON ITS EDGES. An Allow only gates (a Do fires on its own
// moments). nextOpening is asked by a watch holding a state When it OWES —
// one that came due while the gate was shut (Watch.OWED) — so it can ask again
// the moment the gate opens. It is the opening of the UNION of segments; the
// retired nextEdge() (migration 5015) asked each segment for its own edges and
// got overlapping and abutting windows wrong.
//
// A schedule = OR of its segments. Each segment = (which days qualify) x
// (which window within the day). Per-day frames and multiple frames per day
// are simply multiple segments.
//
// A segment can be HELD (`enabled` = 0, migration 2086): still stored, still
// shown in the editor, but skipped by every predicate above. Hold them all and
// the schedule matches nothing, so every gate pointing at it closes.
//
//   recurrence — which days qualify, stored as columns (migration 3069):
//     weekly  : day-of-week bitmask + holiday rule (ignore|skip|only)
//     date    : a calendar month/day (annual unless year given)
//     holiday : a special date, by cid, +/- a day offset
//   start_spec / end_spec — the window, resolved by Sun (fixed / sunrise /
//     sunset). NULL start = 00:00, NULL end = 24:00. end <= start = overnight.
//
// Schedule composes App.Sun (time anchors) and App.Calendar (date anchors)
// but owns NO timers and emits NO firing events. This keeps the predicate pure
// and Watch the sole evaluator.
//
// Mounted on App.ScheduleAllow. (The Do-source arming engine lives
// on App.ScheduleDoEngine — see routine/ScheduleDoEngine.js.)
// ============================================================================

import { log, buildCid, enabledFlag, isEnabled } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { AutoName }   from './AutoName.js';
import { DAYS }           from '../../../shared/Shared.js';
import { startOfDay, addDays, LOOKAHEAD_DAYS } from '../../../shared/Day.js';
import { dateFor } from '../../../shared/DateRules.js';
import { REMOVED_HOW } from './RemovedNames.js';

// getDay() (0=Sun..6=Sat) -> the matching DAYS bit.
const _DAY_BITS = [
    DAYS.SUNDAY, DAYS.MONDAY, DAYS.TUESDAY, DAYS.WEDNESDAY,
    DAYS.THURSDAY, DAYS.FRIDAY, DAYS.SATURDAY,
];


export class ScheduleAllow {
    constructor(App) {
        this.App = App;
        // segment_ids whose window could not be resolved, warned about once.
        this._unresolved = new Set();
    }

    // ========================================================================
    // PREDICATE API
    // ========================================================================

    /**
     * Is the schedule active at `at`? OR across segments. Considers occurrences
     * anchored on `at`'s day and the day before (to catch overnight windows
     * that have wrapped past midnight).
     *
     * @param {string} schedule_allow_cid
     * @param {Date}   [at=now]
     * @returns {Promise<boolean>}
     */
    async isActive(schedule_allow_cid, at = new Date()) {
        const segments = await this._loadSegments(schedule_allow_cid);
        if (segments.length === 0) return false;

        const today = startOfDay(at);
        const intervals = [
            ...this._dayIntervals(segments, addDays(today, -1)),
            ...this._dayIntervals(segments, today),
        ];
        return intervals.some(i => at >= i.from && at < i.to);
    }

    /**
     * Is ANY of these Allow schedules active right now? OR across the list — the
     * rule every gate uses, because a gate naming three schedules means "during
     * any of them", never "during all three".
     *
     * ★ IT LIVES HERE BECAUSE IT HAS TWO CALLERS AND ONE MEANING. Watch has
     * gated on Allow schedules since the scheduler's Allow branch shipped, and a
     * routine now gates on them too (migration 2079). Written out at each site
     * that would be the same three lines twice, and the empty-list case — which
     * is the one that decides whether an unconfigured gate blocks everything or
     * nothing — would be answered separately in both.
     *
     * ⚠ AN EMPTY LIST IS FALSE, AND EVERY CALLER MUST TEST FOR IT FIRST. "No
     * Allow schedule is active" is the correct answer to "is any of none
     * active", but it is NOT the answer to "may this run": a record with no
     * Allow attached is ungated and must run freely. Callers check that they
     * have any cids at all before asking.
     *
     * A cid naming a schedule that no longer exists answers false: isActive
     * loads its segments and finds none. That is deliberate — see the migration.
     *
     * @param {string[]} schedule_allow_cids
     * @param {Date}     [at=now]
     * @returns {Promise<boolean>}
     */
    async anyActive(schedule_allow_cids, at = new Date()) {
        if (!Array.isArray(schedule_allow_cids) || schedule_allow_cids.length === 0) return false;
        for (const cid of schedule_allow_cids) {
            if (await this.isActive(cid, at)) return true;
        }
        return false;
    }

    /**
     * When the gate these Allow schedules make next OPENS after `after` — the
     * earliest moment one of them goes from matching nothing to matching — or
     * null when none opens within the lookahead (or none is named).
     *
     * ★ AN OPENING OF THE UNION, NOT OF A SEGMENT. Segments that abut — Monday
     * 00:00–24:00 then Tuesday's, or 22:00–24:00 then 00:00–06:00 — are one
     * open span, and the instant one hands over to the next is no opening. A
     * segment's start counts only when nothing covers the moment just before it.
     *
     * @param {string[]} schedule_allow_cids
     * @param {Date}     [after=now]
     * @returns {Promise<Date|null>}
     */
    async nextOpening(schedule_allow_cids, after = new Date()) {
        let earliest = null;
        for (const cid of schedule_allow_cids ?? []) {
            const at = await this._nextOpeningOf(cid, after);
            if (at && (!earliest || at < earliest)) earliest = at;
        }
        return earliest;
    }

    async _nextOpeningOf(schedule_allow_cid, after) {
        const segments = await this._loadSegments(schedule_allow_cid);
        if (segments.length === 0) return null;

        const base  = startOfDay(after);
        const Days_ = new Map();
        const day   = d => {
            if (!Days_.has(d)) Days_.set(d, this._dayIntervals(segments, addDays(base, d)));
            return Days_.get(d);
        };
        for (let d = -1; d <= LOOKAHEAD_DAYS; d++) {
            // An occurrence anchored on the day before can run into this one, and
            // one anchored on the next can start before its midnight (a sun
            // anchor with a large negative offset), so all three are asked.
            const near   = [...day(d - 1), ...day(d), ...day(d + 1)];
            const starts = day(d).map(i => i.from).filter(t => t > after).sort((a, b) => a - b);
            for (const t of starts) {
                if (!near.some(i => i.from < t && i.to >= t)) return t;
            }
            Days_.delete(d - 1);
        }
        return null;
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    async getAll() {
        const rows = await this.App.Database.all(
            `SELECT schedule_allow_cid, name, description, created_at FROM schedule_allow ORDER BY name`
        );
        for (const row of rows) {
            row.segments = await this._loadAllSegments(row.schedule_allow_cid);
        }
        return rows;
    }

    async getById(schedule_allow_cid) {
        const row = await this.App.Database.get(
            `SELECT schedule_allow_cid, name, description, created_at FROM schedule_allow WHERE schedule_allow_cid = ?`,
            [schedule_allow_cid]
        );
        if (!row) return null;
        row.segments = await this._loadAllSegments(schedule_allow_cid);
        return row;
    }

    async create(name, description = null, segments = []) {
        if (!name?.trim()) throw new Error('Schedule name cannot be empty');
        segments.forEach(s => this._validateSegment(s));

        const schedule_allow_cid = buildCid(ENTITY.SCHEDULE_ALLOW);
        // One transaction: a schedule IS its segments, and one left without
        // them by a failed write matches nothing — every gate on it closed.
        await this.App.Database.transaction(async (tx) => {
            await tx.run(
                `INSERT INTO schedule_allow (schedule_allow_cid, name, description, created_at) VALUES (?, ?, ?, ?)`,
                [schedule_allow_cid, name.trim(),
                 AutoName.pending(description, 'description'), new Date().toISOString()]
            );
            await this._writeSegments(tx, schedule_allow_cid, segments);
        });
        // ⚠ AFTER THE SEGMENTS, ALWAYS. The description IS the segments in
        // words, so describing before they are written describes an empty
        // schedule — and an empty description is exactly what a schedule with no
        // segments correctly gets, which makes the mistake invisible.
        await this.App.AutoName?.refresh?.(ENTITY.SCHEDULE_ALLOW, schedule_allow_cid);

        log(this.App, 'INFO', 'Schedule', `Schedule created: ${name}`);
        return await this.getById(schedule_allow_cid);
    }

    async update(schedule_allow_cid, name, description = null, segments = []) {
        const existing = await this.getById(schedule_allow_cid);
        if (!existing) throw new Error(`Schedule not found: ${schedule_allow_cid}`);
        if (!name?.trim()) throw new Error('Schedule name cannot be empty');
        segments.forEach(s => this._validateSegment(s));

        // Segments are replaced wholesale, like watch_mod — in one transaction
        // with the row, so a save that fails part-way changes nothing rather
        // than leaving the schedule with no segments (every gate on it closed).
        // ⚠ On SQLite that is all it buys: reads share the one connection and
        // skip the write queue (SQLite.js), so a gate asked in the same tick can
        // still see the segments mid-replace. PostgreSQL reads see the commit.
        await this.App.Database.transaction(async (tx) => {
            await tx.run(
                `UPDATE schedule_allow SET name = ?, description = ? WHERE schedule_allow_cid = ?`,
                [name.trim(), AutoName.pending(description, 'description'), schedule_allow_cid]
            );
            await tx.run(
                `DELETE FROM schedule_allow_segment WHERE schedule_allow_cid = ?`, [schedule_allow_cid]
            );
            await this._writeSegments(tx, schedule_allow_cid, segments);
        });
        // See create(): the description is the segments, so it is written last.
        await this.App.AutoName?.refresh?.(ENTITY.SCHEDULE_ALLOW, schedule_allow_cid);

        log(this.App, 'INFO', 'Schedule', `Schedule updated: ${name}`);
        return await this.getById(schedule_allow_cid);
    }

    async delete(schedule_allow_cid) {
        // Named first: RemovedNames cannot run inside a transaction.
        await this.App.RemovedNames.record([schedule_allow_cid], REMOVED_HOW.DELETED);
        await this.App.Database.transaction(async (tx) => {
            await tx.run(
                `DELETE FROM schedule_allow_segment WHERE schedule_allow_cid = ?`, [schedule_allow_cid]
            );
            await tx.run(
                `DELETE FROM schedule_allow WHERE schedule_allow_cid = ?`, [schedule_allow_cid]
            );
        });
        log(this.App, 'INFO', 'Schedule', `Schedule deleted: ${schedule_allow_cid}`);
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
                : startOfDay(day);
            let to = seg.end_spec
                ? this.App.Sun.resolveSpecToDate(seg.end_spec, day)
                : addDays(day, 1);   // end of day = next midnight

            if (!from || !to) {
                // ONCE per segment until it resolves again. A gate is asked on
                // every event of every watch it guards, so a warning per ask was
                // two lines per motion event for as long as the home location
                // stayed unset. Sun warns once about the location itself, and the
                // gated record reports it as broken (needs_home_location).
                if (!this._unresolved.has(seg.segment_id)) {
                    this._unresolved.add(seg.segment_id);
                    log(this.App, 'WARN', 'Schedule',
                        'An Allow time frame cannot be placed on the clock (home location unset?) — ' +
                        'it matches nothing until it can', { segment_id: seg.segment_id });
                }
                continue;
            }
            this._unresolved.delete(seg.segment_id);
            if (to <= from) to = addDays(to, 1);   // overnight wrap

            out.push({ from, to, segment: seg });
        }
        return out;
    }

    /** Does a recurrence rule include this calendar day? */
    _dayQualifies(recurrence, day) {
        switch (recurrence.type) {
            case 'weekly': {
                if (!(recurrence.days & _DAY_BITS[day.getDay()])) return false;
                return this.App.Calendar?.passesHolidayRule(day, recurrence.holidays) ?? true;
            }
            case 'date': {
                // The day a month/day falls on is DateRules' to say, as it is
                // for a special date and an Organizer date: Feb 29 is Feb 28 in
                // a common year. Compared here on its own, it never came round.
                const on = dateFor({ rule: 'fixed', month: recurrence.month, day: recurrence.day,
                                     year: recurrence.year ?? null }, day.getFullYear());
                return !!on && on.getMonth() === day.getMonth() && on.getDate() === day.getDate();
            }

            case 'holiday':
                return this.App.Calendar?.matchesDateAnchor(
                    day, recurrence.special_date_cid, recurrence.offset_days) ?? false;
            default:
                return false;
        }
    }

    // ========================================================================
    // PRIVATE — persistence + helpers
    // ========================================================================

    /**
     * The segments IN FORCE — what every predicate on this class asks for. Held
     * rows are absent, not merely marked, so no caller can forget to check the
     * flag. It is the plainly-named one for that reason: a future predicate
     * reaching for "the segments" gets the safe list by default.
     *
     * ★ Note what falls out when the LAST in-force segment goes: the schedule
     * has nothing to match and isActive answers false, so the gate CLOSES for
     * every watch and routine pointing at it. That is the deliberate reading of
     * "hold a time frame" — narrow the schedule — and it is the same end state
     * that deleting the row would produce. The difference is that this one is
     * visible, reversible, and counted by the System Monitor.
     *
     * ⚠ It is the OPPOSITE direction from holding the ATTACHMENT on a watch or
     * routine, which suspends the constraint and lets that record fire freely.
     * Two levels, two meanings; migration 2086 has the long version.
     */
    async _loadSegments(schedule_allow_cid) {
        return (await this._loadAllSegments(schedule_allow_cid)).filter(s => isEnabled(s.enabled));
    }

    /**
     * Every segment, held ones included — what the EDITOR and the duplicate
     * path need. Hand either of them the filtered list and a held row reads as
     * deleted, so the very next save writes it out of existence.
     */
    async _loadAllSegments(schedule_allow_cid) {
        const rows = await this.App.Database.all(
            `SELECT segment_id, recurrence_type, days_mask, holiday_rule, month, day, year,
                    special_date_cid, offset_days, start_spec, end_spec, label, enabled
             FROM schedule_allow_segment WHERE schedule_allow_cid = ?`,
            [schedule_allow_cid]
        );

        const segments = [];
        for (const row of rows) {
            const recurrence = this._recurrenceOf(row);
            if (!recurrence) {
                log(this.App, 'ERROR', 'Schedule',
                    `Unknown recurrence "${row.recurrence_type}" in segment ${row.segment_id} of ${schedule_allow_cid}`);
                continue;
            }
            segments.push({
                segment_id: row.segment_id,
                recurrence,
                start_spec: row.start_spec != null ? this._parse(row.start_spec, schedule_allow_cid) : null,
                end_spec:   row.end_spec   != null ? this._parse(row.end_spec,   schedule_allow_cid) : null,
                label:      row.label ?? null,
                enabled:    enabledFlag(row.enabled),
            });
        }
        return segments;
    }

    /**
     * A segment's recurrence from its columns (migration 3069 — it was JSON,
     * and a holiday's date was a NAME inside it). A holiday carries the date's
     * name as it is called NOW, for the editor and the description; the name
     * is never stored.
     */
    _recurrenceOf(row) {
        switch (row.recurrence_type) {
            case 'weekly':
                return { type: 'weekly', days: row.days_mask, holidays: row.holiday_rule ?? 'ignore' };
            case 'date':
                return { type: 'date', month: row.month, day: row.day, year: row.year ?? null };
            case 'holiday':
                return {
                    type:             'holiday',
                    special_date_cid: row.special_date_cid,
                    offset_days:      row.offset_days ?? 0,
                    name:             this.App.Calendar?.nameOf(row.special_date_cid) ?? null,
                };
            default:
                return null;
        }
    }

    /** The reverse: a recurrence's columns, in _writeSegments' order. */
    _recurrenceColumns(r) {
        return [
            r.type,
            r.type === 'weekly'  ? r.days : null,
            r.type === 'weekly'  ? (r.holidays || 'ignore') : null,
            r.type === 'date'    ? r.month : null,
            r.type === 'date'    ? r.day : null,
            r.type === 'date'    ? (r.year ?? null) : null,
            r.type === 'holiday' ? r.special_date_cid : null,
            r.type === 'holiday' ? (Number(r.offset_days) || 0) : null,
        ];
    }

    /** @param {object} db - the save's transaction */
    async _writeSegments(db, schedule_allow_cid, segments) {
        for (const seg of segments) {
            await db.run(
                `INSERT INTO schedule_allow_segment
                   (segment_id, schedule_allow_cid, recurrence_type, days_mask, holiday_rule,
                    month, day, year, special_date_cid, offset_days,
                    start_spec, end_spec, label, enabled)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    buildCid(ENTITY.SEGMENT),
                    schedule_allow_cid,
                    ...this._recurrenceColumns(seg.recurrence),
                    seg.start_spec != null ? JSON.stringify(seg.start_spec) : null,
                    seg.end_spec   != null ? JSON.stringify(seg.end_spec)   : null,
                    seg.label ?? null,
                    // Wholesale replacement on save means a held row survives
                    // ONLY if the client sends its flag back — which is why
                    // getById projects through _loadAllSegments.
                    enabledFlag(seg.enabled),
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
        // A date by NAME is refused, not stored without one: a client from
        // before migration 3069 sends it that way.
        if (r.type === 'holiday' && !r.special_date_cid) {
            throw new Error('A special date must be chosen again — reload the app and pick it from the list');
        }
    }

    _parse(json, schedule_allow_cid) {
        try {
            return JSON.parse(json);
        } catch {
            log(this.App, 'ERROR', 'Schedule',
                `Invalid JSON in schedule_allow_segment for ${schedule_allow_cid}: ${json}`);
            return null;
        }
    }
}
