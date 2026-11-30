// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BLUETOOTH CHOICE — which radio pairs new devices, handed to what uses it
// ============================================================================
// The choice is stored as the radio's ADDRESS (`config.bluetooth_adapter`),
// and every protocol that pairs over Bluetooth (ProtocolAdapter
// pairs_over_bluetooth — Matter, today) is handed whatever hci NUMBER that
// radio has right now. See Bluetooth.findAdapter for why the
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
// anything: with no stored choice it keeps the number the protocol already
// uses, or else picks (Bluetooth.pickAdapter — the only radio, or the one USB
// dongle), and stores that radio's address. "No adapter chosen yet" was one
// more step a person had to find before pairing anything.
//
// On the health check because a dongle unplugged and plugged back comes back
// under a new number while the server runs, and nothing else would notice
// until the next reboot. ⚠ Deliberately NOT before a protocol's first connect
// in Server.js: listing the radios needs bluetoothd, which may not be up yet,
// and the boot sync that connect awaits is what override holds are restored from.
//
// ★★ A NEW RADIO, OR THE RADIO SWITCHED ON, IS TAKEN BY A RESTART
// (restartForBluetooth), never by letting go of the radio and taking it again
// inside the running server. The Bluetooth library is loaded once per process:
// noble reads its hci number when it is first loaded, so taking the radio again
// in process kept pairing on the OLD radio. And its socket
// (@stoprocent/bluetooth-hci-socket 2.3.0) keeps the descriptor number it has
// already closed, so starting it again reads whatever that number names next.
// On prd (2026-11-29) that was the netlink socket Node's network-interface
// lookup was waiting on. The main thread waited forever and the house was down
// until someone restarted it. Only a new process gets a new library.
// ============================================================================

import { listAdapters, findAdapter, resolveAdapterChoice } from './Bluetooth.js';
import { log } from '../../../shared/Utils.js';

// The protocols that pair over the host's radio, of those running.
export function bluetoothConsumers(App) {
    return (App.Adapters ?? []).filter(Adapter => Adapter.pairs_over_bluetooth);
}

/**
 * Does a protocol have the radio open in this process? Then switching the radio
 * on underneath it is what hangs the server, and a restart has to do it.
 */
export async function bluetoothHeld(App) {
    for (const Consumer of bluetoothConsumers(App)) {
        if (await Consumer.bluetoothAdapterInUse() !== null) return true;
    }
    return false;
}

/**
 * Restart so every protocol pairing over Bluetooth takes the radio fresh — the
 * only way it can (see the header). `before_exit` runs once the server has
 * shut down and the library has let go of the radio.
 *
 * @param {string}        why          for the log line
 * @param {Function|null} before_exit
 */
export async function restartForBluetooth(App, why, before_exit = null) {
    log(App, 'WARN', 'BluetoothChoice', `${why} — restarting the server to use it`);
    await App.Config.restart({ before_exit });
}

/**
 * A person chose a radio. Stage it, keep it, restart so every protocol that
 * pairs over Bluetooth takes it. Always restarts, even when the number is
 * unchanged: a person pressing Apply after one that failed must get one this
 * time.
 *
 * @param {string} address  the radio's address, as listAdapters() reports it
 * @returns {Promise<boolean>} whether the server is restarting
 */
export async function chooseBluetoothAdapter(App, address) {
    const adapters = await listAdapters();
    if (adapters === null) throw new Error('Cannot list the Bluetooth adapters on this server');

    // ★ Refuse a radio this host does not have. Accepting one is silent: Matter
    // reports Bluetooth on for any number it is given, so the monitor goes green
    // and discovery finds nothing.
    const Adapter_ = findAdapter(address, adapters);
    if (!Adapter_?.address) throw new Error(`No Bluetooth adapter ${address} on this server`);

    const Consumers_ = bluetoothConsumers(App);
    for (const Consumer of Consumers_) await Consumer.prepareBluetoothAdapter(Adapter_.hci_id);
    await App.Config.write({ bluetooth_adapter: Adapter_.address });
    if (Consumers_.length === 0) return false;
    await restartForBluetooth(App, `${Adapter_.name} (${Adapter_.address}) chosen for pairing`);
    return true;
}

/**
 * Make what each protocol pairing over Bluetooth uses match what was chosen,
 * choosing first if nobody has. Quiet when nothing has changed, which is
 * nearly always.
 *
 * Never throws: it runs from the health check, and a radio it
 * cannot resolve is already reported by the monitor (ADAPTER_MISSING,
 * NO_ADAPTER) with the words to fix it.
 */
export async function reconcileBluetoothChoice(App) {
    const Consumers_ = bluetoothConsumers(App);
    if (Consumers_.length === 0) return;
    try {
        const adapters = await listAdapters();
        const choice   = App.config?.bluetooth_adapter ?? null;
        // With no choice stored, the radio one already uses is kept rather
        // than a fresh pick — the first that uses one decides.
        let in_use = null;
        for (const Consumer of Consumers_) in_use ??= await Consumer.bluetoothAdapterInUse();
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

        // Each is told first and one restart covers them all. The number is
        // stored, so the restarted server opens the new radio and its first
        // pass finds nothing to change.
        let changed = false;
        for (const Consumer of Consumers_) {
            if (await Consumer.prepareBluetoothAdapter(Adapter_.hci_id)) changed = true;
        }
        if (changed) {
            await restartForBluetooth(App,
                `Pairing now goes through ${Adapter_.name}${Adapter_.address ? ` (${Adapter_.address})` : ''}`);
        }
    } catch (err) {
        log(App, 'WARN', 'BluetoothChoice', 'Could not apply the chosen Bluetooth adapter', err);
    }
}
