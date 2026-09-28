// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// runReport.js
// ============================================================================
// The problems a run reported, as one block of text for the toast, or null
// when nothing went wrong.
//
// routine.run, routine.dryRun, mode.set and mode.clear each answer with a
// `run_report` (server: RunReport.newRunReport). Each problem is an entry whose
// `text` already names devices, never cids; the rest of the entry is what the
// server's notice reads, and none of it is for display.
// ============================================================================

/**
 * @param {{run_report?: {problems?: Array<{text: string}>}}|null|undefined} result - a command reply
 * @returns {string|null}
 */
export function runProblems(result) {
    const problems = result?.run_report?.problems ?? [];
    return problems.length > 0 ? problems.map(P_ => P_.text).join('\n') : null;
}
