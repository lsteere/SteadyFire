// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CALENDAR
// ============================================================================
// Named-date resolver — the date-anchor counterpart to Sun's time anchors.
// Where Sun answers "what instant is sunrise on day D?" (driven by
// config.location), Calendar answers "is day D a holiday, and which one?"
// and "what date does <named holiday> fall on this year?" (driven by
// config.region, plus the user's own holiday_custom rows).
//
// Two date sources, merged into one set:
//   - Regional holidays — COMPUTED here, pure math, no packages, no table.
//     Fixed dates are trivial; floating ones use small weekday/Easter helpers.
//   - Custom dates — user rows in holiday_custom (birthdays, anniversaries),
//     loaded into memory at startup and refreshed by reload().
//
// To a caller (and to the user in a picker) "Thanksgiving" and "Mom's
// Birthday" are the same kind of thing: a named anchor that resolves to a
// date. The Schedule predicate composes this with Sun the same way it does
// day_of_week — see project Scheduler framework.
//
// Region unset → regional set is empty (graceful, like Sun with no location);
// custom dates still resolve.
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
// Regional holiday sets — one builder per region code (config.region).
// Mixes legal/federal holidays with common cultural ones, since both are
// useful as schedule anchors (notes especially want Valentine's, Halloween…).
// ----------------------------------------------------------------------------
const REGIONS = {
    US: (y) => [
        { name: "New Year's Day",            date: _date(y, 1, 1)        },
        { name: 'Martin Luther King Jr. Day', date: _nthWeekday(y, 1, 1, 3) },
        { name: "Valentine's Day",           date: _date(y, 2, 14)       },
        { name: "Presidents' Day",           date: _nthWeekday(y, 2, 1, 3) },
        { name: "St. Patrick's Day",         date: _date(y, 3, 17)       },
        { name: 'Easter',                    date: _easter(y)            },
        { name: "Mother's Day",              date: _nthWeekday(y, 5, 0, 2) },
        { name: 'Memorial Day',              date: _lastWeekday(y, 5, 1) },
        { name: 'Juneteenth',                date: _date(y, 6, 19)       },
        { name: "Father's Day",              date: _nthWeekday(y, 6, 0, 3) },
        { name: 'Independence Day',          date: _date(y, 7, 4)        },
        { name: 'Labor Day',                 date: _nthWeekday(y, 9, 1, 1) },
        { name: 'Halloween',                 date: _date(y, 10, 31)      },
        { name: 'Columbus Day',              date: _nthWeekday(y, 10, 1, 2) },
        { name: 'Veterans Day',              date: _date(y, 11, 11)      },
        { name: 'Thanksgiving',              date: _nthWeekday(y, 11, 4, 4) },
        { name: 'Christmas Eve',             date: _date(y, 12, 24)      },
        { name: 'Christmas',                 date: _date(y, 12, 25)      },
        { name: "New Year's Eve",            date: _date(y, 12, 31)      },
    ],
};

export class Calendar {
    constructor(App) {
        this.App = App;
        this._custom        = [];        // holiday_custom rows, in memory
        this._regionalCache = new Map(); // year -> computed regional array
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
     * Refresh custom dates from the DB and drop the regional cache. Called by
     * Config when config.region changes, and after any custom-date edit.
     */
    async reload() {
        this._custom = await this.App.Database.all(
            `SELECT holiday_id, name, month, day, year FROM holiday_custom ORDER BY month, day`
        );
        this._regionalCache.clear();
    }

    // ========================================================================
    // RESOLVER API
    // ========================================================================

    /** True when a regional holiday set is configured. */
    isConfigured() {
        return Boolean(this.App?.config?.region);
    }

    /**
     * Every named date for a calendar year — regional holidays plus custom
     * dates that apply to that year. Each entry resolves to a local-midnight
     * Date; the Schedule layer applies any time-spec / day offset on top.
     *
     * @param {number} year
     * @returns {{name:string, date:Date, source:'region'|'custom', holiday_id?:string}[]}
     */
    listDates(year) {
        const dates = this._regional(year).map(h => ({ ...h, source: 'region' }));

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
     * wins when several share a day (regional before custom).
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
    // CUSTOM DATE CRUD
    // ========================================================================

    /** All custom dates (for the Special Dates admin and pickers). */
    getCustom() {
        return this._custom;
    }

    /**
     * Add a user date. year omitted/null → recurs annually.
     * @returns the created row.
     */
    async addCustom(name, month, day, year = null) {
        if (!name?.trim())                 throw new Error('Date name cannot be empty');
        if (!(month >= 1 && month <= 12))  throw new Error('Month must be 1-12');
        if (!(day   >= 1 && day   <= 31))  throw new Error('Day must be 1-31');

        const holiday_id = buildCid(ENTITY.HOLIDAY);
        await this.App.Database.run(
            `INSERT INTO holiday_custom (holiday_id, name, month, day, year) VALUES (?, ?, ?, ?, ?)`,
            [holiday_id, name.trim(), month, day, year ?? null]
        );

        await this.reload();
        log(this.App, 'INFO', 'Calendar', `Custom date added: ${name}`);
        return this._custom.find(r => r.holiday_id === holiday_id);
    }

    /**
     * Edit a user date in place. year omitted/null → recurs annually.
     * @returns the updated row.
     */
    async updateCustom(holiday_id, name, month, day, year = null) {
        if (!name?.trim())                 throw new Error('Date name cannot be empty');
        if (!(month >= 1 && month <= 12))  throw new Error('Month must be 1-12');
        if (!(day   >= 1 && day   <= 31))  throw new Error('Day must be 1-31');

        await this.App.Database.run(
            `UPDATE holiday_custom SET name = ?, month = ?, day = ?, year = ? WHERE holiday_id = ?`,
            [name.trim(), month, day, year ?? null, holiday_id]
        );

        await this.reload();
        log(this.App, 'INFO', 'Calendar', `Custom date updated: ${name}`);
        return this._custom.find(r => r.holiday_id === holiday_id);
    }

    /** Remove a user date. */
    async deleteCustom(holiday_id) {
        await this.App.Database.run(
            `DELETE FROM holiday_custom WHERE holiday_id = ?`, [holiday_id]
        );
        await this.reload();
        log(this.App, 'INFO', 'Calendar', `Custom date deleted: ${holiday_id}`);
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    /** Computed regional holidays for a year (cached), or [] when unconfigured. */
    _regional(year) {
        const region = this.App?.config?.region;
        if (!region) return [];

        const builder = REGIONS[region];
        if (!builder) {
            log(this.App, 'WARN', 'Calendar',
                `Unknown region "${region}" — no regional holidays. Known: ${Object.keys(REGIONS).join(', ')}`);
            return [];
        }

        let cached = this._regionalCache.get(year);
        if (!cached) {
            cached = builder(year);
            this._regionalCache.set(year, cached);
        }
        return cached;
    }
}
