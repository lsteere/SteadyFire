// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// runReport.js
// ============================================================================
// The problems a run reported, as one block of text for the toast, or null
// when nothing went wrong.
//
// routine.run, mode.set and mode.clear each answer with a
// `run_report` (server: RunReport.newRunReport). Each problem is an entry whose
// `text` already names devices, never cids; the rest of the entry is what the
// server's notice reads, and none of it is for display — except `running_cid`,
// which marks a run skipped because another is still going, and is what the
// toast's Stop button (stopOffer) stops.
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';

/**
 * @param {{run_report?: {problems?: Array<{text: string}>}}|null|undefined} result - a command reply
 * @returns {string|null}
 */
export function runProblems(result) {
    const problems = result?.run_report?.problems ?? [];
    return problems.length > 0 ? problems.map(P_ => P_.text).join('\n') : null;
}

/**
 * Stop a routine's running chain (routine.stop) and say how that went. ONE
 * copy for the skip toast's button and the routine page's strip.
 *
 * @param {string} routine_cid
 * @param {{send: Function, t: Function, showToast: Function}} deps
 * @returns {Promise<boolean>} true when the server answered
 */
export async function stopRun(routine_cid, { send, t, showToast }) {
    try {
        const { stopped } = await send(COMMANDS.ROUTINE_STOP, { routine_cid });
        showToast?.(t(stopped ? 'routines.run_stopped' : 'routines.run_not_running'));
        return true;
    } catch (err) {
        showToast?.(t('common.error', { error: err.message }));
        return false;
    }
}

/**
 * The toast's Stop button for a run skipped because another is still going,
 * or null when the report has no such run — so the Run button and the mode
 * bar offer the same Stop.
 *
 * @param {object|null|undefined} result - a command reply carrying run_report
 * @param {{send: Function, t: Function, showToast: Function}} deps
 * @returns {{label: string, danger: boolean, onPress: Function}|null}
 */
export function stopOffer(result, deps) {
    const problems    = result?.run_report?.problems ?? [];
    const routine_cid = problems.find(P_ => P_.running_cid)?.running_cid;
    if (!routine_cid) return null;
    return { label: deps.t('routines.stop_run'), danger: true, onPress: () => stopRun(routine_cid, deps) };
}
