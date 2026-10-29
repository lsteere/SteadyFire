// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BLUETOOTH CHOICE — which radio pairs new devices, handed to what uses it
// ============================================================================
// The choice is stored as the radio's ADDRESS (`config.bluetooth_adapter`),
// and matterjs-server — the one Bluetooth consumer today — is handed whatever
// hci NUMBER that radio has right now. See Bluetooth.findAdapter for why the
// number cannot be what is stored: a Pi with its own radio and a USB dongle can
// swap hci0 and hci1 between boots, and a stored number then quietly pairs with
// the other one.
//
// Two ways in:
//   chooseBluetoothAdapter()    — a person picked one in Server Config
//   reconcileBluetoothChoice()  — on every health check, the first of which
//                                 runs as the server finishes starting
//
// ★ The reconcile is also what makes a new install work with nobody choosing
// anything: with no stored choice it keeps the number the middleware already
// uses, or else picks (Bluetooth.pickAdapter — the only radio, or the one USB
// dongle), and stores that radio's address. "No adapter chosen yet" was one
// more step a person had to find before pairing anything.
//
// On the health check because a dongle unplugged and plugged back comes back
// under a new number while the server runs, and nothing else would notice
// until the next reboot. ⚠ Deliberately NOT before Matter's first connect in
// Server.js: a restart there would fail that connect, and the boot sync it
// awaits is what override holds are restored from.
// ============================================================================

import { listAdapters, findAdapter, resolveAdapterChoice } from './Bluetooth.js';
import { log } from '../../../shared/Utils.js';

/**
 * A person chose a radio. Stage it, keep it, restart the middleware onto it.
 *
 * Order mirrors a single transaction — stage, persist, restart — so a
 * SETUP_REQUIRED never leaves a persisted-but-unstaged choice behind. Always
 * restarts, even when the number is unchanged: a person pressing Apply after a
 * restart that sudo refused must get the restart this time.
 *
 * @param {string} address  the radio's address, as listAdapters() reports it
 */
export async function chooseBluetoothAdapter(App, address) {
    const adapters = await listAdapters();
    if (adapters === null) throw new Error('Cannot list the Bluetooth adapters on this server');

    // ★ Refuse a radio this host does not have. Accepting one is silent:
    // matterjs-server reports bluetooth_enabled TRUE for an adapter that does
    // not exist, so the monitor goes green and discovery finds nothing.
    const Adapter_ = findAdapter(address, adapters);
    if (!Adapter_?.address) throw new Error(`No Bluetooth adapter ${address} on this server`);

    if (App.Matter) await App.Matter.prepareBluetoothAdapter(Adapter_.hci_id);
    await App.Config.write({ bluetooth_adapter: Adapter_.address });
    if (App.Matter) await App.Matter.restartServer();
}

/**
 * Make what the middleware uses match what was chosen, choosing first if
 * nobody has. Quiet when nothing has changed, which is nearly always.
 *
 * Never throws: it runs from the health check, and a radio it
 * cannot resolve is already reported by the monitor (ADAPTER_MISSING,
 * NO_ADAPTER, NOT_WIRED) with the words to fix it.
 */
export async function reconcileBluetoothChoice(App) {
    if (!App.Matter) return;
    try {
        const adapters = await listAdapters();
        const choice   = App.config?.bluetooth_adapter ?? null;
        const in_use   = await App.Matter.bluetoothAdapterInUse();
        const { Adapter_, source } = resolveAdapterChoice(choice, in_use, adapters);
        if (!Adapter_) return;

        // Remember the radio by its address — a first choice, or one stored as
        // a number before addresses were. A radio blocked since boot has not
        // read its address yet; it is remembered on a later pass, once on.
        if (Adapter_.address && Adapter_.address !== choice) {
            await App.Config.write({ bluetooth_adapter: Adapter_.address });
            if (source === 'picked') {
                log(App, 'INFO', 'BluetoothChoice',
                    `Chose ${Adapter_.name} (${Adapter_.bus}, ${Adapter_.address}) for pairing new devices — change it in Server Config → Bluetooth`);
            }
        }

        if (await App.Matter.prepareBluetoothAdapter(Adapter_.hci_id)) {
            log(App, 'INFO', 'BluetoothChoice',
                `Matter now pairs through ${Adapter_.name}${Adapter_.address ? ` (${Adapter_.address})` : ''} — restarting the Matter server`);
            await App.Matter.restartServer();
        }
    } catch (err) {
        // SETUP_REQUIRED is the unit with no EnvironmentFile — NOT_WIRED says so.
        if (err?.code === 'SETUP_REQUIRED') return;
        log(App, 'WARN', 'BluetoothChoice', 'Could not apply the chosen Bluetooth adapter', err);
    }
}
