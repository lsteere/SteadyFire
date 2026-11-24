// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DateRules.js
// ============================================================================
// THE rule for which day a date falls on, shared by the server and the client
// (design/Dates_Design.md §4). Two callers:
//
//   • Calendar.js (server) — a special date's day in a year, for schedules.
//   • The Organizer (client, and the server's save check) — a person's dates:
//     when one occurs, whether it is on Coming Up today, whether it is valid.
//
// ★★ ONE rule for both kinds. A special date and a person's yearly date land on
// the same day, Feb 29 included: in a common year both fall on FEB 28 (D16).
// Before this file existed, Calendar's own copy gave Mar 1 (the JS rollover of
// new Date(y, 1, 29)).
//
// Two shapes of day live here, on purpose:
//   • A Date at LOCAL midnight — what the special-date rules produce and what
//     Calendar's schedule predicates compare against (getMonth/getDate).
//   • A wall-clock 'YYYY-MM-DD' string — what an organizer entry stores (D13).
//     Its arithmetic runs on UTC midnights, so a clock change can never make a
//     day 23 or 25 hours long. `ymdOf` converts the first to the second.
// ============================================================================

// ── The special-date rules (day of a row in a year) ─────────────────────────

export function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// The day a fixed month/day falls on in `year`: Feb 29 is Feb 28 in a common
// year (D16). Returns the day number.
export function dayInYear(year, month, day) {
    return month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
}

// Local-midnight Date for a calendar day (month is 1-12).
const _date = (year, month, day) => new Date(year, month - 1, day);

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
 * The day a special_date row falls on in `year` (a local-midnight Date), or
 * null when it does not occur that year (a one-off for another year, or a rule
 * this build does not know). The one place a row's `rule` is read.
 *
 * @param {{rule:string, month?:number, day?:number, weekday?:number, nth?:number, year?:number|null}} row
 * @param {number} year
 * @returns {Date|null}
 */
export function dateFor(row, year) {
    switch (row.rule) {
        case 'fixed':
            if (row.year != null && row.year !== year) return null;
            return _date(year, row.month, dayInYear(year, row.month, row.day));
        case 'nth_weekday':  return _nthWeekday(year, row.month, row.weekday, row.nth);
        case 'last_weekday': return _lastWeekday(year, row.month, row.weekday);
        case 'easter':       return _easter(year);
        default:             return null;
    }
}

// ── Wall-clock days ('YYYY-MM-DD') ──────────────────────────────────────────

const _YMD  = /^(\d{4})-(\d{2})-(\d{2})$/;
const _HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const _DAY_MS = 86400000;

/** { year, month, day } of a 'YYYY-MM-DD' string, or null when it is not a real day. */
export function parseYmd(ymd) {
    const m = _YMD.exec(ymd ?? '');
    if (!m) return null;
    const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    const t = new Date(Date.UTC(year, month - 1, day));
    if (t.getUTCFullYear() !== year || t.getUTCMonth() !== month - 1 || t.getUTCDate() !== day) return null;
    return { year, month, day };
}

export function ymd(year, month, day) {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** A local-midnight Date as 'YYYY-MM-DD'. */
export function ymdOf(date) {
    return ymd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

function _utc(s) {
    const P_ = parseYmd(s);
    return P_ ? Date.UTC(P_.year, P_.month - 1, P_.day) : NaN;
}

/** The day `n` days after `s` ('YYYY-MM-DD'). */
export function addDays(s, n) {
    const t = new Date(_utc(s) + n * _DAY_MS);
    return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Whole days from `a` to `b` (positive when b is later). */
export function daysBetween(a, b) {
    return Math.round((_utc(b) - _utc(a)) / _DAY_MS);
}

/** The weekday of a 'YYYY-MM-DD' day, 0 = Sunday. */
export function weekdayOf(s) {
    return new Date(_utc(s)).getUTCDay();
}

export function isClock(hhmm) {
    return _HHMM.test(hhmm ?? '');
}

// ── An organizer date ───────────────────────────────────────────────────────

// The notices a person may pick (D17), and the longest span (D20).
export const NOTICE_DAYS   = Object.freeze([0, 1, 2, 3, 7, 14, 30, 45, 60]);
export const MAX_SPAN_DAYS = 365;

// A holiday or special date nobody chose a notice for is on Coming Up on its
// day (user, 2026-11-23): every one the house offers is shown unless hidden.
export const HOUSE_NOTICE_DAYS = 0;

// A new date's notice when config.organizer.default_notice_days is unset or not
// one of NOTICE_DAYS (D18).
export const DEFAULT_NOTICE_DAYS = 7;
export function defaultNoticeDays(value) {
    const n = Number(value);
    return NOTICE_DAYS.includes(n) ? n : DEFAULT_NOTICE_DAYS;
}

/**
 * Why a date entry cannot be kept, or null when it can (design §3.1). The
 * client's editor and the server's save check ask the same question, so a date
 * the editor accepts is never refused by the server for a reason the editor
 * did not show. Returns an i18n key under `dates.problem.*`.
 *
 * @param {{start_date, start_time, end_date, end_time, notice_days}} E_
 * @returns {string|null}
 */
export function dateProblem(E_) {
    if (!parseYmd(E_.start_date))                                 return 'dates.problem.no_day';
    if (E_.start_time != null && !isClock(E_.start_time))         return 'dates.problem.bad_time';
    if (E_.end_time != null && !isClock(E_.end_time))             return 'dates.problem.bad_time';
    if (E_.end_time != null && E_.start_time == null)             return 'dates.problem.end_time_all_day';
    if (E_.end_date != null) {
        if (!parseYmd(E_.end_date))                               return 'dates.problem.bad_end';
        const span = daysBetween(E_.start_date, E_.end_date);
        if (span < 0)                                             return 'dates.problem.end_before_start';
        if (span > MAX_SPAN_DAYS)                                 return 'dates.problem.too_long';
        if (span === 0 && E_.end_time != null && E_.end_time <= E_.start_time) {
            return 'dates.problem.end_before_start';
        }
    } else if (E_.end_time != null && E_.end_time <= E_.start_time) {
        return 'dates.problem.end_before_start';
    }
    if (!NOTICE_DAYS.includes(Number(E_.notice_days)))            return 'dates.problem.bad_notice';
    return null;
}

/** A wall-clock time `minutes` later: { time: 'HH:MM', days } — days > 0 past midnight. */
export function addMinutesToClock(hhmm, minutes) {
    const [h, m] = hhmm.split(':').map(Number);
    const total = h * 60 + m + minutes;
    const days  = Math.floor(total / 1440);
    const t     = ((total % 1440) + 1440) % 1440;
    return { time: `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`, days };
}

/**
 * Where a timed span ends when only its end TIME is chosen: on the start day,
 * or — when the time is not after the start — the next day (an overnight span).
 */
export function endDateForTime(start_date, start_time, end_time) {
    return end_time != null && start_time != null && end_time <= start_time
        ? addDays(start_date, 1)
        : null;
}

/**
 * The occurrence of a person's date whose last day is `today` or later —
 * { start, end } as 'YYYY-MM-DD' — or null when it has none (a one-time date
 * that is over). A yearly date keeps its length in days (§4).
 */
export function entryOccurrence(E_, today) {
    const first = parseYmd(E_.start_date);
    if (!first) return null;
    const length = E_.end_date ? Math.max(0, daysBetween(E_.start_date, E_.end_date)) : 0;
    if (!E_.repeats_yearly) {
        const end = addDays(E_.start_date, length);
        return end >= today ? { start: E_.start_date, end } : null;
    }
    // A span that crosses New Year (Dec 28 – Jan 3) may be under way from LAST
    // year's start, so the year before today is tried first. Never before its
    // own first occurrence.
    const from = Math.max(first.year, Number(today.slice(0, 4)) - 1);
    for (let year = from; year <= from + 2; year++) {
        const start = ymd(year, first.month, dayInYear(year, first.month, first.day));
        const end   = addDays(start, length);
        if (end >= today) return { start, end };
    }
    return null;
}

/** The next day a special date falls on, `today` or later — { start, end } — or null. */
export function houseOccurrence(row, today) {
    const thisYear = Number(today.slice(0, 4));
    for (const year of [thisYear, thisYear + 1]) {
        const d = dateFor(row, year);
        if (!d) continue;
        const day = ymdOf(d);
        if (day >= today) return { start: day, end: day };
    }
    return null;
}

/** Is an occurrence on Coming Up today: from `notice` days before it through its last day (D21)? */
export function isComingUp(occ, notice, today) {
    return !!occ && today >= addDays(occ.start, -Number(notice || 0)) && today <= occ.end;
}
