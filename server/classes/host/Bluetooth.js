// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BLUETOOTH — what radios this HOST has, and whether one is on
// ============================================================================
// The host half of Bluetooth, and only the host half. Nothing here knows what
// BLE is FOR: no matterjs-server, no capabilities, no commissioning. Those are
// a protocol adapter's deployment details and live in MatterAdapter.js.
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
//
// Which radio is CHOSEN is decided here too (findAdapter, pickAdapter,
// resolveAdapterChoice) — as pure rules over the list, still knowing nothing of
// what it is for. Handing the choice to a consumer is BluetoothChoice.js.
// ============================================================================

import { exec }      from 'child_process';
import fsp           from 'fs/promises';
import { promisify } from 'util';

const execAsync = promisify(exec);

// CAP_NET_RAW, from <linux/capability.h>: what the kernel checks before a raw HCI socket.
const _CAP_NET_RAW = 13n;

const _ADDRESS          = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/;
const _POWER_ON_TRIES   = 8;
const _POWER_ON_WAIT_MS = 500;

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
            bus:     bus_match?.[1] ?? 'Unknown',
            address: _knownAddress(address_match?.[1]),
            up:      /\bUP\b/.test(block),
        });
    }
    return adapters;
}

// ⚠ A controller that has never been powered up reports all zeros — a radio
// rfkill-blocked since boot is never initialised, so it has not read its own
// address yet. Zeros are not an address, and storing them as a choice would
// match every blocked radio there is. null until the radio has been on once.
function _knownAddress(raw) {
    if (!raw || /^(00:){5}00$/.test(raw)) return null;
    return raw.toUpperCase();
}

/**
 * The controller a stored choice names, or null.
 *
 * ★★ A CHOICE IS AN ADDRESS, NOT AN hci NUMBER. The kernel numbers controllers
 * in the order they register, so a Pi with its own radio AND a USB dongle can
 * swap hci0 and hci1 between two boots, and a dongle moved to another port
 * comes back under a new number. A stored number then silently names the OTHER
 * radio. The address is the radio's own, and the number is looked up afresh
 * each time it is needed.
 *
 * An integer is still accepted: it is how a choice was stored before, and it
 * stays readable until the server rewrites it as the address (BluetoothChoice).
 */
export function findAdapter(choice, adapters) {
    if (!adapters) return null;
    if (Number.isInteger(choice)) return adapters.find(Adapter => Adapter.hci_id === choice) ?? null;
    if (typeof choice !== 'string') return null;
    const address = choice.toUpperCase();
    return adapters.find(Adapter => Adapter.address === address) ?? null;
}

/**
 * Is the chosen controller on this host?
 *
 * Returns true | false | null, and null means "could not look" — an empty list
 * from a host with no hciconfig is not evidence of a missing radio. Only a
 * definite false accuses, which is the rule the whole readiness model runs on.
 */
export function adapterPresent(choice, adapters) {
    if (adapters === null || choice === null || choice === undefined) return null;
    return findAdapter(choice, adapters) !== null;
}

/**
 * The controller to use when nobody has chosen one, or null when the answer is
 * not obvious enough to make without asking.
 *
 *   one controller           → that one
 *   exactly one on USB       → the USB one: nobody plugs a dongle into a Pi that
 *                              has its own radio unless they mean to use it
 *                              (range, or the built-in one is busy)
 *   anything else            → null, and the person picks
 */
export function pickAdapter(adapters) {
    if (!adapters?.length) return null;
    if (adapters.length === 1) return adapters[0];
    const usb = adapters.filter(Adapter => Adapter.bus === 'USB');
    return usb.length === 1 ? usb[0] : null;
}

/**
 * Which controller a choice resolves to today, and how it was arrived at.
 *
 *   chosen   the stored choice, found
 *   missing  a stored choice that is not on this host
 *   in_use   no stored choice; the number a consumer is already using
 *   picked   no stored choice; pickAdapter() decided
 *   none     no stored choice and nothing obvious to pick
 *   unknown  the controllers cannot be listed
 *
 * Pure, so the server and the installer's checks resolve a choice the same way.
 *
 * @param {string|number|null} choice     stored choice (address; number = old form)
 * @param {number|null}        in_use_id  hci number a consumer was started with
 * @param {object[]|null}      adapters   listAdapters()
 * @returns {{ Adapter_: object|null, source: string }}
 */
export function resolveAdapterChoice(choice, in_use_id, adapters) {
    if (adapters === null) return { Adapter_: null, source: 'unknown' };

    if (choice !== null && choice !== undefined) {
        const Adapter_ = findAdapter(choice, adapters);
        return { Adapter_, source: Adapter_ ? 'chosen' : 'missing' };
    }

    const InUse_ = findAdapter(in_use_id, adapters);
    if (InUse_) return { Adapter_: InUse_, source: 'in_use' };

    const Picked_ = pickAdapter(adapters);
    return { Adapter_: Picked_, source: Picked_ ? 'picked' : 'none' };
}

/**
 * Can this process (or another, by pid) open a raw Bluetooth socket?
 *
 * @param {number|string} pid
 * @returns {Promise<boolean|null>} null = could not be read
 */
export async function canOpenRawBluetooth(pid = 'self') {
    try {
        const status = await fsp.readFile(`/proc/${pid}/status`, 'utf8');
        const hex = status.match(/^CapEff:\s*([0-9a-f]+)/mi)?.[1];
        return hex ? (BigInt(`0x${hex}`) & (1n << _CAP_NET_RAW)) !== 0n : null;
    } catch {
        return null;
    }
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
 * it's safe to run while Matter is commissioning over BLE.
 *
 * ★ Asks about ONE controller when given its address. Without one BlueZ answers
 * for its DEFAULT controller, which on a Pi with a USB dongle may be the radio
 * nothing is using — so a powered built-in radio reported "on" while the dongle
 * pairing actually needs sat switched off.
 *
 * ⚠ Returns TOOLING separately from POWER, because collapsing them made the
 * monitor blame the hardware for a missing package: bluetoothctl comes from
 * bluez, and without it every host reported "no Bluetooth adapter" — including
 * Pis with a perfectly good controller. The two have different fixes (install
 * a package vs. buy/enable a radio), so they cannot share an answer.
 *
 *   tooling false            → bluez not installed; power is unknowable
 *   powered true/false/null  → Powered: yes / no / no such controller
 *
 * @param {string|null} address  the controller to ask about; null = BlueZ's default
 */
export async function readRadio(address = null) {
    // Only ever an address listAdapters() parsed, but it reaches a shell, so it
    // is checked rather than trusted.
    const target = address && _ADDRESS.test(address) ? ` ${address}` : '';
    let stdout;
    try {
        ({ stdout } = await execAsync(`bluetoothctl show${target}`, { timeout: 4000 }));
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

/**
 * Is this controller switched off by rfkill?
 *
 *   { soft, hard }  soft = switched off in software (sudo rfkill unblock fixes it)
 *                   hard = a physical switch; nothing in software can fix it
 *   null            no rfkill entry for it — nothing is blocking it
 *
 * Read from sysfs, which needs no privilege; only CHANGING it does (Host).
 */
export async function readBlock(hci_id) {
    const dir = `/sys/class/bluetooth/hci${hci_id}`;
    try {
        const entry = (await fsp.readdir(dir)).find(name => /^rfkill\d+$/.test(name));
        if (!entry) return null;
        const read = async file => (await fsp.readFile(`${dir}/${entry}/${file}`, 'utf8')).trim() === '1';
        return { soft: await read('soft'), hard: await read('hard') };
    } catch {
        return null;
    }
}

/**
 * Power a controller on through BlueZ. Unprivileged: bluetoothd's D-Bus policy
 * lets any local process set Powered.
 *
 * ⚠ Retried for a few seconds, because a controller that was rfkill-blocked
 * since boot has to initialise before BlueZ will take the request — the call
 * that follows an unblock straight away is refused.
 *
 * @returns {Promise<boolean>} whether BlueZ took it
 */
export async function powerOn(hci_id) {
    if (!Number.isInteger(hci_id)) return false;
    const cmd = `busctl set-property org.bluez /org/bluez/hci${hci_id} org.bluez.Adapter1 Powered b true`;
    for (let attempt = 0; attempt < _POWER_ON_TRIES; attempt++) {
        try {
            await execAsync(cmd, { timeout: 4000 });
            return true;
        } catch {
            await new Promise(resolve => setTimeout(resolve, _POWER_ON_WAIT_MS));
        }
    }
    return false;
}
