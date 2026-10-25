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

// Local-midnight Date for a calendar day (month is 1-12).
const _date = (year, month, day) => new Date(year, month - 1, day);

// ----------------------------------------------------------------------------
// Floating-date helpers (pure)
// ----------------------------------------------------------------------------

// The nth occurrence (n = 1..) of a weekday (0=Sun..6=Sat) in a month.
function _nthWeekday(year, month, weekday, n) {
    const first = _date(year, month, 1);
    const shift = (weekday - first.getDay() + 7) % 7;
    return _date(year, month, 1 + shift + (n - 1) * 7);
}

// The last occurrence of a weekday (0=Sun..6=Sat) in a month.
function _lastWeekday(year, month, weekday) {
    const last  = new Date(year, month, 0);   // last day of `month`
    const shift = (last.getDay() - weekday + 7) % 7;
    return _date(year, month, last.getDate() - shift);
}

// Easter Sunday — Anonymous Gregorian "computus" algorithm.
function _easter(year) {
    const a = year % 19;
    const b = Math.floor(year / 100), c = year % 100;
    const d = Math.floor(b / 4),       e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4),       k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);   // 3=Mar, 4=Apr
    const day   = ((h + l - 7 * m + 114) % 31) + 1;
    return _date(year, month, day);
}

/**
 * The day a special_date row falls on in `year`, or null when it does not
 * occur that year (a one-off for another year, or a rule this build does not
 * know). The one place a row's `rule` is read.
 */
function _dateFor(row, year) {
    switch (row.rule) {
        case 'fixed':
            if (row.year != null && row.year !== year) return null;
            return _date(year, row.month, row.day);
        case 'nth_weekday':  return _nthWeekday(year, row.month, row.weekday, row.nth);
        case 'last_weekday': return _lastWeekday(year, row.month, row.weekday);
        case 'easter':       return _easter(year);
        default:             return null;
    }
}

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
            `SELECT special_date_cid, name, set_code, rule, month, day, weekday, nth, year
               FROM special_date ORDER BY set_code, sort, month, day`
        );
        this._byCid = new Map(this._dates.map(row => [row.special_date_cid, row]));
        this._yearCache.clear();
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
     * Every OFFERED date that falls in a calendar year — enabled sets plus the
     * user's own dates. Each resolves to a local-midnight Date; the Schedule
     * layer applies any time-spec / day offset on top.
     *
     * Sets may legitimately overlap (New Year's Day lands in plenty of
     * traditions), so identical name+day pairs collapse to the first one seen.
     *
     * @param {number} year
     * @returns {{special_date_cid:string, name:string, date:Date, source:'set'|'custom', set_code?:string}[]}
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
        // Sets in the order they were switched on, then the user's dates — the
        // order a day's name is chosen in (isHoliday: first match wins).
        const rows = [
            ...enabled.flatMap(code => this._dates.filter(row => row.set_code === code)),
            ...this._dates.filter(row => row.set_code == null),
        ];
        for (const row of rows) {
            const date = _dateFor(row, year);
            if (!date) continue;
            const key = `${row.name}|${date.getMonth()}-${date.getDate()}`;
            if (seen.has(key)) continue;
            seen.add(key);
            cached.push({
                special_date_cid: row.special_date_cid,
                name:             row.name,
                date,
                source:           row.set_code == null ? 'custom' : 'set',
                ...(row.set_code ? { set_code: row.set_code } : {}),
            });
        }

        // By date. Stable, so on a shared day a set's date stays ahead of a
        // user's — the order isHoliday picks a name in.
        cached.sort((a, b) => a.date - b.date);
        this._yearCache.set(year, cached);
        return cached;
    }

    /**
     * The name of the holiday falling on a given calendar day, or null. First
     * match wins when several share a day (holiday sets before custom). Offered
     * dates only — this is what "skip / only holidays" asks.
     *
     * @param {Date} date
     * @returns {string|null}
     */
    isHoliday(date) {
        const month = date.getMonth();
        const day   = date.getDate();
        const hit = this.listDates(date.getFullYear())
            .find(h => h.date.getMonth() === month && h.date.getDate() === day);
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
        return row ? _dateFor(row, year) : null;
    }

    // ========================================================================
    // DAY PREDICATES
    // ========================================================================
    // Both scheduler substrates ask the same two questions of a calendar day,
    // so both ask them HERE. "Allow" (managers/Schedule) gates spans and "Do"
    // (routine/Schedule) gates fire edges — if these predicates lived in each,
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
