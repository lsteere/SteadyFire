// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CurveMath.js
// ============================================================================
// Pure row math for a "value that follows the clock" — a time-curve. The
// reusable curve entity + cache live in managers/Curve.js (App.Curve); this is
// just the resolver it builds on, kept separate so the math has no dependencies
// beyond App.Sun.
//
// A curve's rows are: [ { from: <TimeSpec>, value: <number> }, ... ] where
// `from` is the TimeSpec vocabulary App.Sun understands (fixed "HH:MM" /
// sunrise / sunset ± offset).
//
// Evaluating = pick the value of the row whose time is the latest at or before
// "now". Before the day's first row, the last row of the day carries over (the
// overnight value). Rows whose time can't be resolved (e.g. sunrise/sunset with
// no home location) are skipped.
// ============================================================================

/**
 * Resolve a curve's rows to the value active at `at`.
 *
 * @param {Array<{from: object, value: *}>} rows  - the curve's rows
 * @param {object} sun                            - App.Sun (resolveSpecToDate)
 * @param {Date}   [at]                           - the moment to evaluate
 * @returns {*} the active row's value, or undefined when none resolve
 */
export function evaluateCurveRows(rows, sun, at = new Date()) {
    const resolved = [];
    for (const row of (rows || [])) {
        const time = sun?.resolveSpecToDate?.(row.from, at);
        if (time) resolved.push({ at: time, value: row.value });
    }
    if (resolved.length === 0) return undefined;

    resolved.sort((a, b) => a.at - b.at);
    // Latest row at or before now; if now precedes them all, the last row of the
    // day has been in effect since yesterday (overnight wrap).
    let active = resolved[resolved.length - 1];
    for (const r of resolved) {
        if (r.at <= at) active = r;
    }
    return active.value;
}
