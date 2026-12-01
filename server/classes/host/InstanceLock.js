// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// InstanceLock.js — can a recorded process still be holding a lock?
// ============================================================================
// Two locks keep a second server off what one server owns: the server's own
// PID file, and the matter.js store's matter.lock/matter.pid. Both record a
// process id, and both outlive the process that wrote them whenever it does
// not shut down cleanly, as in a crash, a power cut or a disk cloned while it ran.
//
// ★★ "Something is alive with that id" is NOT "it is held". A Pi boots the same
// way every time, so after a reboot the old id usually names something else:
// otbr-agent (the matter.js store, 2026-11-13), then a THREAD inside
// pipewire-pulse (the server's own lock, prd, 2026-11-16). kill(id, 0)
// succeeds on a thread id, and /proc/<id>/cmdline of a thread reads as its
// owner, so neither tells a server from a stranger. Each time the server
// stayed down until somebody deleted the file by hand.
//
// ONE rule, for both locks: a lock can be held only by a live PROCESS (not
// a thread) running node that is not this one. The server's own file also
// records the boot it was written in, because after a reboot an old id can
// land on an unrelated node process, and a lock from an earlier boot is stale
// whatever its id names now. The matter.js files are the library's, so they
// carry no boot id and get the process rule alone.
//
// Linux only, like the server.
// ============================================================================

import fs   from 'fs';
import path from 'path';
import { log } from '../../../shared/Utils.js';

const _BOOT_ID = '/proc/sys/kernel/random/boot_id';

/**
 * The kernel's id for this boot, new on every boot; null where unreadable.
 *
 * @returns {string|null}
 */
export function bootId() {
    try {
        return fs.readFileSync(_BOOT_ID, 'utf8').trim() || null;
    } catch {
        return null;
    }
}

/**
 * What a recorded id names now: a process or a thread, and the program it
 * belongs to (null for a kernel task). Null when nothing has that id.
 *
 * @param {number} pid
 * @returns {{ is_thread: boolean, program: string|null }|null}
 */
export function processAt(pid) {
    if (!(pid > 0)) return null;
    try {
        const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
        const tgid   = Number(status.match(/^Tgid:\s*(\d+)/m)?.[1]);
        const Args_  = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
        return { is_thread: tgid !== pid, program: Args_[0] ?? null };
    } catch {
        return null;
    }
}

/**
 * Can this id be another server, the one thing that holds a lock?
 *
 * @param {number} pid
 * @returns {boolean}
 */
export function isAnotherServer(pid) {
    if (pid === process.pid) return false;
    const Owner_ = processAt(pid);
    return Boolean(Owner_ && !Owner_.is_thread && Owner_.program
        && path.basename(Owner_.program).startsWith('node'));
}

/**
 * What an id names now, in words, for the log line that clears a lock.
 *
 * @param {number} pid
 * @returns {string}
 */
export function describeProcess(pid) {
    const Owner_ = processAt(pid);
    if (!Owner_) return `process ${pid} is gone`;
    const program = Owner_.program ? path.basename(Owner_.program) : 'a kernel task';
    return Owner_.is_thread ? `${pid} is now a thread of ${program}` : `process ${pid} is now ${program}`;
}

/**
 * Take the server's instance lock, or throw ALREADY_RUNNING when another
 * server holds it. The file holds "<pid> <boot id>"; a file with no boot id
 * (written before 0.8.1, or where /proc gave none) gets the process rule alone.
 *
 * @param {object} app
 * @param {string} pid_file
 */
export function acquireInstanceLock(app, pid_file) {
    const boot_id = bootId();

    if (fs.existsSync(pid_file)) {
        const [pid_text, file_boot_id] = fs.readFileSync(pid_file, 'utf8').trim().split(/\s+/);
        const pid          = parseInt(pid_text, 10);
        const earlier_boot = Boolean(boot_id && file_boot_id && file_boot_id !== boot_id);

        if (!earlier_boot && isAnotherServer(pid)) {
            // Tagged so main() can exit with a code the supervisor won't
            // retry (EX_UNAVAILABLE). A bare Error made this read as a crash.
            const err = new Error(`Server is already running (PID ${pid}). Exiting.`);
            err.code  = 'ALREADY_RUNNING';
            throw err;
        }

        log(app, 'WARN', 'Server', earlier_boot
            ? `Removing stale PID file (written before the last reboot, PID ${pid})`
            : `Removing stale PID file (${describeProcess(pid)})`);
    }

    fs.writeFileSync(pid_file, boot_id ? `${process.pid} ${boot_id}` : String(process.pid), 'utf8');
    log(app, 'INFO', 'Server', `Instance lock acquired (PID ${process.pid})`);
}

/**
 * Give the server's instance lock back: only a file naming this process, so a
 * server that never took the lock cannot delete one another server holds.
 *
 * @param {object} app
 * @param {string} pid_file
 */
export function releaseInstanceLock(app, pid_file) {
    try {
        const [pid_text] = fs.readFileSync(pid_file, 'utf8').trim().split(/\s+/);
        if (parseInt(pid_text, 10) === process.pid) fs.rmSync(pid_file, { force: true });
    } catch (error) {
        if (error.code === 'ENOENT') return;
        log(app, 'WARN', 'Server', `Could not remove PID file: ${error.message}`);
    }
}
