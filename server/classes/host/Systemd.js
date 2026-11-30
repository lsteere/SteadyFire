// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SYSTEMD — reading facts back out of the units we install, and the heartbeat
// ============================================================================
// Deployment questions with systemd answers, asked the same way every time,
// and the one thing the server tells systemd: that it is still alive.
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

import { exec, execFile } from 'child_process';
import { promisify }       from 'util';
import { log }             from '../../../shared/Utils.js';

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

/**
 * Send systemd's watchdog heartbeat from the main thread for as long as the
 * process lives. A no-op unless the unit asks for one (WatchdogSec= sets
 * WATCHDOG_USEC), so a bare `node Server.js` and an older unit are untouched.
 *
 * ★ The heartbeat is a TIMER ON THE MAIN THREAD, and that is the whole point:
 * a main thread that is stuck cannot fire it, so the beats stop and systemd
 * restarts the server. A heartbeat from a worker or a native thread would
 * keep a hung server looking alive.
 *
 * ★ `systemd-notify`, not a socket of our own: the notify socket is a unix
 * DATAGRAM socket, which Node cannot open without a native addon. Without
 * --no-block it waits until systemd has taken the message, which is what lets
 * systemd tell which unit sent it after it exits (the unit's NotifyAccess=all).
 * One short child process every 30 seconds.
 *
 * ★★ NO OTHER CHILD MAY SEE NOTIFY_SOCKET, so it is taken out of the process
 * environment here, first thing, and handed to systemd-notify alone.
 * NotifyAccess=all makes systemd believe ANY process in the unit, and
 * `bluetoothctl` (BlueZ's shell) sends STOPPING=1 as it exits whenever it finds
 * the socket. The health check runs `bluetoothctl show`, so on prd
 * (2026-11-29, v0.11.0) systemd took every health check for the server saying
 * it was stopping, waited 90 seconds for an exit that never came, and killed it
 * — a restart every two and a half minutes. Done even when there is no
 * watchdog, since no child of ours has any business with the socket.
 *
 * @param {object} app
 */
export function startWatchdog(app) {
    const notify_socket = process.env.NOTIFY_SOCKET;
    const usec          = Number(process.env.WATCHDOG_USEC);
    const pid           = Number(process.env.WATCHDOG_PID);
    delete process.env.NOTIFY_SOCKET;
    delete process.env.WATCHDOG_USEC;
    delete process.env.WATCHDOG_PID;

    if (!notify_socket || !(usec > 0)) return;
    // WATCHDOG_PID names the process systemd meant.
    if (pid > 0 && pid !== process.pid) return;

    const interval_ms = Math.max(1000, Math.floor(usec / 1000 / 4));
    const Options_    = { timeout: interval_ms, env: { ...process.env, NOTIFY_SOCKET: notify_socket } };
    let warned = false;
    const beat = () => execFile('systemd-notify', ['WATCHDOG=1'], Options_, error => {
        // Once: a beat that fails every time is one fault, and the restart that
        // follows when they all fail is what the log line explains.
        if (!error || warned) return;
        warned = true;
        log(app, 'WARN', 'Systemd', `Watchdog heartbeat failed: ${error.message}`);
    });

    beat();
    setInterval(beat, interval_ms).unref();
    log(app, 'INFO', 'Systemd', `Watchdog heartbeat every ${Math.round(interval_ms / 1000)}s (systemd restarts the server after ${Math.round(usec / 1e6)}s without one)`);
}
