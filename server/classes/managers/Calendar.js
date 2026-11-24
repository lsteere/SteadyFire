// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CALENDAR
// ============================================================================
// Named-date resolver — the date-anchor counterpart to Sun's time anchors.
// Where Sun answers "what instant is sunrise on day D?" (driven by
// config.location), Calendar answers "is day D a holiday?" and "what date does
// this special date fall on this year?".
//
// EVERY date is a `special_date` row with a cid (migration 3069): the holiday
// sets' rows (seeded, with fixed cids — Thanksgiving is the same cid on every
// install) and the user's own (birthdays, anniversaries). A schedule refers to
// its date BY CID, in a column the cid registry can see — never by name, which
// broke silently on a rename.
//
// To a caller (and to the user in a picker) "Thanksgiving" and "Mom's
// Birthday" are the same kind of thing: a named anchor that resolves to a
// date. The Schedule predicate composes this with Sun the same way it does
// day_of_week — see project Scheduler framework.
//
// ★★ BUT ONLY A SET'S DATE IS A HOLIDAY (user, 2026-11-24). "Skip holidays"
// and "only on holidays" ask about the holiday sets alone (isHoliday): a
// weekday alarm set to skip holidays still rings on Mom's birthday. The
// user's own dates are anchors — a schedule can be ON one — never holidays.
//
// Sets are deliberately NOT derived from config.location. Where you live
// predicts which offices are shut; it does not predict what your household
// observes. A home may keep Diwali and Thanksgiving both, or neither, so the
// sets are opted into directly (config.holiday_sets) and may be combined.
//
// ★★ A SET'S SWITCH DECIDES WHAT IS OFFERED, NEVER WHAT RESOLVES. Off, a set's
// dates leave the pickers and stop counting as holidays for "skip / only
// holidays" — but a schedule anchored to one of them keeps finding it
// (dateOf). Switching a set off must not silence a schedule someone built on
// Thanksgiving; the same rule the Features switches follow.
//
// Mounted on App.Calendar. load() reads both tables into memory; reload()
// refreshes them. Calendar knows nothing about schedules, watches, or notes.
// ============================================================================

import { log, buildCid } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { REMOVED_HOW } from './RemovedNames.js';
import { dateFor, observedDays, ymdOf } from '../../../shared/DateRules.js';

// The day a row falls on in a year — and the Feb 29 → Feb 28 rule — is
// shared/DateRules.js, which the Organizer's dates use too (one rule for both).
//
// ★ OBSERVED DAYS (migration 5013). A fixed-date holiday on a weekend may give
// ANOTHER day off — US Saturday → Friday, UK and Canada the next free weekday.
// The holiday keeps its own day: a schedule anchored to Christmas stays on the
// 25th (dateOf). "Skip / only holidays" counts both days, since the day off is
// what those rules are for (isHoliday). Worked out per set, from the set's own
// rows (observedDays), because 'next' steps past the set's other days.

// Legacy config.region values → the set codes that reproduce them exactly.
// Lets an install predating opt-in sets keep its dates without a rewrite.
const _LEGACY_REGION_SETS = {
    US: ['US_FEDERAL', 'US_CULTURAL'],
};

export class Calendar {
    constructor(App) {
        this.App = App;
        this._sets     = [];          // holiday_set rows, in sort order
        this._dates    = [];          // every special_date row
        this._byCid    = new Map();   // special_date_cid → row
        this._yearCache = new Map();  // year → offered occurrences
        this._observedCache = new Map();  // year → Map(cid → observed Date)
    }

    // ========================================================================
    // LIFECYCLE
    // ========================================================================

    /** Load both tables into memory. Called once by Server.js at startup. */
    async load() {
        await this.reload();
        log(this.App, 'INFO', 'Calendar',
            `${this._dates.length} special date(s) loaded, ${this.getCustom().length} of them the user's`);
    }

    /**
     * Refresh from the DB and drop the computed cache. Called by Config when
     * config.holiday_sets changes, and after the user's dates are saved.
     */
    async reload() {
        this._sets = await this.App.Database.all(
            `SELECT set_code, label FROM holiday_set ORDER BY sort, set_code`
        );
        this._dates = await this.App.Database.all(
            `SELECT special_date_cid, name, set_code, rule, month, day, weekday, nth, year,
                    rule_offset_days, observed
               FROM special_date ORDER BY set_code, sort, month, day`
        );
        this._byCid = new Map(this._dates.map(row => [row.special_date_cid, row]));
        this._yearCache.clear();
        this._observedCache.clear();
    }

    // ========================================================================
    // RESOLVER API
    // ========================================================================

    /** True when at least one holiday set is enabled. */
    isConfigured() {
        return this._enabledCodes().length > 0;
    }

    /**
     * The set catalog plus which codes are enabled — everything the Scheduling
     * card needs to render its picker. Sole publisher of the catalog, so the
     * client never hardcodes a copy.
     *
     * @returns {{sets:{code:string,label:string}[], enabled:string[]}}
     */
    listSets() {
        return {
            sets:    this._sets.map(s => ({ code: s.set_code, label: s.label })),
            enabled: this._enabledCodes(),
        };
    }

    /** The name of a special date, or null when the cid names none. */
    nameOf(special_date_cid) {
        return this._byCid.get(special_date_cid)?.name ?? null;
    }

    /**
     * Every special date, each saying whether it is OFFERED — in an enabled
     * set, or the user's own. Pickers offer those; a schedule already anchored
     * to one that is not still names it, so the editors need them all.
     *
     * @returns {{special_date_cid:string, name:string, set_code:?string, offered:boolean}[]}
     */
    allDates() {
        const enabled = new Set(this._enabledCodes());
        return this._dates.map(row => ({
            special_date_cid: row.special_date_cid,
            name:             row.name,
            set_code:         row.set_code ?? null,
            offered:          row.set_code == null || enabled.has(row.set_code),
        }));
    }

    /**
     * One special date with the fields its rule reads, or null when the cid
     * names none. ANY date — a set switched off included — for the same reason
     * as dateOf: something already pointing at it keeps finding it. The
     * Organizer resolves its day on the phone (shared/DateRules.js), so it needs
     * the rule, not a resolved year.
     *
     * @param {string} special_date_cid
     */
    ruleOf(special_date_cid) {
        const row = this._byCid.get(special_date_cid);
        if (!row) return null;
        const { name, set_code, rule, month, day, weekday, nth, year, rule_offset_days } = row;
        const label = this._sets.find(S_ => S_.set_code === set_code)?.label ?? null;
        // Its observed day this year and next, worked out here because 'next'
        // needs the whole set, which the phone does not have.
        const thisYear = new Date().getFullYear();
        const observed_on = {};
        for (const Y_ of [thisYear, thisYear + 1]) {
            const o = this.observedOf(special_date_cid, Y_);
            if (o) observed_on[Y_] = ymdOf(o);
        }
        return { special_date_cid, name, set_code: set_code ?? null, set_label: label,
                 rule, month, day, weekday, nth, year, rule_offset_days: rule_offset_days ?? 0,
                 ...(Object.keys(observed_on).length ? { observed_on } : {}) };
    }

    /**
     * The weekday off for a holiday that lands on a weekend in `year`, or null
     * when it does not move (see the file header). The year is the HOLIDAY's:
     * New Year's Day 2022's observed day is December 31, 2021.
     *
     * @param {string} special_date_cid
     * @param {number} year
     * @returns {Date|null}
     */
    observedOf(special_date_cid, year) {
        let byCid = this._observedCache.get(year);
        if (!byCid) {
            byCid = new Map();
            const bySet = new Map();
            for (const row of this._dates) {
                if (row.set_code == null || !row.observed) continue;
                if (!bySet.has(row.set_code)) bySet.set(row.set_code, this._dates.filter(R_ => R_.set_code === row.set_code));
            }
            for (const rows of bySet.values()) {
                for (const [cid, day] of observedDays(rows, year)) byCid.set(cid, day);
            }
            this._observedCache.set(year, byCid);
        }
        return byCid.get(special_date_cid) ?? null;
    }

    /** Every OFFERED date (an enabled set's, or the user's own), each as ruleOf gives it. */
    offeredRules() {
        return this.allDates().filter(D_ => D_.offered).map(D_ => this.ruleOf(D_.special_date_cid));
    }

    /**
     * Every OFFERED date that falls in a calendar year — enabled sets plus the
     * user's own dates. Each resolves to a local-midnight Date; the Schedule
     * layer applies any time-spec / day offset on top.
     *
     * Sets may legitimately overlap (New Year's Day lands in plenty of
     * traditions), so identical name+day pairs collapse to the first one seen.
     *
     * @param {number} year
     * @returns {{special_date_cid:string, name:string, date:Date, observed?:Date, source:'set'|'custom', set_code?:string}[]}
     */
    listDates(year) {
        let cached = this._yearCache.get(year);
        if (cached) return cached;

        const enabled = this._enabledCodes();
        const unknown = enabled.filter(code => !this._sets.some(s => s.set_code === code));
        if (unknown.length) {
            log(this.App, 'WARN', 'Calendar', `Unknown holiday set(s) "${unknown.join(', ')}" — skipped`);
        }

        const seen = new Set();
        cached = [];
        // Sets in the order they were switched on, then the user's dates — so
        // a user's date that repeats a set's name and day collapses into the
        // set's, and isHoliday picks a day's name in this order.
        const rows = [
            ...enabled.flatMap(code => this._dates.filter(row => row.set_code === code)),
            ...this._dates.filter(row => row.set_code == null),
        ];
        for (const row of rows) {
            const date = dateFor(row, year);
            if (!date) continue;
            const key = `${row.name}|${date.getMonth()}-${date.getDate()}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const observed = this.observedOf(row.special_date_cid, year);
            cached.push({
                special_date_cid: row.special_date_cid,
                name:             row.name,
                date,
                ...(observed ? { observed } : {}),
                source:           row.set_code == null ? 'custom' : 'set',
                ...(row.set_code ? { set_code: row.set_code } : {}),
            });
        }

        // By date. Stable, so on a shared day the sets keep the order they
        // were switched on in — the order isHoliday picks a name in.
        cached.sort((a, b) => a.date - b.date);
        this._yearCache.set(year, cached);
        return cached;
    }

    /**
     * The name of the holiday falling on a given calendar day, or null. First
     * match wins when several share a day. An ENABLED SET's dates only — this
     * is what "skip / only holidays" asks, and the user's own dates are not
     * holidays (see the file header). A holiday's OBSERVED day counts too (the
     * day off), including next year's New Year's Day observed on December 31.
     *
     * @param {Date} date
     * @returns {string|null}
     */
    isHoliday(date) {
        const year  = date.getFullYear();
        const same  = d => d && d.getFullYear() === year && d.getMonth() === date.getMonth() && d.getDate() === date.getDate();
        const sets = y => this.listDates(y).filter(h => h.source === 'set');
        const hit = sets(year).find(h => same(h.date))
                 ?? sets(year).find(h => same(h.observed))
                 ?? sets(year + 1).find(h => same(h.observed));
        return hit ? hit.name : null;
    }

    /**
     * The day a special date falls on in a year, or null when the cid names
     * none or the date does not occur that year. ANY date — a set switched off
     * included (see the file header).
     *
     * @param {string} special_date_cid
     * @param {number} year
     * @returns {Date|null}
     */
    dateOf(special_date_cid, year) {
        const row = this._byCid.get(special_date_cid);
        return row ? dateFor(row, year) : null;
    }

    // ========================================================================
    // DAY PREDICATES
    // ========================================================================
    // Both scheduler substrates ask the same two questions of a calendar day,
    // so both ask them HERE. "Allow" (managers/ScheduleAllow) gates spans and
    // "Do" (routine/ScheduleDoEngine) gates fire edges — if these lived in each,
    // the two could silently disagree about what a holiday means.

    /**
     * Does a day pass a holiday rule?
     *   ignore — every day passes (the default)
     *   skip   — holidays are excluded
     *   only   — none but holidays pass
     *
     * @param {Date} day
     * @param {'ignore'|'skip'|'only'} [rule]
     * @returns {boolean}
     */
    passesHolidayRule(day, rule) {
        const r = rule || 'ignore';
        if (r === 'ignore') return true;
        const isHoliday = Boolean(this.isHoliday(day));
        return r === 'only' ? isHoliday : !isHoliday;   // else 'skip'
    }

    /**
     * Is `day` the special date shifted by offset_days? Neighbouring years are
     * checked too — an offset can push the effective date across a year
     * boundary ("the day before New Year's Day" resolves into December).
     *
     * @param {Date}   day
     * @param {string} special_date_cid
     * @param {number} [offset_days]
     * @returns {boolean}
     */
    matchesDateAnchor(day, special_date_cid, offset_days = 0) {
        if (!special_date_cid) return false;
        for (const year of [day.getFullYear() - 1, day.getFullYear(), day.getFullYear() + 1]) {
            const base = this.dateOf(special_date_cid, year);
            if (!base) continue;
            const shifted = new Date(base.getFullYear(), base.getMonth(), base.getDate() + (offset_days || 0));
            if (shifted.getFullYear() === day.getFullYear()
                && shifted.getMonth() === day.getMonth()
                && shifted.getDate()  === day.getDate()) return true;
        }
        return false;
    }

    // ========================================================================
    // THE USER'S DATES
    // ========================================================================

    /** The user's own dates (for the Scheduling card and pickers). */
    getCustom() {
        return this._dates
            .filter(row => row.set_code == null)
            .map(({ special_date_cid, name, month, day, year }) => ({ special_date_cid, name, month, day, year }));
    }

    /**
     * Replace the user's dates with this list, in one transaction — the whole
     * of what the Scheduling card's header Save keeps. A row carrying a
     * special_date_cid already on file is updated in place (so every schedule
     * anchored to it follows a rename); one without (or naming one that is
     * gone) is added; every user date the list leaves out is deleted. Every
     * row is checked before anything is written, so a refused Save changes
     * nothing.
     *
     * A one-off year already past is refused on a row that is new or whose
     * date changed: it would never occur, and nothing anchored to it would
     * ever fire. A row on file is not refused for a year it already had — the
     * card sends every row on each Save, and one old mistake must not block
     * every other change.
     *
     * @param {{special_date_cid?:string, name:string, month:number, day:number, year?:number|null}[]} rows
     * @returns the user's dates now on file.
     */
    async setCustom(rows) {
        if (!Array.isArray(rows)) throw new Error('Dates must be a list');
        const thisYear = new Date().getFullYear();
        const clean = rows.map(r => {
            const name  = typeof r?.name === 'string' ? r.name.trim() : '';
            const month = Number(r?.month);
            const day   = Number(r?.day);
            const year  = r?.year != null && r.year !== '' ? Number(r.year) : null;
            if (!name)                         throw new Error('Date name cannot be empty');
            if (!(month >= 1 && month <= 12))  throw new Error('Month must be 1-12');
            if (!(day   >= 1 && day   <= 31))  throw new Error('Day must be 1-31');
            const was = this._byCid.get(r.special_date_cid);
            const own = was && was.set_code == null ? was : null;
            const moved = !own || own.month !== month || own.day !== day || (own.year ?? null) !== year;
            if (year != null && year < thisYear && moved) {
                throw new Error(`"${name}" is set for ${year}, which has passed — leave the year blank to repeat every year`);
            }
            return { special_date_cid: own?.special_date_cid ?? null, name, month, day, year };
        });

        const now = new Date().toISOString();

        // The dates this save drops, named while they are still on file — the
        // same rule as `kept` below, read ahead of the transaction because
        // RemovedNames cannot run inside one.
        const keeping = new Set(clean.map(r => r.special_date_cid).filter(Boolean));
        const dropping = (await this.App.Database.all(
            `SELECT special_date_cid FROM special_date WHERE set_code IS NULL`
        )).map(r => r.special_date_cid).filter(cid => !keeping.has(cid));
        await this.App.RemovedNames.record(dropping, REMOVED_HOW.DELETED);

        await this.App.Database.transaction(async (tx) => {
            const onFile = new Set((await tx.all(
                `SELECT special_date_cid FROM special_date WHERE set_code IS NULL`
            )).map(r => r.special_date_cid));
            const kept = new Set();
            for (const r of clean) {
                if (r.special_date_cid && onFile.has(r.special_date_cid) && !kept.has(r.special_date_cid)) {
                    kept.add(r.special_date_cid);
                    await tx.run(
                        `UPDATE special_date SET name = ?, month = ?, day = ?, year = ? WHERE special_date_cid = ?`,
                        [r.name, r.month, r.day, r.year, r.special_date_cid]
                    );
                } else {
                    await tx.run(
                        `INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, year, created_at)
                         VALUES (?, ?, NULL, 'fixed', ?, ?, ?, ?)`,
                        [buildCid(ENTITY.SPECIAL_DATE), r.name, r.month, r.day, r.year, now]
                    );
                }
            }
            for (const special_date_cid of onFile) {
                if (!kept.has(special_date_cid)) {
                    await tx.run(`DELETE FROM special_date WHERE special_date_cid = ?`, [special_date_cid]);
                }
            }
        });

        await this.reload();
        log(this.App, 'INFO', 'Calendar', `Custom dates saved: ${this.getCustom().length}`);
        return this.getCustom();
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    /**
     * The enabled set codes. Reads config.holiday_sets; falls back to the
     * pre-opt-in config.region scalar so an older install keeps its dates.
     * Sole reader of both keys — everything else asks this.
     *
     * @returns {string[]}
     */
    _enabledCodes() {
        const sets = this.App?.config?.holiday_sets;
        if (Array.isArray(sets)) return sets;

        const legacy = this.App?.config?.region;
        return legacy ? (_LEGACY_REGION_SETS[legacy] ?? []) : [];
    }
}
