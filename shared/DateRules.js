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
// ★ A REPEAT (design §24) is one rule too: a reminder's times and a to-do's next
// due date are asked of the same `_timesFrom`.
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

// ── A repeat (design §24.1) ─────────────────────────────────────────────────
// Every N days, weeks, months or years, from a start day that is its first time.
// Stored as five columns on a reminder and on a to-do item (migration 5055):
//
//   repeat_unit      one of REPEAT_UNITS; null = does not repeat
//   repeat_every     N
//   repeat_weekdays  weeks only: digits, 0 = Sunday ('24' = Tue and Thu)
//   repeat_month_by  months only: 'date' (the 15th), 'nth' (the 2nd Tuesday) or
//                    'last' (the last Friday), read from the start day
//   repeat_until     the last day it may start on; null = never ends
//
// A day a month does not have is its last day (the 31st → Feb 28), and a 5th
// weekday, which most months do not have, is the last one.

export const REPEAT_UNITS     = Object.freeze(['day', 'week', 'month', 'year']);
export const REPEAT_MONTH_BY  = Object.freeze(['date', 'nth', 'last']);
export const MAX_REPEAT_EVERY = 99;
export const NO_REPEAT = Object.freeze({
    repeat_unit: null, repeat_every: null, repeat_weekdays: null, repeat_month_by: null, repeat_until: null,
});

/**
 * The five repeat columns of a reminder or to-do item, normalised: only what its
 * unit uses is kept. A copy from before migration 5055 (a phone offline since)
 * says `repeats_yearly` instead, and is read as every year.
 */
export function repeatFields(src) {
    const unit = src?.repeat_unit === undefined && src?.repeats_yearly ? 'year' : src?.repeat_unit;
    if (!REPEAT_UNITS.includes(unit)) return { ...NO_REPEAT };
    const every    = Math.trunc(Number(src.repeat_every)) || 1;
    const weekdays = [...new Set(String(src.repeat_weekdays ?? '').replace(/[^0-6]/g, ''))].sort().join('');
    return {
        repeat_unit:     unit,
        repeat_every:    Math.min(Math.max(every, 1), MAX_REPEAT_EVERY),
        repeat_weekdays: unit === 'week' && weekdays ? weekdays : null,
        repeat_month_by: unit !== 'month' ? null
            : REPEAT_MONTH_BY.includes(src.repeat_month_by) ? src.repeat_month_by : 'date',
        repeat_until:    parseYmd(src.repeat_until) ? src.repeat_until : null,
    };
}

export function isRepeating(src) {
    return repeatFields(src).repeat_unit != null;
}

const _daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

// The rule in the shape the functions below read, or null for no repeat.
function _repeatOf(E_, start) {
    const F_ = repeatFields(E_), first = parseYmd(start);
    if (!F_.repeat_unit || !first) return null;
    const weekday = weekdayOf(start);
    return {
        start, first, weekday,
        unit:  F_.repeat_unit,
        every: F_.repeat_every,
        days:  F_.repeat_weekdays ? [...F_.repeat_weekdays].map(Number) : [weekday],
        by:    F_.repeat_month_by === 'nth' && first.day > 28 ? 'last' : F_.repeat_month_by,
        until: F_.repeat_until,
    };
}

// Which of its periods (0 = the one it starts in) `day` is in or after.
function _periodAt(R_, day) {
    const D_ = parseYmd(day);
    const n = R_.unit === 'day'   ? daysBetween(R_.start, day)
            : R_.unit === 'week'  ? daysBetween(addDays(R_.start, -R_.weekday), day) / 7
            : R_.unit === 'month' ? (D_.year - R_.first.year) * 12 + D_.month - R_.first.month
            : D_.year - R_.first.year;
    return Math.max(0, Math.floor(n / R_.every));
}

// The days it falls on in period `k`, earliest first. Weeks run from Sunday, as
// the Month view draws them, so the first week can hold days before the start:
// the caller drops those. A negative `k` is the same rule run backwards.
function _periodDays(R_, k) {
    const { start, first, every } = R_;
    switch (R_.unit) {
        case 'day':
            return [addDays(start, k * every)];
        case 'week': {
            const sunday = addDays(start, 7 * k * every - R_.weekday);
            return R_.days.map(d => addDays(sunday, d));
        }
        case 'month': {
            const m     = first.year * 12 + first.month - 1 + k * every;
            const year  = Math.floor(m / 12), month = m % 12 + 1;
            if (R_.by === 'nth')  return [ymdOf(_nthWeekday(year, month, R_.weekday, Math.ceil(first.day / 7)))];
            if (R_.by === 'last') return [ymdOf(_lastWeekday(year, month, R_.weekday))];
            return [ymd(year, month, Math.min(first.day, _daysInMonth(year, month)))];
        }
        default: {
            const year = first.year + k * every;
            return [ymd(year, first.month, dayInYear(year, first.month, first.day))];
        }
    }
}

// Every day it falls on, `from` or later, in order, for as long as it runs. One
// with no last day never stops, so the caller does.
function* _timesFrom(R_, from) {
    for (let k = _periodAt(R_, from); ; k++) {
        for (const day of _periodDays(R_, k)) {
            if (R_.until && day > R_.until) return;
            if (day >= from && day >= R_.start) yield day;
        }
    }
}

/** The fewest days there can be between two of its times. */
export function shortestGap(E_) {
    const F_ = repeatFields(E_), n = F_.repeat_every;
    switch (F_.repeat_unit) {
        case 'day':   return n;
        case 'month': return 28 * n;
        case 'year':  return 365 * n;
        case 'week': {
            const days = [...(F_.repeat_weekdays ?? '0')].map(Number);
            return Math.min(...days.map((d, i) => (i + 1 < days.length ? days[i + 1] : days[0] + 7 * n) - d));
        }
        default:      return Infinity;
    }
}

/** The day a repeat starts when `day` is picked: the first of its weekdays, `day` or later. */
export function repeatStart(E_, day) {
    const F_ = repeatFields(E_);
    if (F_.repeat_unit !== 'week' || !F_.repeat_weekdays || !parseYmd(day)) return day;
    let d = day;
    while (!F_.repeat_weekdays.includes(String(weekdayOf(d)))) d = addDays(d, 1);
    return d;
}

/** Which of REPEAT_MONTH_BY a monthly repeat starting on `day` can go by. */
export function monthChoices(day) {
    const D_ = parseYmd(day);
    if (!D_) return ['date'];
    return [
        'date',
        ...(D_.day <= 28 ? ['nth'] : []),
        ...(D_.day > _daysInMonth(D_.year, D_.month) - 7 ? ['last'] : []),
    ];
}

/**
 * The same repeat when one of its times moves from `from` to `to`: "every week on
 * Tue, Thu" with the Thursday moved to a Friday is on Tue, Fri, and a monthly one
 * keeps to a choice the new day has.
 */
export function repeatMoved(E_, from, to) {
    const F_ = repeatFields(E_);
    if (from === to || !parseYmd(from) || !parseYmd(to)) return F_;
    if (F_.repeat_unit === 'week') {
        const was  = String(weekdayOf(from)), is = String(weekdayOf(to));
        const days = [...(F_.repeat_weekdays ?? was)];
        if (days.includes(was))     F_.repeat_weekdays = [...new Set([...days.filter(d => d !== was), is])].sort().join('');
        else if (days.length === 1) F_.repeat_weekdays = is;
    }
    if (F_.repeat_unit === 'month' && !monthChoices(to).includes(F_.repeat_month_by)) {
        F_.repeat_month_by = F_.repeat_month_by === 'nth' ? 'last' : 'nth';
    }
    return F_;
}

/**
 * The first day of a repeat changed for EVERY one of its times: `New_` is what it
 * becomes, given as it stands at the time that was opened, `opened` that time's
 * day before the change. The new rule is run backwards from there as far as the
 * old one went, so the day chosen is always one of its times.
 */
export function firstTimeOf(Old_, opened, New_) {
    const Was_ = _repeatOf(Old_, Old_.start_date), Is_ = _repeatOf(New_, New_.start_date);
    if (!Was_ || !Is_) return New_.start_date;
    if (Was_.unit === Is_.unit && Was_.every === Is_.every) {
        const shifted = addDays(Old_.start_date, daysBetween(opened, New_.start_date));
        const floor   = shifted < Old_.start_date ? shifted : Old_.start_date;
        const days    = _periodDays(Is_, -_periodAt(Was_, opened));
        return days.find(d => d >= floor) ?? days[days.length - 1];
    }
    let first = New_.start_date;
    for (let k = 0; ; k--) {
        const day = _periodDays(Is_, k).find(d => d >= Old_.start_date && d <= New_.start_date);
        if (!day) return first;
        first = day;
    }
}

/** Is `day` one of its times? Skipped days count: they are still the rule's. */
export function fallsOnRepeat(E_, start, day) {
    const R_ = _repeatOf(E_, start);
    return !!R_ && !!parseYmd(day) && _timesFrom(R_, day).next().value === day;
}

/**
 * A to-do item's next due date once this one is done with, or null when it has
 * none (it does not repeat, or its last day is past). ★ Always after today, so a
 * missed one is never owed twice; and a DATE rather than "one more week", so two
 * people checking off the same one offline land on the same day.
 *
 * Counted from the due date it keeps to `repeat_start`, the day the repeat was
 * set on: due_date itself moves, and one on the 31st would be on the 28th for
 * good after its first February.
 *
 * @param {object}  I_              the item: due_date, repeat_*, repeat_from, repeat_start
 * @param {string}  today
 * @param {boolean} [skip]          passed over, not done: counted from when it was due
 */
export function nextDueDate(I_, today, skip = false) {
    if (!parseYmd(I_.due_date)) return null;
    const after  = I_.due_date > today ? I_.due_date : today;
    const byDone = I_.repeat_from === 'done';
    const from   = byDone ? (skip ? after : today) : after;
    const R_     = _repeatOf(I_, byDone ? from : (I_.repeat_start ?? I_.due_date));
    return R_ ? (_timesFrom(R_, addDays(from, 1)).next().value ?? null) : null;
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
 * @param {{start_date, start_time, end_date, end_time, notice_days, repeat_unit, …}} E_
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
    return repeatProblem(E_, E_.start_date, _entryLength(E_));
}

/**
 * Why a repeat cannot be kept, or null: it would end before it starts, or a time
 * would still be running when the next one starts.
 */
export function repeatProblem(E_, start, length = 0) {
    const F_ = repeatFields(E_);
    if (!F_.repeat_unit)                                          return null;
    if (F_.repeat_until && F_.repeat_until < start)               return 'dates.problem.repeat_ends_early';
    if (length >= shortestGap(F_))                                return 'dates.problem.longer_than_gap';
    return null;
}

/**
 * The notice a reminder or to-do starts with: the person's default, or "On the
 * day" when that is as long as the wait between two times — a weekly reminder
 * shown a week ahead would never leave Coming Up (§24.5).
 */
export function noticeForRepeat(E_, defaultNotice) {
    return defaultNotice >= shortestGap(E_) ? 0 : defaultNotice;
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
 * that is over, or a repeat past its last day). Every time of a repeat keeps the
 * date's length in days (§4), and one skipped (`skip_days`) is not a time.
 */
export function entryOccurrence(E_, today) {
    if (!parseYmd(E_.start_date)) return null;
    const length = _entryLength(E_);
    const at = day => ({ start: day, end: addDays(day, length) });
    const R_ = _repeatOf(E_, E_.start_date);
    if (!R_) {
        const O_ = at(E_.start_date);
        return O_.end >= today ? O_ : null;
    }
    // One under way from before today counts: Dec 28 – Jan 3, on Jan 2.
    for (const day of _timesFrom(R_, addDays(today, -length))) {
        if (!E_.skip_days?.includes(day)) return at(day);
    }
    return null;
}

/** An entry's last time, or null when it has none because it never ends. */
export function lastOccurrence(E_) {
    if (!parseYmd(E_.start_date)) return null;
    const at = day => ({ start: day, end: addDays(day, _entryLength(E_)) });
    const R_ = _repeatOf(E_, E_.start_date);
    if (!R_) return at(E_.start_date);
    if (!R_.until) return null;
    for (let k = _periodAt(R_, R_.until); k >= 0; k--) {
        const day = _periodDays(R_, k).reverse().find(d => d >= R_.start && d <= R_.until && !E_.skip_days?.includes(d));
        if (day) return at(day);
    }
    return at(E_.start_date);   // every one of them skipped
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
 * ('YYYY-MM-DD', inclusive), earliest first: a repeating one each time, never
 * before its own first; a one-time one once, if it touches the stretch.
 */
export function entryOccurrencesBetween(E_, from, to) {
    if (!parseYmd(E_.start_date)) return [];
    const length = _entryLength(E_);
    const R_ = _repeatOf(E_, E_.start_date);
    if (!R_) {
        const end = addDays(E_.start_date, length);
        return E_.start_date <= to && end >= from ? [{ start: E_.start_date, end }] : [];
    }
    const out = [];
    // From before `from` too: a span can reach into it.
    for (const start of _timesFrom(R_, addDays(from, -length))) {
        if (start > to) break;
        if (!E_.skip_days?.includes(start)) out.push({ start, end: addDays(start, length) });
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

/** Is an occurrence on Coming Up today: from `notice` days before it through its last day (D21)? */
export function isComingUp(occ, notice, today) {
    return !!occ && today >= addDays(occ.start, -Number(notice || 0)) && today <= occ.end;
}
