// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DAY — walking the calendar, once
// ============================================================================
// The two date operations every clock-driven engine needs, and that all three
// of them had written out privately: which midnight a moment belongs to, and
// the same wall-clock time N days later.
//
// ★★ WHY A SHARED FILE FOR SIX LINES. Because they had already drifted. The
// lookahead constant beside them was 366 in two engines and 370 in the third,
// and the two _addDays implementations disagreed about whether time-of-day
// survives — which is not a style difference, it is the difference between an
// overnight Allow window ending at 23:00 tomorrow and ending at midnight.
//
// ⚠ addDays KEEPS THE TIME OF DAY, and must. ScheduleAllow calls it on a
// resolved sunset to push an overnight window's end past midnight; the engines
// call it on a value that is already midnight, where the two behaviours are
// identical. So the preserving version is correct for all six call sites and
// the zeroing one was correct for four — which is exactly the kind of thing
// nobody notices while the copies are separate.
//
// ★ These are LOCAL-time operations, deliberately: they walk the calendar the
// house lives on. The process zone is a server setting applied at boot
// (Config.applyTimezone), so "the same clock time tomorrow" means what the
// user means by it, DST transitions included — new Date(y, m, d + n, h, …)
// re-resolves the offset for the target day rather than adding 24 hours.
// ============================================================================

/** Midnight at the start of the calendar day `d` falls on, in local time. */
export function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * The same wall-clock time, `n` calendar days later (or earlier, if negative).
 *
 * Not "plus n × 24 hours": the date parts are re-composed, so a day that is 23
 * or 25 hours long still advances by exactly one day at the same clock reading.
 */
export function addDays(d, n) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n,
                    d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}

/**
 * How far ahead an engine will scan for the next occurrence.
 *
 * A full year plus slack, because the rarest thing either substrate can express
 * recurs annually — a holiday-anchored Do, a birthday, an Allow segment on a
 * fixed date. Below 366 an annual occurrence can be missed entirely depending
 * on where in the year the scan starts, which reads as a schedule that simply
 * never fires. It was 366 in two engines and 370 in a third for no reason
 * either of them recorded.
 */
export const LOOKAHEAD_DAYS = 370;

/**
 * A fire instant as a bare wall clock ("21:30"), for log lines and the event
 * log's schedule label.
 *
 * Deliberately not a display formatter: it never asks whether the reader wants
 * 12- or 24-hour, because nobody is reading it as a preference — it is a
 * machine-side stamp, and the user-facing formatting lives in the client
 * (client/src/parts/_timeSpec.js). Two engines each had this five-line body.
 */
export function clockLabel(date) {
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

/**
 * An instant as a local-clock log stamp: `2026-09-20 01:02:05.479`.
 *
 * ★ LOCAL, not UTC, and that is the point. The console line used to carry
 * `toISOString()` while journald stamped the same line in the process zone, so
 * one log line reported one instant twice, five hours apart. Migration 2087
 * settled that question for the house — one clock — and the console was the
 * last surface still answering it differently.
 *
 * Storage is unaffected: `system_log.timestamp` keeps the full ISO instant,
 * because a stored instant is rendered on the reader's clock by the client.
 * This is the rendering, not the record.
 *
 * ★ The shape deliberately matches matterjs-server's own stamp, so the two
 * services on the box can be read side by side without converting either.
 */
export function logStamp(date) {
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} `
         + `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
         + `.${p(date.getMilliseconds(), 3)}`;
}
