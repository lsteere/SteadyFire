// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CALENDAR
// ============================================================================
// Named-date resolver — the date-anchor counterpart to Sun's time anchors.
// Where Sun answers "what instant is sunrise on day D?" (driven by
// config.location), Calendar answers "is day D a holiday, and which one?"
// and "what date does <named holiday> fall on this year?" (driven by
// config.holiday_sets, plus the user's own holiday_custom rows).
//
// Two date sources, merged into one set:
//   - Holiday sets — opt-in, any combination, COMPUTED here: pure math, no
//     packages, no table. Fixed dates are trivial; floating ones use small
//     weekday/Easter helpers.
//   - Custom dates — user rows in holiday_custom (birthdays, anniversaries),
//     loaded into memory at startup and refreshed by reload().
//
// To a caller (and to the user in a picker) "Thanksgiving" and "Mom's
// Birthday" are the same kind of thing: a named anchor that resolves to a
// date. The Schedule predicate composes this with Sun the same way it does
// day_of_week — see project Scheduler framework.
//
// Sets are deliberately NOT derived from config.location. Where you live
// predicts which offices are shut; it does not predict what your household
// observes. A home may keep Diwali and Thanksgiving both, or neither, so the
// sets are opted into directly and may be combined freely.
//
// No sets enabled → the computed set is empty (graceful, like Sun with no
// location); custom dates still resolve.
//
// Mounted on App.Calendar. load() pulls custom rows; methods are otherwise
// on-demand. Calendar knows nothing about schedules, watches, or notes.
// ============================================================================

import { log, buildCid } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';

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

// ----------------------------------------------------------------------------
// HOLIDAY SET REGISTRY — the single source of truth for what a user can opt
// into. The client does NOT keep its own copy: it reads this catalog over
// CALENDAR_GET_ALL, so adding a set here is the whole job of adding a set.
//
// Each entry is { label, build(year) -> [{ name, date }] }. A builder is pure
// and must be cheap; results are cached per year by the union below.
//
// Civic and cultural sets are kept apart on purpose. "The bank is shut" and
// "we celebrate this" are different questions, and bundling them forces
// somebody who wants Thanksgiving to also take Halloween.
// ----------------------------------------------------------------------------
const HOLIDAY_SETS = {
    US_FEDERAL: {
        label: 'US Federal',
        build: (y) => [
            { name: "New Year's Day",             date: _date(y, 1, 1)          },
            { name: 'Martin Luther King Jr. Day', date: _nthWeekday(y, 1, 1, 3) },
            { name: "Presidents' Day",            date: _nthWeekday(y, 2, 1, 3) },
            { name: 'Memorial Day',               date: _lastWeekday(y, 5, 1)   },
            { name: 'Juneteenth',                 date: _date(y, 6, 19)         },
            { name: 'Independence Day',           date: _date(y, 7, 4)          },
            { name: 'Labor Day',                  date: _nthWeekday(y, 9, 1, 1) },
            { name: 'Columbus Day',               date: _nthWeekday(y, 10, 1, 2) },
            { name: 'Veterans Day',               date: _date(y, 11, 11)        },
            { name: 'Thanksgiving',               date: _nthWeekday(y, 11, 4, 4) },
            { name: 'Christmas',                  date: _date(y, 12, 25)        },
        ],
    },
    US_CULTURAL: {
        label: 'US Cultural',
        build: (y) => [
            { name: "Valentine's Day",   date: _date(y, 2, 14)         },
            { name: "St. Patrick's Day", date: _date(y, 3, 17)         },
            { name: 'Easter',            date: _easter(y)              },
            { name: "Mother's Day",      date: _nthWeekday(y, 5, 0, 2) },
            { name: "Father's Day",      date: _nthWeekday(y, 6, 0, 3) },
            { name: 'Halloween',         date: _date(y, 10, 31)        },
            { name: 'Christmas Eve',     date: _date(y, 12, 24)        },
            { name: "New Year's Eve",    date: _date(y, 12, 31)        },
        ],
    },
};

// Legacy config.region values → the set codes that reproduce them exactly.
// Lets an install predating opt-in sets keep its dates without a rewrite.
const _LEGACY_REGION_SETS = {
    US: ['US_FEDERAL', 'US_CULTURAL'],
};

export class Calendar {
    constructor(App) {
        this.App = App;
        this._custom    = [];        // holiday_custom rows, in memory
        this._setsCache = new Map(); // year -> merged holiday-set array
    }

    // ========================================================================
    // LIFECYCLE
    // ========================================================================

    /** Load user custom dates into memory. Called once by Server.js at startup. */
    async load() {
        await this.reload();
        log(this.App, 'INFO', 'Calendar', `${this._custom.length} custom date(s) loaded`);
    }

    /**
     * Refresh custom dates from the DB and drop the computed cache. Called by
     * Config when config.holiday_sets changes, and after any custom-date edit.
     */
    async reload() {
        this._custom = await this.App.Database.all(
            `SELECT holiday_id, name, month, day, year FROM holiday_custom ORDER BY month, day`
        );
        this._setsCache.clear();
    }

    // ========================================================================
    // RESOLVER API
    // ========================================================================

    /** True when at least one holiday set is enabled. */
    isConfigured() {
        return this._enabledCodes().length > 0;
    }

    /**
     * The full set catalog plus which codes are enabled — everything the
     * Scheduling card (System Settings) needs to render its picker. Sole publisher of the
     * catalog, so the client never hardcodes a copy.
     *
     * @returns {{sets:{code:string,label:string}[], enabled:string[]}}
     */
    listSets() {
        return {
            sets: Object.entries(HOLIDAY_SETS).map(([code, s]) => ({ code, label: s.label })),
            enabled: this._enabledCodes(),
        };
    }

    /**
     * Every named date for a calendar year — enabled holiday sets plus custom
     * dates that apply to that year. Each entry resolves to a local-midnight
     * Date; the Schedule layer applies any time-spec / day offset on top.
     *
     * @param {number} year
     * @returns {{name:string, date:Date, source:'set'|'custom', set_code?:string, holiday_id?:string}[]}
     */
    listDates(year) {
        const dates = this._computed(year).map(h => ({ ...h, source: 'set' }));

        for (const row of this._custom) {
            if (row.year != null && row.year !== year) continue;   // one-off, other year
            dates.push({
                name:       row.name,
                date:       _date(year, row.month, row.day),
                source:     'custom',
                holiday_id: row.holiday_id,
            });
        }
        return dates;
    }

    /**
     * The holiday name falling on a given calendar day, or null. First match
     * wins when several share a day (holiday sets before custom).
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
     * Resolve a named holiday to its local-midnight Date in a given year, or
     * null when the name is unknown that year. Used by holiday-anchored
     * schedule segments ("the day before Thanksgiving").
     *
     * @param {string} name
     * @param {number} year
     * @returns {Date|null}
     */
    getHolidayDate(name, year) {
        const target = String(name).toLowerCase();
        const hit = this.listDates(year).find(h => h.name.toLowerCase() === target);
        return hit ? hit.date : null;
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
     * Is `day` the named date shifted by offset_days? Neighbouring years are
     * checked too — an offset can push the effective date across a year
     * boundary ("the day before New Year's Day" resolves into December).
     *
     * @param {Date} day
     * @param {string} name         holiday or custom-date name
     * @param {number} [offset_days]
     * @returns {boolean}
     */
    matchesHolidayAnchor(day, name, offset_days = 0) {
        if (!name) return false;
        for (const year of [day.getFullYear() - 1, day.getFullYear(), day.getFullYear() + 1]) {
            const base = this.getHolidayDate(name, year);
            if (!base) continue;
            const shifted = new Date(base.getFullYear(), base.getMonth(), base.getDate() + (offset_days || 0));
            if (shifted.getFullYear() === day.getFullYear()
                && shifted.getMonth() === day.getMonth()
                && shifted.getDate()  === day.getDate()) return true;
        }
        return false;
    }

    // ========================================================================
    // CUSTOM DATE CRUD
    // ========================================================================

    /** All custom dates (for the Scheduling card and pickers). */
    getCustom() {
        return this._custom;
    }

    /**
     * Replace the user's dates with this list, in one transaction — the whole
     * of what the Scheduling card's header Save keeps. A row carrying a
     * holiday_id already on file is updated in place; one without (or naming
     * one that is gone) is added; every row on file the list leaves out is
     * deleted. Every row is checked before anything is written, so a refused
     * Save changes nothing.
     *
     * Ids carry nothing outside this table — a schedule names its date by NAME
     * (ScheduleDoEngine's special_date.name) — so replacing is safe.
     *
     * @param {{holiday_id?:string, name:string, month:number, day:number, year?:number|null}[]} rows
     * @returns the rows now on file.
     */
    async setCustom(rows) {
        if (!Array.isArray(rows)) throw new Error('Dates must be a list');
        const clean = rows.map(r => {
            const name  = typeof r?.name === 'string' ? r.name.trim() : '';
            const month = Number(r?.month);
            const day   = Number(r?.day);
            if (!name)                         throw new Error('Date name cannot be empty');
            if (!(month >= 1 && month <= 12))  throw new Error('Month must be 1-12');
            if (!(day   >= 1 && day   <= 31))  throw new Error('Day must be 1-31');
            return { holiday_id: r.holiday_id ?? null, name, month, day,
                     year: r.year != null && r.year !== '' ? Number(r.year) : null };
        });

        await this.App.Database.transaction(async (tx) => {
            const onFile = new Set((await tx.all(`SELECT holiday_id FROM holiday_custom`)).map(r => r.holiday_id));
            const kept   = new Set();
            for (const r of clean) {
                if (r.holiday_id && onFile.has(r.holiday_id) && !kept.has(r.holiday_id)) {
                    kept.add(r.holiday_id);
                    await tx.run(
                        `UPDATE holiday_custom SET name = ?, month = ?, day = ?, year = ? WHERE holiday_id = ?`,
                        [r.name, r.month, r.day, r.year, r.holiday_id]
                    );
                } else {
                    await tx.run(
                        `INSERT INTO holiday_custom (holiday_id, name, month, day, year) VALUES (?, ?, ?, ?, ?)`,
                        [buildCid(ENTITY.HOLIDAY), r.name, r.month, r.day, r.year]
                    );
                }
            }
            for (const holiday_id of onFile) {
                if (!kept.has(holiday_id)) {
                    await tx.run(`DELETE FROM holiday_custom WHERE holiday_id = ?`, [holiday_id]);
                }
            }
        });

        await this.reload();
        log(this.App, 'INFO', 'Calendar', `Custom dates saved: ${this._custom.length}`);
        return this._custom;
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

    /**
     * Computed holidays for a year — the union of every enabled set, cached.
     * [] when no set is enabled.
     *
     * Sets may legitimately overlap (New Year's Day lands in plenty of
     * traditions), so identical name+day pairs collapse to the first one seen
     * and the picker shows one "New Year's Day", not four.
     */
    _computed(year) {
        let cached = this._setsCache.get(year);
        if (cached) return cached;

        const seen = new Set();
        cached = [];

        for (const code of this._enabledCodes()) {
            const set = HOLIDAY_SETS[code];
            if (!set) {
                log(this.App, 'WARN', 'Calendar',
                    `Unknown holiday set "${code}" — skipped. Known: ${Object.keys(HOLIDAY_SETS).join(', ')}`);
                continue;
            }

            for (const holiday of set.build(year)) {
                const key = `${holiday.name}|${holiday.date.getMonth()}-${holiday.date.getDate()}`;
                if (seen.has(key)) continue;
                seen.add(key);
                cached.push({ ...holiday, set_code: code });
            }
        }

        cached.sort((a, b) => a.date - b.date);
        this._setsCache.set(year, cached);
        return cached;
    }
}
