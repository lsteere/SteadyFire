// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// dates.js
// ============================================================================
// The Organizer's dates as rows to draw (design/Dates_Design.md §4–§5): a
// person's own dates, dates shared with them, and the house dates they chose,
// each at its current or next occurrence with the notice that applies to THIS
// person. Coming Up on Home and the Dates tab draw from the same rows, so the
// two can never disagree about what is coming up.
//
// Which day a date falls on is shared/DateRules.js — the server's save check
// and Calendar read the same rule. This file only gathers and words.
// ============================================================================

import {
    entryOccurrence, houseOccurrence, isComingUp, daysBetween, addDays, addMinutesToClock,
} from '../../../shared/DateRules.js';
import { formatClock, formatWallDate } from './display.js';

/**
 * Every date this person sees, as rows.
 *
 * @param {object}   args
 * @param {object[]} args.dates    visible date entries (OrganizerContext.dates)
 * @param {{notices:object[], house:object[]}} args.dateNotices
 * @param {string}   args.user_id
 * @param {string}   args.today    'YYYY-MM-DD' on the house clock
 * @returns {object[]} rows: { key, kind: 'own'|'shared'|'house', subject_cid,
 *          name, entry?, rule?, occ, notice, start_time, end_time }
 */
export function dateRows({ dates, dateNotices, user_id, today }) {
    const mine = new Map((dateNotices?.notices ?? []).map(N_ => [N_.subject_cid, N_.notice_days]));
    const rows = [];
    for (const entry of dates ?? []) {
        const own = entry.owner_user_id === user_id;
        rows.push({
            key:         entry.entry_id,
            kind:        own ? 'own' : 'shared',
            subject_cid: entry.entry_id,
            name:        entry.title || '',
            entry,
            occ:         entryOccurrence(entry, today),
            // D10: the creator's notice, unless this person set their own.
            notice:      own ? entry.notice_days : (mine.get(entry.entry_id) ?? entry.notice_days),
            start_time:  entry.start_time ?? null,
            end_time:    entry.end_time ?? null,
        });
    }
    // A house date is on this person's list only while they have a notice for
    // it (D9) — choosing it is setting one.
    for (const rule of dateNotices?.house ?? []) {
        const notice = mine.get(rule.special_date_cid);
        if (notice == null) continue;
        rows.push({
            key:         rule.special_date_cid,
            kind:        'house',
            subject_cid: rule.special_date_cid,
            name:        rule.name,
            rule,
            occ:         houseOccurrence(rule, today),
            notice,
            start_time:  null,
            end_time:    null,
        });
    }
    return rows;
}

// The day a row is listed under: its current or next occurrence, or — for a
// one-time date that has ended — its own first day.
function _startDay(R_) {
    return R_.occ?.start ?? R_.entry?.start_date ?? '';
}

// Soonest first; on one day, all-day dates first, then by time.
export function byOccurrence(a, b) {
    const da = _startDay(a), db = _startDay(b);
    if (da !== db) return da < db ? -1 : 1;
    if ((a.start_time == null) !== (b.start_time == null)) return a.start_time == null ? -1 : 1;
    return (a.start_time ?? '').localeCompare(b.start_time ?? '') || a.name.localeCompare(b.name);
}

/** The rows on Coming Up today (D5, D21), soonest first. */
export function comingUpRows(rows, today) {
    return rows.filter(R_ => isComingUp(R_.occ, R_.notice, today)).sort(byOccurrence);
}

// ── How near a reminder is ──────────────────────────────────────────────────
// A reminder never moves off its month to say it is near; its row is tinted
// instead (user, 2026-11-16), and the words beside it say the same thing, so
// the tint is never the only cue:
//   'soon'  — from midnight the day before until an hour before it starts
//   'due'   — from an hour before it starts until an hour after it ends
//   'ended' — after that
// An all-day reminder has no hour to count from: 'soon' all the day before,
// 'due' through its last day, 'ended' after. A timed one with no end time ends
// when it starts, or — a span of days — at the end of its last day.
//
// Moments are wall-clock text on the house clock, 'YYYY-MM-DD HH:MM', which
// sorts as time does, so every comparison here is a string comparison.
const DUE_MARGIN_MINUTES = 60;

function _at(day, hhmm) { return `${day} ${hhmm}`; }

function _shift(day, hhmm, minutes) {
    const { time, days } = addMinutesToClock(hhmm, minutes);
    return _at(addDays(day, days), time);
}

// The moments a row's tint or words change.
function _edges(R_) {
    const start = _startDay(R_);
    if (!start) return null;
    const end = R_.occ?.end ?? R_.entry?.end_date ?? start;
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
        dueAt:   _shift(start, R_.start_time, -DUE_MARGIN_MINUTES),
        startAt,
        endAt,
        endedAt: _shift(endDay, endTime, DUE_MARGIN_MINUTES),
    };
}

/** 'soon' | 'due' | 'ended' | null — how near a row is at `now` ('YYYY-MM-DD HH:MM'). */
export function reminderPhase(R_, now) {
    const E_ = _edges(R_);
    if (!E_)                return null;
    if (now >= E_.endedAt)  return 'ended';
    if (now >= E_.dueAt)    return 'due';
    if (now >= E_.soonAt)   return 'soon';
    return null;
}

/**
 * The next moment after `now` at which any of `rows` changes tint or words,
 * or null. A page wakes for it rather than ticking every minute.
 */
export function nextReminderEdge(rows, now) {
    let next = null;
    for (const R_ of rows) {
        const E_ = _edges(R_);
        if (!E_) continue;
        for (const at of [E_.soonAt, E_.dueAt, E_.startAt, E_.endAt, E_.endedAt]) {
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
    if (!R_.occ) {
        // A one-time date that has ended: its own stored days.
        const E_ = R_.entry ?? {};
        return _span(E_.start_date, E_.end_date ?? E_.start_date, R_.start_time, R_.end_time, today, settings);
    }
    return _span(R_.occ.start, R_.occ.end, R_.start_time, R_.end_time, today, settings);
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
 * How near a row is, in words — the same thing its tint says: "in 8 days",
 * "tomorrow", "today", "starts at 3:00 PM", "now", "until Thu, Dec 4",
 * "just ended", "ended".
 */
export function awayText(R_, now, t, settings) {
    const E_ = _edges(R_);
    if (!E_) return '';
    if (now >= E_.endedAt) return t('dates.ended');
    const today = now.slice(0, 10);
    const start = _startDay(R_);
    if (start > today) {
        const n = daysBetween(today, start);
        return n === 1 ? t('dates.tomorrow') : t('dates.in_days', { n });
    }
    if (E_.startAt && now < E_.startAt) {
        return now >= E_.dueAt ? t('dates.starts_at', { time: formatClock(R_.start_time, settings) })
                               : t('dates.today');
    }
    if (E_.endAt && now >= E_.endAt) return t('dates.just_ended');
    if (R_.occ && R_.occ.end > today) return t('dates.until', { when: formatWallDate(R_.occ.end, today) });
    return E_.startAt ? t('dates.happening') : t('dates.today');
}

/** A length in words: "45 minutes", "1 hour", "1 hour 30 minutes" (never "1h 30m"). */
export function lengthText(minutes, t) {
    const h = Math.floor(minutes / 60), m = minutes % 60;
    const parts = [];
    if (h) parts.push(h === 1 ? t('dates.len_hour') : t('dates.len_hours', { n: h }));
    if (m || !h) parts.push(m === 1 ? t('dates.len_minute') : t('dates.len_minutes', { n: m }));
    return parts.join(' ');
}

/** A notice in words: "On the day", "1 day before", "14 days before". */
export function noticeText(n, t) {
    if (n == null) return t('dates.notice_none');
    if (Number(n) === 0) return t('dates.notice_on_day');
    return Number(n) === 1 ? t('dates.notice_one') : t('dates.notice_days', { n });
}
