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
    entryOccurrence, houseOccurrence, isComingUp, daysBetween,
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

// Soonest first; on one day, all-day dates first, then by time.
export function byOccurrence(a, b) {
    if (a.occ.start !== b.occ.start) return a.occ.start < b.occ.start ? -1 : 1;
    if ((a.start_time == null) !== (b.start_time == null)) return a.start_time == null ? -1 : 1;
    return (a.start_time ?? '').localeCompare(b.start_time ?? '') || a.name.localeCompare(b.name);
}

/** The rows on Coming Up today (D5, D21), soonest first. */
export function comingUpRows(rows, today) {
    return rows.filter(R_ => isComingUp(R_.occ, R_.notice, today)).sort(byOccurrence);
}

/** Is this row's occurrence already under way? */
export function inProgress(R_, today) {
    return !!R_.occ && R_.occ.start <= today;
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

/** How far off a row is, in words: "today", "tomorrow", "in 8 days", "until Thu, Dec 4". */
export function awayText(R_, today, t) {
    if (!R_.occ) return '';
    if (R_.occ.start > today) {
        const n = daysBetween(today, R_.occ.start);
        return n === 1 ? t('dates.tomorrow') : t('dates.in_days', { n });
    }
    if (R_.occ.end > today) return t('dates.until', { when: formatWallDate(R_.occ.end, today) });
    return t('dates.today');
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
