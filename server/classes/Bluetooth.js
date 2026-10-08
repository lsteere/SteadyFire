// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BLUETOOTH — what radios this HOST has, and whether one is on
// ============================================================================
// The host half of Bluetooth, and only the host half. Nothing here knows what
// BLE is FOR: no matterjs-server, no capabilities, no commissioning. Those are
// a protocol adapter's deployment details and live in Matter.js.
//
// ★ That line is the point of the file. "Bluetooth" was one status covering two
// different owners — the Pi's radio and Matter's ability to use it — so a
// perfectly healthy controller reported red because a middleware detail was
// wrong, under a heading that said Bluetooth and meant Matter. Splitting the
// question needs somewhere for the host half to live.
//
// Two callers, one answer: the System Settings adapter picker and HealthMonitor.
// They used to ask separately, which is how a configured adapter could go on
// pointing at a radio that had been unplugged.
// ============================================================================

import { exec }      from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Parse `hciconfig` output into one entry per controller.
 *
 * ⚠ `hci_id` is the NUMBER out of the name, never the position in this array.
 * The picker used to send the array index, and the two agree only while the
 * numbering is 0-based and contiguous. A host whose only controller is `hci1`
 * (ordinary after a dongle is re-enumerated) would be told to use adapter 0,
 * which is exactly the silent failure this whole area exists to remove: an id
 * matterjs-server accepts and cannot scan with.
 */
export function parseHciAdapters(stdout) {
    const adapters = [];

    for (const block of String(stdout ?? '').split(/(?=^hci\d+:)/m).filter(Boolean)) {
        const name_match    = block.match(/^hci(\d+):/m);
        const bus_match     = block.match(/Bus:\s+(\w+)/);
        const address_match = block.match(/BD Address:\s+([0-9A-Fa-f:]+)/);
        if (!name_match) continue;

        adapters.push({
            name:    `hci${name_match[1]}`,
            hci_id:  parseInt(name_match[1], 10),
            bus:     bus_match?.[1]     ?? 'Unknown',
            address: address_match?.[1] ?? 'Unknown',
            up:      /\bUP\b/.test(block),
        });
    }
    return adapters;
}

/**
 * Is `hci_id` a controller this host actually has?
 *
 * Returns true | false | null, and null means "could not look" — an empty list
 * from a host with no hciconfig is not evidence of a missing radio. Only a
 * definite false accuses, which is the rule the whole readiness model runs on.
 */
export function adapterPresent(hci_id, adapters) {
    if (adapters === null || !Number.isInteger(hci_id)) return null;
    return adapters.some(Adapter => Adapter.hci_id === hci_id);
}

/**
 * Controllers present on this host, or null when we cannot enumerate them.
 *
 * ⚠ null, not `[]`. hciconfig comes from bluez, which is not guaranteed to be
 * installed — reporting "no adapters" for "no tooling" blamed the hardware for
 * a missing package once already.
 */
export async function listAdapters() {
    try {
        const { stdout } = await execAsync('hciconfig', { timeout: 4000 });
        return parseHciAdapters(stdout);
    } catch {
        return null;
    }
}

/**
 * Host BLE controller power, via BlueZ. `bluetoothctl show` runs unprivileged
 * and non-interactively; it only queries BlueZ (doesn't grab the adapter), so
 * it's safe to run while matterjs-server is commissioning over BLE.
 *
 * ⚠ Returns TOOLING separately from POWER, because collapsing them made the
 * monitor blame the hardware for a missing package: bluetoothctl comes from
 * bluez, and without it every host reported "no Bluetooth adapter" — including
 * Pis with a perfectly good controller. The two have different fixes (install
 * a package vs. buy/enable a radio), so they cannot share an answer.
 *
 *   tooling false            → bluez not installed; power is unknowable
 *   powered true/false/null  → Powered: yes / no / no default controller
 */
export async function readRadio() {
    let stdout;
    try {
        ({ stdout } = await execAsync('bluetoothctl show', { timeout: 4000 }));
    } catch (err) {
        // ENOENT means the command does not exist. Any other failure means
        // bluetoothctl ran and was unhappy — tooling is present, the radio
        // is simply not reportable.
        const missing = err?.code === 'ENOENT' || /not found/i.test(err?.message ?? '');
        return { tooling: !missing, powered: null };
    }

    if (/Powered:\s*yes/i.test(stdout)) return { tooling: true, powered: true };
    if (/Powered:\s*no/i.test(stdout))  return { tooling: true, powered: false };
    return { tooling: true, powered: null };   // no default controller
}
