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
