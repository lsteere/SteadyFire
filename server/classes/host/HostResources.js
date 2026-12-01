// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// HostResources.js — this machine's RAM, disk, temperatures and fans
// ============================================================================
// Read ONCE per health check by HealthMonitor, which judges them (the memory,
// disk and temperature subsystems) and ships the figures on those same rows.
// The System card draws the figures from there, so the numbers on screen and
// the notice that fired for them can never disagree.
//
// ★ Generic Linux, never Pi-specific: os (which reads /proc), statfs, and the
// kernel's hwmon class, which every mainstream Linux exposes. A machine with
// no temperature sensor reports none, and its subsystem reads not_configured.
//
// Bytes and °C on the wire; the client formats them.
// ============================================================================

import os   from 'os';
import path from 'path';
import { promises as fsp, statfsSync } from 'fs';

const _HWMON = '/sys/class/hwmon';

/**
 * @param {object} app
 * @returns {Promise<{memory: object, disk: object|null,
 *                    temperatures: Array<object>, fans: Array<object>}>}
 */
export async function readHostResources(app) {
    const { temperatures, fans } = await _readHwmon();
    return { memory: _memory(), disk: _disk(app), temperatures, fans };
}

// ★ RAM "available" is os.freemem(), which on Linux is MemAvailable — what the
// kernel can hand out without swapping, page cache included. Used is
// total − available. MemFree would read a healthy Pi as nearly full, because
// Linux spends idle RAM on cache.
function _memory() {
    const total     = os.totalmem();
    const available = os.freemem();
    return { total, used: total - available, available };
}

// ★ Disk is the filesystem holding the DATABASE FILE — the one whose filling up
// actually breaks the server — falling back to the working directory when the
// database is not a local file (Postgres). The figures match `df`: available
// is what this process may write, so used + available is short of total by
// the blocks reserved for root. That gap is df's too.
function _disk(app) {
    const dbPath = app.Database?.config?.path;
    try {
        const s = statfsSync(dbPath ? path.dirname(dbPath) : process.cwd());
        return {
            total:     s.blocks * s.bsize,
            used:      (s.blocks - s.bfree) * s.bsize,
            available: s.bavail * s.bsize,
        };
    } catch {
        return null;   // unreadable — the card says so rather than showing zeros
    }
}

// One temperature per hwmon CHIP — its lowest-numbered channel, which is the
// chip's own summary where it has several (an NVMe's "Composite", a desktop
// CPU's package). Every core of a CPU would be a line per core saying the same
// thing. `max_c` is the chip's own stated limit, when it states one; the
// judge falls back to the server's setting for the rest.
//
// `key` is the hwmon directory: unique on this boot even when two chips share
// a driver name (two NVMe drives), which is all an in-memory key needs.
async function _readHwmon() {
    const temperatures = [];
    const fans = [];
    let dirs = [];
    try { dirs = await fsp.readdir(_HWMON); } catch { return { temperatures, fans }; }
    dirs.sort((a, b) => _index(a) - _index(b));

    for (const dir of dirs) {
        const base  = path.join(_HWMON, dir);
        const name  = (await _readText(path.join(base, 'name'))) ?? dir;
        let files = [];
        try { files = await fsp.readdir(base); } catch { continue; }

        const channels = files.map(f => /^temp(\d+)_input$/.exec(f)?.[1]).filter(Boolean).map(Number).sort((a, b) => a - b);
        for (const n of channels) {
            const milli = await _readNumber(path.join(base, `temp${n}_input`));
            if (milli == null) continue;
            const max = await _readNumber(path.join(base, `temp${n}_max`));
            temperatures.push({ key: dir, name, celsius: milli / 1000, max_c: max > 0 ? max / 1000 : null });
            break;
        }

        for (const f of files) {
            const n = /^fan(\d+)_input$/.exec(f)?.[1];
            if (!n) continue;
            const rpm = await _readNumber(path.join(base, f));
            if (rpm != null) fans.push({ key: `${dir}.fan${n}`, name, rpm });
        }
    }
    return { temperatures, fans };
}

function _index(dir) {
    return Number(/(\d+)$/.exec(dir)?.[1] ?? 0);
}

async function _readText(file) {
    try { return (await fsp.readFile(file, 'utf8')).trim(); } catch { return null; }
}

// Some channels list a file that errors on read (an NVMe's second sensor's
// max does here), so a read failure is "absent", never a crash.
async function _readNumber(file) {
    const text = await _readText(file);
    const n = Number(text);
    return text !== null && text !== '' && Number.isFinite(n) ? n : null;
}
