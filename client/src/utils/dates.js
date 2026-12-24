// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// dates.js
// ============================================================================
// The Organizer's dates as rows to draw (design/Dates_Design.md §4–§5): a
// person's own dates, dates shared with them, every house date, and every
// to-do item with a due date (user, 2026-12-09), each at its current or next
// occurrence with the notice that applies to THIS person.
//
// ★ A DUE TO-DO behaves like a reminder with three differences: not done
//   past its time it is OVERDUE — it stays on Coming Up, its row stays red and
//   says "Overdue", where a reminder would fade; once checked off it leaves
//   Coming Up and fades on its day; and its time is a deadline, never a span,
//   so it overlaps nothing.
// Coming Up on Home and the Reminders tab draw from the same rows, so the two
// can never disagree about what is coming up.
//
// Which day a date falls on is shared/DateRules.js — the server's save check
// and Calendar read the same rule. This file only gathers and words.
// ============================================================================

import {
    entryOccurrence, houseOccurrence, entryOccurrencesBetween, houseOccurrencesBetween,
    isComingUp, daysBetween, addDays, addMinutesToClock, weekdayOf, NOTICE_DAYS, houseNoticeDays,
    repeatFields, isRepeating, lastOccurrence, nextDueDate, shortestGap, parseYmd,
} from '../../../shared/DateRules.js';
import { CATEGORY_KIND } from '../../../shared/Categories.js';
import { formatClock, formatClockShort, formatWallDate, formatWallWeekday } from './display.js';

/**
 * Every date this person sees, as rows.
 *
 * @param {object}   args
 * @param {object[]} args.dates    visible date entries (OrganizerContext.dates)
 * @param {{notices:object[], house:object[], snoozes:object[], categories:object[]}} args.dateNotices
 * @param {object[]} [args.todos]  visible to-do lists, whose items with a due
 *                   date are rows of kind 'todo'
 * @param {string}   args.user_id
 * @param {string}   args.today    'YYYY-MM-DD' on the server clock
 * @param {number}   args.houseNotice  a house date's notice for anyone who has
 *                   not chosen one (settings.house_notice_days)
 * @returns {object[]} rows: { key, kind: 'own'|'shared'|'house'|'todo', subject_cid,
 *          name, entry?, rule?, item?, list?, done?, occ, observed?, notice, hidden,
 *          last?: a reminder's last time, once it has no next one (occ null),
 *          start_time, end_time, snooze: { until_at|null, starts_at }|null,
 *          category: { category_cid, name, color, kind }|null }
 */
export function dateRows({ dates, dateNotices, user_id, today, houseNotice, todos }) {
    const snoozes = new Map((dateNotices?.snoozes ?? []).map(S_ => [S_.subject_cid, S_]));
    const mine = new Map((dateNotices?.notices ?? []).map(N_ => [N_.subject_cid, N_]));
    const house = new Set((dateNotices?.house ?? []).map(H_ => H_.special_date_cid));
    const rows = [];
    for (const entry of dates ?? []) {
        // A note on a holiday or special date is that date's Details, read in
        // its sheet (houseNotes), never a row of its own — unless its date is
        // no longer offered, when it stands alone on its day (user, 2026-12-09).
        if (house.has(entry.special_date_cid)) continue;
        const own = entry.owner_user_id === user_id;
        const occ = entryOccurrence(entry, today);
        rows.push({
            key:         entry.entry_id,
            kind:        own ? 'own' : 'shared',
            subject_cid: entry.entry_id,
            name:        entry.title || '',
            entry,
            occ,
            last:        occ ? null : lastOccurrence(entry),
            // D10: the creator's notice, unless this person set their own.
            notice:      own ? entry.notice_days : (mine.get(entry.entry_id)?.notice_days ?? entry.notice_days),
            hidden:      false,
            start_time:  entry.start_time ?? null,
            end_time:    entry.end_time ?? null,
        });
    }
    // Every house date is on everyone's list, on Coming Up on the day unless
    // this person chose otherwise (user, 2026-11-23). A hidden one is off
    // Coming Up and the Reminders and Calendar views, and stays in List view,
    // where it can be shown again.
    // A holiday on a weekend may have a weekday off as well (`observed`, the
    // server's answer, since it needs the whole set — Calendar.ruleOf).
    for (const rule of dateNotices?.house ?? []) {
        const N_  = mine.get(rule.special_date_cid);
        const occ = houseOccurrence(rule, today);
        rows.push({
            key:         rule.special_date_cid,
            kind:        'house',
            subject_cid: rule.special_date_cid,
            name:        rule.name,
            rule,
            occ,
            observed:    (occ && rule.observed_on?.[occ.start.slice(0, 4)]) || null,
            notice:      N_?.notice_days ?? houseNoticeDays(houseNotice),
            hidden:      !!N_?.hidden,
            start_time:  null,
            end_time:    null,
        });
    }
    // Every to-do item with a due date, on that day. Its notice is the item's.
    for (const list of todos ?? []) {
        for (const item of list.items ?? []) {
            if (!item.due_date) continue;
            rows.push({
                key:         item.item_id,
                kind:        'todo',
                subject_cid: item.item_id,
                name:        item.text || '',
                item,
                list,
                done:        !!item.done,
                occ:         { start: item.due_date, end: item.due_date },
                notice:      item.notice_days ?? 0,
                hidden:      false,
                start_time:  item.due_time ?? null,
                end_time:    null,
            });
        }
    }
    // What colours it on the Calendar: a reminder's own category, or the one its
    // kind always wears (user, 2026-12-22). A category deleted since is none.
    const categories = dateNotices?.categories ?? [];
    const byCid  = new Map(categories.map(C_ => [C_.category_cid, C_]));
    const byKind = new Map(categories.filter(C_ => C_.kind).map(C_ => [C_.kind, C_]));
    for (const R_ of rows) {
        R_.snooze   = snoozes.get(R_.subject_cid) ?? null;
        R_.category = (R_.kind === 'todo'  ? byKind.get(CATEGORY_KIND.TODO)
                    :  R_.kind === 'house' ? byKind.get(R_.rule.set_code ? CATEGORY_KIND.HOLIDAY : CATEGORY_KIND.SPECIAL)
                    :  byCid.get(R_.entry.category_cid)) ?? null;
    }
    return rows;
}

/**
 * The notes on ONE day of a holiday or special date this person can see
 * (`dates`, OrganizerContext.dates): `mine`, the one its sheet edits (null
 * until something is typed), and `others`, those shared with them, oldest
 * first. A note is an ordinary reminder tied to the date (migration 5035).
 */
export function houseNotes(dates, special_date_cid, day, user_id) {
    const here = (dates ?? []).filter(E_ => E_.special_date_cid === special_date_cid && E_.start_date === day)
                              .sort((a, b) => Number(a.updated_at) - Number(b.updated_at));
    return {
        mine:   here.find(E_ => E_.owner_user_id === user_id) ?? null,
        others: here.filter(E_ => E_.owner_user_id !== user_id),
    };
}

/**
 * A row's Details, as the entries that hold them, each with something typed:
 * a reminder's own; a holiday's or special date's, yours on that day first,
 * then those shared with you (houseNotes).
 */
export function rowDetails(R_, dates, user_id) {
    const held = R_.kind !== 'house' ? [R_.entry]
        : R_.occ ? (N_ => [N_.mine, ...N_.others])(houseNotes(dates, R_.subject_cid, R_.occ.start, user_id))
        : [];
    return held.filter(E_ => E_?.body?.trim());
}

/**
 * The time a row stands for, { start, end }: its current or next one, or — once
 * it is over — its last (a one-time date's own days). Null when it has none.
 */
export function timeOf(R_) {
    return R_.occ ?? R_.last ?? null;
}

function _startDay(R_) {
    return timeOf(R_)?.start ?? '';
}

function _endDay(R_) {
    return timeOf(R_)?.end ?? '';
}

/**
 * Every day a row covers, first to last, as 'YYYY-MM-DD' — the days the
 * Reminders tab lists it under. Empty when it has no day at all.
 */
export function daysOf(R_) {
    const start = _startDay(R_);
    if (!start) return [];
    const end = _endDay(R_);
    const days = [];
    for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
    return days;
}

// Longer than this between two times, and a year of months can hold neither.
const _YEAR_DAYS = 366;

/**
 * The days a row keeps on the Reminders tab, which widen the months shown. A
 * one-time date's own, and a repeating reminder's last ones once it is over:
 * each stays until it is archived. One that comes round again within the year —
 * a holiday, a weekly reminder — has a time in every window of months, so it
 * widens nothing; rarer than that, its next time must be reached.
 */
export function daysKept(R_) {
    if (R_.kind === 'house') return R_.rule.year == null ? [] : daysOf(R_);
    if (!isRepeating(R_.entry) || !R_.occ) return daysOf(R_);
    return shortestGap(R_.entry) >= _YEAR_DAYS ? daysOf(R_) : [];
}

/**
 * The rows as a stretch of days lists them, `from`..`to` ('YYYY-MM-DD'): a
 * house date or a repeating reminder once for EVERY time it falls there, each
 * with that time's own `occ`, so a passed one stays on its month, faded
 * (user, 2026-12-09) — `occ` on the row itself is only the NEXT time, which
 * is what Coming Up and "in 8 days" need. The time the row stands for (timeOf)
 * keeps the row's key; any other is `key@start`.
 * Every other row is listed as it is.
 */
export function rowsBetween(rows, from, to) {
    const out = [];
    for (const R_ of rows) {
        const times = R_.kind === 'house'     ? houseOccurrencesBetween(R_.rule, from, to)
                    : isRepeating(R_.entry)   ? entryOccurrencesBetween(R_.entry, from, to)
                    : null;
        if (!times) { out.push(R_); continue; }
        const stands = timeOf(R_)?.start;
        for (const occ of times) {
            out.push({
                ...R_,
                key: occ.start === stands ? R_.key : `${R_.key}@${occ.start}`,
                occ,
                ...(R_.kind === 'house'
                    ? { observed: R_.rule.observed_on?.[occ.start.slice(0, 4)] || null } : {}),
            });
        }
    }
    return out;
}

// Soonest first; on one day, all-day dates first, then by time.
export function byOccurrence(a, b) {
    const da = _startDay(a), db = _startDay(b);
    if (da !== db) return da < db ? -1 : 1;
    if ((a.start_time == null) !== (b.start_time == null)) return a.start_time == null ? -1 : 1;
    return (a.start_time ?? '').localeCompare(b.start_time ?? '') || a.name.localeCompare(b.name);
}

/**
 * The rows on Coming Up at `now` ('YYYY-MM-DD HH:MM'; D5, D21), soonest first.
 * A hidden one never is, nor a dismissed one, nor a snoozed one until its time; a due to-do is from
 * its notice day until it is DONE, however overdue.
 */
export function comingUpRows(rows, now) {
    const today = now.slice(0, 10);
    return rows.filter(R_ => !R_.hidden && !activeSnooze(R_, now) && (R_.kind === 'todo'
        ? !R_.done && today >= addDays(R_.occ.start, -Number(R_.notice || 0))
        : isComingUp(R_.occ, R_.notice, today))).sort(byOccurrence);
}

// ── How near a reminder is ──────────────────────────────────────────────────
// A reminder never moves off its month to say it is near; its row is tinted
// instead (user, 2026-11-16), and the words beside it say the same thing, so
// the tint is never the only cue:
//   'soon'  — from midnight the day before until an hour before it starts
//   'due'   — from an hour before it starts until 15 minutes after it ends
//   'ended' — after that
// An all-day reminder has no hour to count from: 'soon' all the day before,
// 'due' through its last day, 'ended' after. A timed one with no end time ends
// when it starts, or — a span of days — at the end of its last day.
// ★ The two margins are not one (user, 2026-11-24): an hour's warning before,
//   15 minutes of "just ended" after — and for a moment with no end time, 15
//   minutes of "now", since at 3:00 it is happening, not over.
//
// Moments are wall-clock text on the server clock, 'YYYY-MM-DD HH:MM', which
// sorts as time does, so every comparison here is a string comparison.
const DUE_BEFORE_MINUTES = 60;
const DUE_AFTER_MINUTES  = 15;

function _at(day, hhmm) { return `${day} ${hhmm}`; }

function _shift(day, hhmm, minutes) {
    const { time, days } = addMinutesToClock(hhmm, minutes);
    return _at(addDays(day, days), time);
}

/** Whole minutes from moment `a` to moment `b` ('YYYY-MM-DD HH:MM', wall clock). */
export function minutesBetween(a, b) {
    const m = at => {
        const [d, hm] = at.split(' ');
        const [y, mo, da] = d.split('-').map(Number);
        const [h, mi]     = hm.split(':').map(Number);
        return Date.UTC(y, mo - 1, da, h, mi) / 60000;
    };
    return m(b) - m(a);
}

// The moments a row's tint or words change.
function _edges(R_) {
    const start = _startDay(R_);
    if (!start) return null;
    const end = _endDay(R_);
    const soonAt = _at(addDays(start, -1), '00:00');
    if (R_.start_time == null) {
        return { soonAt, dueAt: _at(start, '00:00'), startAt: null, endAt: null,
                 endedAt: _at(addDays(end, 1), '00:00') };
    }
    const startAt = _at(start, R_.start_time);
    const endAt   = R_.end_time != null ? _at(end, R_.end_time)
                  : end !== start        ? _at(addDays(end, 1), '00:00')
                  : startAt;
    const [endDay, endTime] = endAt.split(' ');
    return {
        soonAt,
        dueAt:   _shift(start, R_.start_time, -DUE_BEFORE_MINUTES),
        startAt,
        endAt,
        endedAt: _shift(endDay, endTime, DUE_AFTER_MINUTES),
    };
}

// When a due to-do not done is OVERDUE: at its time, or — all day — once its
// day is over.
function _overdueAt(E_) {
    return E_.startAt ?? E_.endedAt;
}

/** 'soon' | 'due' | 'ended' | null — how near a row is at `now` ('YYYY-MM-DD HH:MM'). */
export function reminderPhase(R_, now) {
    const E_ = _edges(R_);
    if (!E_)                return null;
    // A to-do ends when it is done, not when its time passes.
    if (R_.kind === 'todo') {
        if (R_.done)            return 'ended';
        if (now >= E_.dueAt)    return 'due';
        return now >= E_.soonAt ? 'soon' : null;
    }
    if (now >= E_.endedAt)  return 'ended';
    if (now >= E_.dueAt)    return 'due';
    if (now >= E_.soonAt)   return 'soon';
    return null;
}

// ── Snooze ──────────────────────────────────────────────────────────────────
// Putting a line on Coming Up away until later (user, 2026-12-22): one
// person's, on this card only — the date, its notice and the Calendar are as
// they were. A snooze is of one time at one start (migration 5048), so moving
// the reminder brings it back.
//
// Dismiss is a snooze with no time to come back (user, 2026-12-24; migration
// 5054): this time only, so a repeating one's next time is back by itself. It is
// always offered, which is what lets a line starting within the hour, or already
// over, be cleared.
export const SNOOZE_DISMISS = '__dismiss__';

const SNOOZE_HOURS   = [1, 3];
const SNOOZE_DAYS    = [3, 7];
const SNOOZE_EVENING = '18:00';
const SNOOZE_MORNING = '08:00';

/** The start a row is snoozed at: its day, and its time when it has one. */
export function snoozeStart(R_) {
    const start = _startDay(R_);
    return start && R_.start_time != null ? _at(start, R_.start_time) : start;
}

/** The snooze keeping a row off Coming Up at `now` (until_at null: dismissed), or null. */
export function activeSnooze(R_, now) {
    const S_ = R_?.snooze;
    if (!S_ || S_.starts_at !== snoozeStart(R_)) return null;
    return S_.until_at == null || S_.until_at > now ? S_ : null;
}

// The latest moment a row may come back: a snooze must never carry it past the
// thing it is for. Before a timed reminder starts that is its start; once under
// way, or all day, its end. An overdue to-do is waiting on you, not on a time,
// so nothing is too late (null).
function _snoozeLimit(R_, now) {
    const E_ = _edges(R_);
    if (R_.kind === 'todo' && now >= _overdueAt(E_)) return null;
    if (E_.startAt && now < E_.startAt)              return E_.startAt;
    return E_.endAt ?? E_.endedAt;
}

/**
 * The times a row can be snoozed until, as a pick list's rows (`value` a
 * moment), then Dismiss (`value` SNOOZE_DISMISS). Only times before the reminder
 * is due — so for one that starts within the hour, Dismiss alone.
 */
export function snoozeOptions(R_, now, t, settings) {
    if (!_edges(R_)) return [];
    const [today, time] = now.split(' ');
    const limit    = _snoozeLimit(R_, now);
    const clock    = at => formatClock(at.slice(11), settings);
    const options  = SNOOZE_HOURS.map(h => {
        const at = _shift(today, time, h * 60);
        return { value: at, label: lengthText(h * 60, t), detail: clock(at) };
    });
    if (time < SNOOZE_EVENING) {
        const at = _at(today, SNOOZE_EVENING);
        options.push({ value: at, label: t('dates.snooze_evening'), detail: clock(at) });
    }
    const morning = _at(addDays(today, 1), SNOOZE_MORNING);
    options.push({ value: morning, label: t('dates.snooze_morning'), detail: clock(morning) });
    for (const n of SNOOZE_DAYS) {
        const at = _at(addDays(today, n), SNOOZE_MORNING);
        options.push({ value: at, label: n === 7 ? t('dates.snooze_week') : t('dates.snooze_days', { n }),
                       detail: momentText(at, today, settings) });
    }
    return [
        ...options.filter(O_ => limit == null || O_.value < limit),
        { value: SNOOZE_DISMISS, label: t('dates.dismiss'),
          detail: _dismissHint(R_, today, t) },
    ];
}

function _dismissHint(R_, today, t) {
    if (R_.kind !== 'todo') return t('dates.dismiss_hint');
    const back = dismissedUntil(R_, today);
    return back ? t('dates.dismiss_todo_back', { when: formatWallDate(back.slice(0, 10), today) })
                : t('dates.dismiss_todo_hint');
}

/**
 * When a dismissed row is back, as a snooze's `until_at`; null, for good. A
 * reminder's next time is another start, so it is back by itself. ★ A repeating
 * TO-DO stays at the one it is until it is checked off, and dismissed for good
 * it would be off Home for ever: it is back at its next time.
 */
export function dismissedUntil(R_, today) {
    const next = R_.kind === 'todo' ? nextDueDate(R_.item, today) : null;
    return next && _at(next, '00:00');
}

/** A moment in words: "Fri, Dec 25 · 8:00 AM", or the time alone when it is today. */
export function momentText(at, today, settings) {
    const [day, time] = at.split(' ');
    const clock = formatClock(time, settings);
    return day === today ? clock : `${formatWallDate(day, today)} · ${clock}`;
}

// ── Overlaps ────────────────────────────────────────────────────────────────
// Two reminders overlap when both are TIMED and their times cross (user,
// 2026-11-16). An all-day reminder — a birthday, a holiday — is about the day,
// not your time, and never overlaps anything; counting it would flag every
// timed reminder that shares its day, and the flag would stop meaning anything.
// A timed reminder with no end time is a moment: it overlaps whatever is under
// way at that moment, and another at the same moment. Back to back (3–4, 4–5)
// is not an overlap. Once a reminder has ended it overlaps nothing.

// Does moment `x` come before the end of `T_`? A moment's "end" is itself,
// inclusive, so a moment at 3:00 and a meeting from 3:00 overlap.
function _beforeEndOf(x, T_) {
    return T_.endAt > T_.startAt ? x < T_.endAt : x <= T_.startAt;
}

/**
 * Every overlapping pair at `now`: [{ a, b, days }], `a` before `b` in list
 * order (byOccurrence), `days` the days their times cross on ('YYYY-MM-DD',
 * first to last). Asked of EVERY row, so a list can name an overlap with a
 * reminder it is not showing — and of every TIME of a repeating one in the days
 * the list covers (rowsBetween), or a weekly lesson would only ever cross what
 * falls on its next one.
 */
export function overlapPairs(rows, now) {
    const timed = [];
    for (const R_ of rows) {
        // A due to-do's time is a deadline, not time taken up.
        if (R_.start_time == null || R_.kind === 'todo') continue;
        const E_ = _edges(R_);
        if (!E_ || now >= E_.endedAt) continue;
        timed.push({ R_, startAt: E_.startAt, endAt: E_.endAt });
    }
    timed.sort((x, y) => byOccurrence(x.R_, y.R_));
    const pairs = [];
    for (let i = 0; i < timed.length; i++) {
        for (let j = i + 1; j < timed.length; j++) {
            const A_ = timed[i], B_ = timed[j];
            // In order of start, so nothing after this one can cross A_ either.
            if (!_beforeEndOf(B_.startAt, A_)) break;
            if (!_beforeEndOf(A_.startAt, B_)) continue;
            // The crossing runs from the later start to the earlier end; an end
            // at midnight is the end of the day before, not a minute of the next.
            const from = A_.startAt > B_.startAt ? A_.startAt : B_.startAt;
            const ends = [A_, B_].map(T_ => T_.endAt > T_.startAt ? T_.endAt : T_.startAt);
            const to   = ends[0] < ends[1] ? ends[0] : ends[1];
            let last   = to.slice(0, 10);
            if (to > from && to.endsWith(' 00:00')) last = addDays(last, -1);
            const days = [];
            for (let d = from.slice(0, 10); d <= last; d = addDays(d, 1)) days.push(d);
            pairs.push({ a: A_.R_, b: B_.R_, days });
        }
    }
    return pairs;
}

/**
 * Which row carries each overlap warning in ONE list (user, 2026-11-16): the
 * pair's first row that the list shows — the earlier one, the one that
 * overlaps the next. Only when the list does not show the earlier one yet
 * (Coming Up: each reminder arrives on its own notice) does the later one carry
 * it, because it is the only place the warning can be seen.
 * Returns Map of row key → [{ other, days }].
 */
export function overlapNotes(pairs, listed) {
    const shown = new Set(listed.map(R_ => R_.key));
    const out = new Map();
    for (const P_ of pairs) {
        const [carrier, other] = shown.has(P_.a.key) ? [P_.a, P_.b]
                               : shown.has(P_.b.key) ? [P_.b, P_.a]
                               : [null, null];
        if (!carrier) continue;
        if (!out.has(carrier.key)) out.set(carrier.key, []);
        out.get(carrier.key).push({ other, days: P_.days });
    }
    return out;
}

/**
 * The next moment after `now` at which any of `rows` changes tint or words, or
 * comes back from a snooze; or null. A page wakes for it rather than ticking every minute.
 */
export function nextReminderEdge(rows, now) {
    let next = null;
    for (const R_ of rows) {
        const E_ = _edges(R_);
        if (!E_) continue;
        // "starts in 30 minutes" counts down, so in the hour before a start
        // the next change is the next minute.
        const counting = E_.startAt && now >= E_.dueAt && now < E_.startAt;
        const nextMin  = counting ? _shift(now.slice(0, 10), now.slice(11), 1) : null;
        for (const at of [E_.soonAt, E_.dueAt, E_.startAt, E_.endAt, E_.endedAt, nextMin, activeSnooze(R_, now)?.until_at]) {
            if (at && at > now && (next == null || at < next)) next = at;
        }
    }
    return next;
}

/**
 * When a row happens, in words: "Thu, Nov 20, 3:00 – 3:30 PM",
 * "Thu, Nov 20 – Thu, Dec 4", "Sat, Jan 3".
 */
export function whenText(R_, today, settings) {
    const T_ = timeOf(R_) ?? lastOccurrence(R_.entry)
            // An archived one that never ends: its first time.
            ?? { start: R_.entry.start_date, end: R_.entry.end_date ?? R_.entry.start_date };
    return _span(T_.start, T_.end, R_.start_time, R_.end_time, today, settings);
}

/**
 * When a row happens, split the way its line draws it (user, 2026-11-23): its
 * date (`date`, the header — "Thu, Nov 27" or "Thu, Nov 27 – Sat, Nov 29") and
 * its time frame (`frame`, beside the name — "3:00 – 3:30 PM" or "All day").
 * Listed under one of its days on the Reminders tab (`day`), a span's frame
 * says which day that is: "Day 1 of 3 · from 10:00 PM", "Day 2 of 3",
 * "Day 3 of 3 · until 1:00 AM".
 */
export function whenParts(R_, today, settings, t, day = null) {
    const start = _startDay(R_), end = _endDay(R_);
    const t1 = R_.start_time ? formatClock(R_.start_time, settings) : null;
    const t2 = R_.end_time   ? formatClock(R_.end_time, settings)   : null;
    const date = start === end ? formatWallDate(start, today)
                               : `${formatWallDate(start, today)} – ${formatWallDate(end, today)}`;
    const both = !t1 ? t('dates.all_day') : t2 ? `${t1} – ${t2}` : t1;
    if (!day || start === end) return { date, frame: both };
    const frame = [t('dates.day_of', { k: daysBetween(start, day) + 1, n: daysBetween(start, end) + 1 })];
    if (t1 && day === start) frame.push(t('dates.from_time', { time: t1 }));
    if (t2 && day === end)   frame.push(t('dates.until', { when: t2 }));
    return { date, frame: frame.join(' · ') };
}

/**
 * A month as calendar weeks from Sunday (user, 2026-11-17): each week is its
 * seven days ('YYYY-MM-DD', or null outside the month) and the reminders laid
 * across it as bars, one bar per reminder per week — a reminder of several
 * days is ONE unbroken bar across them, starting again on the next week's row.
 * Bars are packed onto lines (`lane`, from 0): the earliest first, a longer
 * one before a shorter on the same day, then in list order, each on the first
 * line it does not cross. `contStart`/`contEnd` say the bar carries on beyond
 * this week (or month) on that side. `rows` is the listed rows, in list order.
 * `marks` place the overlap warning over the two bars whose times cross, in
 * the column of each day they cross (`pairs` from overlapPairs): column `c`,
 * lines `from` to `to`.
 */
export function calendarWeeks(rows, month, pairs = []) {
    const first = `${month}-01`;
    const lead  = weekdayOf(first);
    const slot  = day => lead + daysBetween(first, day);
    const weeks = [];
    for (let d = first, i = lead; d.startsWith(month); d = addDays(d, 1), i++) {
        const w = Math.floor(i / 7);
        if (!weeks[w]) weeks[w] = { days: Array(7).fill(null), bars: [], lanes: 0 };
        weeks[w].days[i % 7] = d;
    }
    rows.forEach((R_, order) => {
        const all = daysOf(R_);
        const runs = new Map();
        for (const d of all) {
            if (!d.startsWith(month)) continue;
            const w = Math.floor(slot(d) / 7);
            const run = runs.get(w);
            if (run) run.last = d; else runs.set(w, { first: d, last: d });
        }
        for (const [w, run] of runs) {
            weeks[w].bars.push({
                R_, order, first: run.first,
                c1: slot(run.first) % 7, c2: slot(run.last) % 7,
                contStart: run.first !== all[0], contEnd: run.last !== all[all.length - 1],
            });
        }
    });
    for (const W_ of weeks) {
        W_.bars.sort((a, b) => a.c1 - b.c1 || (b.c2 - b.c1) - (a.c2 - a.c1) || a.order - b.order);
        const taken = [];   // per line, the last column used
        for (const B_ of W_.bars) {
            let lane = taken.findIndex(c => c < B_.c1);
            if (lane < 0) lane = taken.length;
            taken[lane] = B_.c2;
            B_.lane = lane;
        }
        W_.lanes = taken.length;
        W_.marks = [];
        for (const P_ of pairs) {
            const A_ = W_.bars.find(B_ => B_.R_.key === P_.a.key);
            const B_ = W_.bars.find(B_ => B_.R_.key === P_.b.key);
            if (!A_ || !B_) continue;
            for (const day of P_.days) {
                const c = W_.days.indexOf(day);
                if (c < 0) continue;
                W_.marks.push({ key: `${P_.a.key}|${P_.b.key}|${day}`, c,
                                from: Math.min(A_.lane, B_.lane), to: Math.max(A_.lane, B_.lane) });
            }
        }
    }
    return weeks;
}

/**
 * A reminder's time in one calendar day, short: { start: '3p', end: '3:30p' }.
 * The start only on its first day, the end only when it ends that same day;
 * null for an all-day reminder, a house date, or a later day of a long one.
 */
export function cellTimes(R_, day, settings) {
    if (!R_.start_time || day !== _startDay(R_)) return null;
    return {
        start: formatClockShort(R_.start_time, settings),
        end:   R_.end_time && _endDay(R_) === day ? formatClockShort(R_.end_time, settings) : null,
    };
}

function _span(start, end, start_time, end_time, today, settings) {
    const day1 = formatWallDate(start, today);
    const t1   = start_time ? formatClock(start_time, settings) : null;
    const t2   = end_time   ? formatClock(end_time, settings)   : null;
    if (!end || end === start) {
        if (!t1) return day1;
        return t2 ? `${day1}, ${t1} – ${t2}` : `${day1}, ${t1}`;
    }
    const day2 = formatWallDate(end, today);
    if (!t1) return `${day1} – ${day2}`;
    return `${day1}, ${t1} – ${day2}${t2 ? `, ${t2}` : ''}`;
}

/**
 * How far off a DAY is, for a date line on the Reminders tab (user,
 * 2026-11-23): "today", "tomorrow", "in 8 days"; nothing for a day gone by.
 * The rows under it do not repeat it.
 */
export function dayAwayText(day, today, t) {
    if (day < today)   return '';
    if (day === today) return t('dates.today');
    const n = daysBetween(today, day);
    return n === 1 ? t('dates.tomorrow') : t('dates.in_days', { n });
}

/**
 * How near a row is, in words — the same thing its tint says: "in 8 days",
 * "tomorrow", "today", "starts in 30 minutes", "now", "until Thu, Dec 4",
 * "just ended". Nothing once it has ended: the faded row says that, on the
 * Reminders tab and Coming Up alike (user, 2026-11-24).
 */
export function awayText(R_, now, t, settings) {
    const E_ = _edges(R_);
    if (!E_) return '';
    const todo = R_.kind === 'todo';
    // A to-do ends when it is done; until then, past its time, it is overdue.
    if (todo ? R_.done : now >= E_.endedAt) return '';
    if (todo && now >= _overdueAt(E_)) return t('dates.overdue');
    const today = now.slice(0, 10);
    const start = _startDay(R_);
    if (start > today) return dayAwayText(start, today, t);
    if (E_.startAt && now < E_.startAt) {
        const length = lengthText(minutesBetween(now, E_.startAt), t);
        return now >= E_.dueAt ? t(todo ? 'dates.due_in' : 'dates.starts_in', { length })
                               : t('dates.today');
    }
    // A moment (no end time) is "now" until it has ended, never "just ended".
    if (E_.endAt > E_.startAt && now >= E_.endAt) return t('dates.just_ended');
    if (R_.occ && R_.occ.end > today) return t('dates.until', { when: formatWallDate(R_.occ.end, today) });
    return E_.startAt ? t('dates.happening') : t('dates.today');
}

/**
 * A to-do item's due date in words, for the line under it in its list: "Due
 * Fri, Dec 12 · 3:00 PM", or "Overdue · …" once it is past and not done, then
 * how it repeats and when it was last done — { text, overdue }, or null when it
 * has none.
 */
export function itemDue(item, now, settings, t) {
    if (!item?.due_date) return null;
    const today = now.slice(0, 10);
    const when  = item.due_time
        ? `${formatWallDate(item.due_date, today)} · ${formatClock(item.due_time, settings)}`
        : formatWallDate(item.due_date, today);
    const late  = !item.done && (item.due_time ? now >= `${item.due_date} ${item.due_time}` : today > item.due_date);
    const text  = [t(late ? 'notes.due_overdue' : 'notes.due_on', { when })];
    if (!item.done && isRepeating(item)) {
        text.push(_lowerFirst(repeatText(item, item.repeat_start ?? item.due_date, today, t)));
        if (item.last_done_on) text.push(t('notes.last_done', { when: formatWallDate(item.last_done_on, today, { weekday: false }) }));
    }
    return { text: text.join(' · '), overdue: late };
}

/** A length in words: "45 minutes", "1 hour", "1 hour 30 minutes" (never "1h 30m"). */
export function lengthText(minutes, t) {
    const h = Math.floor(minutes / 60), m = minutes % 60;
    const parts = [];
    if (h) parts.push(h === 1 ? t('dates.len_hour') : t('dates.len_hours', { n: h }));
    if (m || !h) parts.push(m === 1 ? t('dates.len_minute') : t('dates.len_minutes', { n: m }));
    return parts.join(' ');
}

// ── Repeats ─────────────────────────────────────────────────────────────────

function _lowerFirst(s) {
    return s.charAt(0).toLowerCase() + s.slice(1);
}

// "1st", "2nd", "15th" — each language's own ordinal words.
const _ORDINAL = new Intl.PluralRules('en', { type: 'ordinal' });
function _ordinal(n, t) {
    return t(`dates.ord_${_ORDINAL.select(n)}`, { n });
}

/** "Every day", "Every 2 weeks". */
export function everyText(unit, every, t) {
    return t(`dates.every_${unit}`, { count: every });
}

/**
 * The day of the month a monthly repeat falls on, read from its first day:
 * "On the 12th", "On the 2nd Tuesday", "On the last Friday" (REPEAT_MONTH_BY).
 */
export function monthByText(by, day, t) {
    const D_ = parseYmd(day);
    if (!D_) return '';
    const weekday = formatWallWeekday(day, 'long');
    if (by === 'last') return t('dates.month_last', { weekday });
    if (by === 'nth')  return t('dates.month_nth', { nth: _ordinal(Math.ceil(D_.day / 7), t), weekday });
    return t('dates.month_date', { day: _ordinal(D_.day, t), n: D_.day });
}

/**
 * A repeat in words: "Every 2 weeks on Tue, Thu", "Every month on the 2nd
 * Tuesday until Fri, Jun 4", "Never". `start` is its first day.
 */
export function repeatText(E_, start, today, t) {
    const F_ = repeatFields(E_);
    if (!F_.repeat_unit) return t('dates.repeat_never');
    const words  = [everyText(F_.repeat_unit, F_.repeat_every, t)];
    const byDone = E_.repeat_from === 'done';
    if (F_.repeat_unit === 'week' && F_.repeat_weekdays && !byDone) {
        words.push(t('dates.repeat_on', { days: weekdayNames(F_.repeat_weekdays) }));
    }
    if (F_.repeat_unit === 'month' && start && !byDone) {
        words.push(_lowerFirst(monthByText(F_.repeat_month_by, start, t)));
    }
    if (byDone)          words.push(t('dates.repeat_after_done'));
    if (F_.repeat_until) words.push(t('dates.until', { when: formatWallDate(F_.repeat_until, today) }));
    return words.join(' ');
}

// Any Sunday: only the weekdays after it are read.
const _A_SUNDAY = '2026-01-04';

/** Weekday digits (0 = Sunday) as "Tue, Thu". */
export function weekdayNames(digits) {
    return [...digits].map(d => formatWallWeekday(addDays(_A_SUNDAY, Number(d)))).join(', ');
}

// ── Categories ──────────────────────────────────────────────────────────────

/** A category's name: its own, or — one that is always there — its kind's. */
export function categoryName(C_, t) {
    return C_.kind ? t(`dates.cat_kind_${C_.kind}`) : C_.name;
}

/** Categories by name, as every list of them reads. */
export function sortCategories(categories, t) {
    return [...categories].sort((a, b) => categoryName(a, t).localeCompare(categoryName(b, t)));
}

/** The categories among `rows`, each once, by name: the key to a month's bars. */
export function categoriesOf(rows, t) {
    return sortCategories([...new Set(rows.map(R_ => R_.category).filter(Boolean))], t);
}

// ── Show on Coming Up ───────────────────────────────────────────────────────

// The "Don't show" choice, offered for a house date only (only it can be hidden).
export const NOTICE_HIDDEN = '__dont_show__';

/**
 * The Show on Coming Up choices, as a pick list's rows — the one list the
 * reminder sheet and a row's own picker both offer. `canHide` adds Don't show.
 */
export function noticeOptions(t, { canHide = false } = {}) {
    return [
        ...(canHide ? [{ value: NOTICE_HIDDEN, label: t('dates.dont_show') }] : []),
        ...NOTICE_DAYS.map(n => ({ value: n, label: noticeText(n, t) })),
    ];
}

/** A row's choice as its pick list's value: Don't show, or its notice. */
export function rowNoticeValue(R_) {
    return R_.hidden ? NOTICE_HIDDEN : R_.notice;
}

/** A row's Coming Up choice in words: "Don't show" (a house date), or its notice. */
export function rowNoticeText(R_, t) {
    return R_.hidden ? t('dates.dont_show') : noticeText(R_.notice, t);
}

/** A notice in words: "On the day", "1 day before", "14 days before". */
export function noticeText(n, t) {
    if (n == null) return t('dates.notice_none');
    if (Number(n) === 0) return t('dates.notice_on_day');
    return Number(n) === 1 ? t('dates.notice_one') : t('dates.notice_days', { n });
}
