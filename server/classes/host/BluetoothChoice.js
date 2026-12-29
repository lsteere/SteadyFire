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
// and the radio's power, which the same rule governs (switchRadioOn below).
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
// lookup was waiting on. The main thread waited forever and the server was down
// until someone restarted it. Only a new process gets a new library.
//
// ★★ So the radio is switched on AT THE NEXT START, before anything loads that
// library (switchRadioOnAtStart), never in the server that is stopping. noble
// is tied to matter.js's global environment, which a shutdown does not close,
// so it goes on watching the radio — once a second, on the main thread — right
// up to the exit, and switching the radio on then is the same hazard.
// ============================================================================

import { listAdapters, findAdapter, resolveAdapterChoice, readBlock, powerOn } from './Bluetooth.js';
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
 * only way it can (see the header).
 *
 * @param {string} why  for the log line
 */
export async function restartForBluetooth(App, why) {
    log(App, 'WARN', 'BluetoothChoice', `${why} — restarting the server to use it`);
    await App.Config.restart({ reason: 'bluetooth' });
}

/**
 * What switching the pairing radio on involves: the chosen radio, or every radio
 * when none is chosen yet. Throws when there is none to switch on, or when a
 * hardware switch has it off (nothing here can change that).
 *
 * @returns {Promise<{ Targets_: object[], blocked: boolean, on: boolean, names: string }>}
 *   blocked  rfkill's software switch has one off (lifting it needs root)
 *   on       nothing to do: every target is unblocked and up
 */
export async function radioPlan(App) {
    const adapters = await listAdapters();
    if (!adapters?.length) throw new Error('No Bluetooth adapter on this server');
    const Chosen_  = findAdapter(App.config.bluetooth_adapter ?? null, adapters);
    const Targets_ = Chosen_ ? [Chosen_] : adapters;

    const Blocks_ = await Promise.all(Targets_.map(Adapter_ => readBlock(Adapter_.hci_id)));
    if (Blocks_.some(Block_ => Block_?.hard)) {
        throw new Error('The Bluetooth radio is switched off by a hardware switch');
    }
    const blocked = Blocks_.some(Block_ => Block_?.soft);
    return {
        Targets_,
        blocked,
        on:    !blocked && Targets_.every(Adapter_ => Adapter_.up),
        names: Targets_.map(Adapter_ => Adapter_.name).join(', '),
    };
}

/**
 * Switch the radio on and READ IT BACK — BlueZ can take the request and still
 * leave the radio off, so the answer is what happened, not what was asked for.
 * ⚠ Only where no protocol holds the radio in this process: the server
 * starting up (switchRadioOnAtStart), or one where nothing pairs over it.
 *
 * @param {object} Plan_  from radioPlan
 * @returns {Promise<boolean>} whether every target is up now
 */
export async function switchRadioOn(App, { Targets_, blocked }) {
    if (blocked) await App.Host.unblockBluetooth();
    for (const Adapter_ of Targets_) await powerOn(Adapter_.hci_id);

    // Read back by NUMBER: a radio blocked since boot has only now read its
    // address, so the address it was found by may not match yet.
    const After_ = await listAdapters();
    return Targets_.every(Adapter_ =>
        After_?.find(Now_ => Now_.hci_id === Adapter_.hci_id)?.up === true);
}

/**
 * A person asked for the radio on while a protocol held it (SYSTEM_BT_POWER_ON
 * stored `bluetooth_switch_on` and restarted). Done here, before any protocol
 * connects and so before the Bluetooth library is loaded.
 *
 * The request is cleared FIRST: one try per request. A radio that will not come
 * on is reported, not retried on every later start.
 */
export async function switchRadioOnAtStart(App) {
    if (!App.config?.bluetooth_switch_on) return;
    delete App.config.bluetooth_switch_on;
    try {
        await App.Config.write({});
        const Plan_   = await radioPlan(App);
        const powered = Plan_.on || await switchRadioOn(App, Plan_);
        if (powered) {
            log(App, 'INFO', 'BluetoothChoice', `Bluetooth turned on (${Plan_.names}) as the server started`);
        } else {
            log(App, 'WARN', 'BluetoothChoice',
                `Bluetooth did not come on (${Plan_.names}) — check the adapter, then Turn on Bluetooth again`);
        }
    } catch (err) {
        log(App, 'WARN', 'BluetoothChoice', 'Could not turn Bluetooth on as the server started', err);
    }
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
    App.ServerUpdate?.refuseWhileBusy();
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
