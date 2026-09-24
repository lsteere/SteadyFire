// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// runReport.js
// ============================================================================
// The problems a run reported, as one block of text for the toast, or null
// when nothing went wrong.
//
// routine.run, routine.dryRun, mode.set and mode.clear each answer with a
// `run_report` (server: Routine.newRunReport). The sentences arrive already
// naming devices, never cids, one per line.
// ============================================================================

/**
 * @param {{run_report?: {problems?: string[]}}|null|undefined} result - a command reply
 * @returns {string|null}
 */
export function runProblems(result) {
    const problems = result?.run_report?.problems ?? [];
    return problems.length > 0 ? problems.join('\n') : null;
}
