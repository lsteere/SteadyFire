// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DateRules.js
// ============================================================================
// THE rule for which day a date falls on, shared by the server and the client
// (design/Dates_Design.md §4). Three callers:
//
//   • Calendar.js (server) — a special date's day in a year, for schedules.
//   • ScheduleAllow.js (server) — an Allow's "Specific date" segment.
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

// The day the rule itself finds, before rule_offset_days.
function _ruleDay(row, year) {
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

// A local-midnight Date `n` days on (local dates, so a clock change is no matter).
const _plus = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/**
 * The day a special_date row falls on in `year` (a local-midnight Date), or
 * null when it does not occur that year (a one-off for another year, or a rule
 * this build does not know). The one place a row's `rule` is read. The rule
 * finds a day and `rule_offset_days` moves it: Good Friday is Easter − 2,
 * Victoria Day the last Monday of May − 7 (migration 5013).
 *
 * @param {{rule:string, month?:number, day?:number, weekday?:number, nth?:number, year?:number|null, rule_offset_days?:number}} row
 * @param {number} year
 * @returns {Date|null}
 */
export function dateFor(row, year) {
    const day = _ruleDay(row, year);
    return day && row.rule_offset_days ? _plus(day, Number(row.rule_offset_days)) : day;
}

/**
 * The weekday OFF for each of one set's holidays that lands on a weekend in
 * `year`, as Map(special_date_cid → local-midnight Date) — the holiday keeps
 * its own day; this is another one (migration 5013). `observed` says how:
 *   'nearest' — Saturday → Friday, Sunday → Monday (US). New Year's Day on a
 *               Saturday is observed on December 31 of the year BEFORE.
 *   'next'    — the next weekday that is not already one of the set's days
 *               (UK, Canada): Christmas on a Saturday is Monday the 27th, and
 *               Boxing Day on the Sunday then Tuesday the 28th.
 * Asked of the WHOLE set, because 'next' has to step past the set's other
 * days — so the set's own rows, never a list deduped across sets.
 *
 * @param {object[]} rows - every special_date row of ONE set
 * @param {number}   year
 * @returns {Map<string, Date>}
 */
export function observedDays(rows, year) {
    const days = rows.map(R_ => ({ R_, d: dateFor(R_, year) }))
        .filter(X_ => X_.d)
        .sort((a, b) => a.d - b.d);
    const key   = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const taken = new Set(days.map(X_ => key(X_.d)));
    const weekend = d => d.getDay() === 0 || d.getDay() === 6;
    const out = new Map();
    for (const { R_, d } of days) {
        if (!R_.observed || !weekend(d)) continue;
        let o;
        if (R_.observed === 'nearest') {
            o = _plus(d, d.getDay() === 6 ? -1 : 1);
        } else if (R_.observed === 'next') {
            o = _plus(d, d.getDay() === 6 ? 2 : 1);
            while (weekend(o) || taken.has(key(o))) o = _plus(o, 1);
        } else {
            continue;
        }
        taken.add(key(o));
        out.set(R_.special_date_cid, o);
    }
    return out;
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

/** Is this one moment on the server clock, 'YYYY-MM-DD HH:MM'? */
export function isMoment(at) {
    const [day, time, ...rest] = String(at ?? '').split(' ');
    return !!parseYmd(day) && isClock(time) && rest.length === 0;
}

// ── An organizer date ───────────────────────────────────────────────────────

// The notices a person may pick (D17), and the longest span (D20).
export const NOTICE_DAYS   = Object.freeze([0, 1, 2, 3, 7, 14, 30, 45, 60]);
export const MAX_SPAN_DAYS = 365;

// A holiday or special date nobody chose a notice for is on Coming Up this
// many days ahead: config.organizer.house_notice_days, set on the Scheduling &
// Reminders card, "On the day" when unset or not one of NOTICE_DAYS (user,
// 2026-11-23). It applies LIVE — anyone without a choice for a date follows
// it — where a new reminder's default is copied onto the reminder.
export const DEFAULT_HOUSE_NOTICE_DAYS = 0;
export function houseNoticeDays(value) {
    const n = Number(value);
    return value != null && NOTICE_DAYS.includes(n) ? n : DEFAULT_HOUSE_NOTICE_DAYS;
}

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
    if (!E_.repeats_yearly) {
        const end = addDays(E_.start_date, _entryLength(E_));
        return end >= today ? { start: E_.start_date, end } : null;
    }
    // A span that crosses New Year (Dec 28 – Jan 3) may be under way from LAST
    // year's start, so the year before today is tried first. Never before its
    // own first occurrence.
    const from = Math.max(first.year, Number(today.slice(0, 4)) - 1);
    for (let year = from; year <= from + 2; year++) {
        const O_ = _entryYear(E_, first, year);
        if (O_.end >= today) return O_;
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

// The two above answer "when is the NEXT one" (Coming Up, "in 8 days"). The
// two below answer "which days is it on" — every time a date falls in a
// stretch of days, passed ones included, so a holiday that is over stays on
// its month (user, 2026-12-09) instead of jumping to next year's.

/**
 * Every occurrence of an organizer entry whose days touch `from`..`to`
 * ('YYYY-MM-DD', inclusive), earliest first: a yearly one each year, never
 * before its own first; a one-time one once, if it touches the stretch.
 */
export function entryOccurrencesBetween(E_, from, to) {
    const first = parseYmd(E_.start_date);
    if (!first) return [];
    const length = _entryLength(E_);
    if (!E_.repeats_yearly) {
        const end = addDays(E_.start_date, length);
        return E_.start_date <= to && end >= from ? [{ start: E_.start_date, end }] : [];
    }
    const out = [];
    // The year before `from` too: a span across New Year can reach into it.
    for (let year = Math.max(first.year, Number(from.slice(0, 4)) - 1); year <= Number(to.slice(0, 4)); year++) {
        const O_ = _entryYear(E_, first, year);
        if (O_.start <= to && O_.end >= from) out.push(O_);
    }
    return out;
}

/** Every day a special date falls on from `from` to `to`, as { start, end }, earliest first. */
export function houseOccurrencesBetween(row, from, to) {
    const out = [];
    for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
        const d = dateFor(row, year);
        if (!d) continue;
        const day = ymdOf(d);
        if (day >= from && day <= to) out.push({ start: day, end: day });
    }
    return out;
}

// How many days after its first an entry's last day is (0 for one day).
function _entryLength(E_) {
    return E_.end_date ? Math.max(0, daysBetween(E_.start_date, E_.end_date)) : 0;
}

// A yearly entry's occurrence in `year` (Feb 29 → Feb 28 in a common year).
function _entryYear(E_, first, year) {
    const start = ymd(year, first.month, dayInYear(year, first.month, first.day));
    return { start, end: addDays(start, _entryLength(E_)) };
}

/** Is an occurrence on Coming Up today: from `notice` days before it through its last day (D21)? */
export function isComingUp(occ, notice, today) {
    return !!occ && today >= addDays(occ.start, -Number(notice || 0)) && today <= occ.end;
}
