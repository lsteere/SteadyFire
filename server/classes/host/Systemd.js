// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SYSTEMD — reading facts back out of the units we install
// ============================================================================
// Deployment questions with systemd answers, asked the same way every time.
// Nothing here knows which units exist or what their settings mean; callers
// name the unit and interpret the value. That is what keeps this out of the
// protocol adapters' way while still being one implementation.
//
// ★ `systemctl show` rather than grepping a unit file, everywhere. It is
// systemd's own parse, so drop-ins, overrides and defaults are already folded
// in — a grep sees only the file it was pointed at, which is how the BLE
// adapter ended up written to a path nothing read.
//
// ⚠ Kept free of third-party imports on purpose: the release gate runs the test
// suite in a staging tree with NO node_modules, so anything a test needs to
// import must resolve against the standard library alone. This module exists
// precisely because the parse below started life in MatterAdapter.js, whose `ws`
// import made it untestable there.
// ============================================================================

import { exec }      from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * One property of one unit, as systemd reports it, or null if it cannot be read.
 *
 * null covers every "we could not look" case — no systemctl, no such unit, a
 * timeout — and never means "the property is empty". Callers decide what an
 * absent answer implies; this refuses to guess for them.
 */
export async function unitProperty(unit, property, { timeout_ms = 4000 } = {}) {
    try {
        const { stdout } = await execAsync(
            `systemctl show ${unit} -p ${property} --value`, { timeout: timeout_ms });
        return stdout;
    } catch {
        return null;
    }
}

/**
 * Whether this machine says its clock is synced: true, false, or null if it
 * cannot say (no timedatectl, a timeout).
 */
export async function clockSynced({ timeout_ms = 4000 } = {}) {
    try {
        const { stdout } = await execAsync('timedatectl show -p NTPSynchronized --value', { timeout: timeout_ms });
        const answer = stdout.trim();
        return answer === 'yes' ? true : answer === 'no' ? false : null;
    } catch {
        return null;
    }
}

/**
 * The main PID of a unit, or null when it is not running / not readable.
 *
 * systemd reports 0 for a stopped unit, which is not a pid — collapsing that to
 * null keeps "no process to ask" distinct from any answer about the process.
 */
export function parseMainPid(stdout) {
    const pid = parseInt(String(stdout ?? '').trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
}

// ----------------------------------------------------------------------------
// A oneshot unit this server started, followed to the answer its script writes
// ----------------------------------------------------------------------------

// systemd's ActiveState values that mean the unit is not running. Anything
// else it says means it is.
const _STOPPED_STATES = new Set(['inactive', 'failed']);

// Each unit's own TimeoutStartSec is 3 hours; past that it has been stopped.
const _RUN_POLL_MS     = 10_000;
const _RUN_GRACE_MS    = 2 * 60_000;
const _RUN_MAX_MS      = 3 * 60 * 60_000 + 10 * 60_000;

const _sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Wait for a unit's script to answer: OS updates and the border router install.
 *
 * Polls the answer, and between answers the unit's ActiveState. Ends with the
 * answer, or with why there is none: the unit stopped without one, or never
 * started within the grace, or the run outlasted max_ms.
 *
 * ★ AN UNREAD STATE IS NOT A STOPPED ONE. unitState answers null when it cannot
 * look (a timeout, mostly), and that is asked again next time, never taken as
 * "stopped". On a Pi 3 one `systemctl show` past its 4 s, while apt was writing
 * packages, recorded a border router install as failed 8 minutes into a build
 * that went on to finish (tst, 2026-12-09). Only systemd SAYING the unit is not
 * running ends the wait; max_ms is the backstop.
 *
 * @param {object}   o
 * @param {() => Promise<string|null>} o.unitState   ActiveState, or null if unread
 * @param {() => Promise<object|null>} o.readAnswer  what the script last wrote
 * @param {(Answer_: object|null) => boolean} o.isAnswer  the answer to THIS run
 * @param {number}   o.asked_ms   when the run was asked for
 * @param {boolean}  o.resumed    picked back up, so it was already seen running
 * @param {number}   [o.poll_ms]
 * @param {number}   [o.grace_ms]  a unit asked to start and never seen running by then never started
 * @param {number}   [o.max_ms]
 * @returns {Promise<{ answer: object } | { ended: 'no_result' | 'timeout' }>}
 */
export async function followUnitRun({ unitState, readAnswer, isAnswer, asked_ms, resumed,
                                       poll_ms = _RUN_POLL_MS, grace_ms = _RUN_GRACE_MS,
                                       max_ms = _RUN_MAX_MS }) {
    let seen_running = resumed;
    while (Date.now() - asked_ms < max_ms) {
        const Answer_ = await readAnswer();
        if (isAnswer(Answer_)) return { answer: Answer_ };

        const state = await unitState();
        if (state !== null && !_STOPPED_STATES.has(state)) {
            seen_running = true;
        } else if (state !== null && (seen_running || Date.now() - asked_ms > grace_ms)) {
            // Stopped (or never started): one last look for its answer.
            const Last_ = await readAnswer();
            if (isAnswer(Last_)) return { answer: Last_ };
            return { ended: 'no_result' };
        }
        await _sleep(poll_ms);
    }
    return { ended: 'timeout' };
}
