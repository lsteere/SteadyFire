// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// bluetoothRelay.js — this phone lending its Bluetooth to one pairing
// ============================================================================
// design/Phone_Bluetooth_Design.md. The person picks a device in the browser's
// own Bluetooth list (lendBluetooth), and while the pairing runs the server asks
// this phone to do GATT steps on it — connect, read, write, subscribe — which
// arrive as `relay` messages (useWebSocket → handleRelayMessage).
//
// ★★ GENERIC: it knows nothing about the protocol it carries (D3). The service
// and characteristic ids come with each step, from the server.
//
// ★ Steps run one at a time, in the order they came. What the device sends is
// numbered (`n`) so the server can put it back in order: commands can reach
// their handlers out of the order they were sent.
//
// ★ The screen is kept on while the device is lent (D9). The browser lets go of
// the lock whenever the page is hidden and does not take it back, so it is asked
// for again when the page is shown.
// ============================================================================

import { COMMANDS, RELAY_EVENTS, RELAY_OPS } from '../../../shared/Shared.js';

// The current lend: { Device, send, relay_id, chain, next_event, CHARS, LISTENING, WakeLock }
let _Lend = null;

/** Can this browser lend its Bluetooth at all? (D7, the browser's half) */
export function canLendBluetooth() {
    return typeof window !== 'undefined' && window.isSecureContext && !!navigator.bluetooth?.requestDevice;
}

/**
 * Lend a picked device to the next relay the server opens.
 *
 * @param {BluetoothDevice} Device - from navigator.bluetooth.requestDevice
 * @param {Function} send - useWebSocket's send
 * @returns {Function} let go of it
 */
export function lendBluetooth(Device, send) {
    releaseBluetooth();
    const Lend = {
        Device,
        send,
        relay_id:   null,
        chain:      Promise.resolve(),
        next_event: 1,
        CHARS:      new Map(),    // uuid -> characteristic
        LISTENING:  new Map(),    // uuid -> its value listener
        WakeLock:   null,
    };
    Lend.onDisconnected = () => _event(Lend, RELAY_EVENTS.DISCONNECTED, {});
    Lend.onVisible = () => { if (document.visibilityState === 'visible') _holdScreen(Lend); };
    Device.addEventListener('gattserverdisconnected', Lend.onDisconnected);
    document.addEventListener('visibilitychange', Lend.onVisible);
    _Lend = Lend;
    _holdScreen(Lend);
    return releaseBluetooth;
}

/** Let go of the device and the screen. Safe to call more than once. */
export function releaseBluetooth() {
    const Lend = _Lend;
    if (!Lend) return;
    _Lend = null;
    Lend.Device.removeEventListener('gattserverdisconnected', Lend.onDisconnected);
    document.removeEventListener('visibilitychange', Lend.onVisible);
    for (const [uuid, listener] of Lend.LISTENING) Lend.CHARS.get(uuid)?.removeEventListener('characteristicvaluechanged', listener);
    Lend.LISTENING.clear();
    try { if (Lend.Device.gatt?.connected) Lend.Device.gatt.disconnect(); } catch { /* already gone */ }
    Lend.WakeLock?.release().catch(() => {});
    Lend.WakeLock = null;
}

/**
 * One relay message from the server: { id, seq, op, args }.
 * A phone lends to one relay at a time; the first step names it.
 */
export function handleRelayMessage(Message_) {
    const { id, seq, op, args = {} } = Message_ ?? {};
    const Lend = _Lend;
    if (op === RELAY_OPS.CLOSE) {
        if (Lend && Lend.relay_id === id) releaseBluetooth();
        return;
    }
    if (!Lend) return;    // nothing lent: nobody here to answer
    if (Lend.relay_id === null) Lend.relay_id = id;
    if (Lend.relay_id !== id) {
        _answer(Lend, id, seq, false, 'This phone is lending its Bluetooth to another pairing');
        return;
    }
    Lend.chain = Lend.chain
        .then(() => _run(Lend, op, args))
        .then(result => _answer(Lend, id, seq, true, result),
              error  => _answer(Lend, id, seq, false, error?.message ?? String(error)));
}

async function _run(Lend, op, args) {
    const Gatt = Lend.Device.gatt;
    switch (op) {
        case RELAY_OPS.CONNECT: {
            const Server = await Gatt.connect();
            const Service = await Server.getPrimaryService(args.service);
            const found = [];
            Lend.CHARS.clear();
            for (const uuid of args.characteristics ?? []) {
                try {
                    Lend.CHARS.set(uuid, await Service.getCharacteristic(uuid));
                    found.push(uuid);
                } catch { /* not on this device: the server decides */ }
            }
            return { found };
        }
        case RELAY_OPS.READ: {
            const Value = await _char(Lend, args.characteristic).readValue();
            return { data: _toBase64(Value) };
        }
        case RELAY_OPS.WRITE: {
            const Char = _char(Lend, args.characteristic);
            const Data_ = _fromBase64(args.data);
            if (Char.writeValueWithResponse) await Char.writeValueWithResponse(Data_);
            else await Char.writeValue(Data_);
            return {};
        }
        case RELAY_OPS.SUBSCRIBE: {
            const uuid = args.characteristic;
            const Char = _char(Lend, uuid);
            if (!Lend.LISTENING.has(uuid)) {
                const listener = Ev => _event(Lend, RELAY_EVENTS.VALUE,
                    { characteristic: uuid, data: _toBase64(Ev.target.value) });
                Char.addEventListener('characteristicvaluechanged', listener);
                Lend.LISTENING.set(uuid, listener);
            }
            await Char.startNotifications();
            return {};
        }
        case RELAY_OPS.UNSUBSCRIBE: {
            const uuid = args.characteristic;
            const Char = _char(Lend, uuid);
            const listener = Lend.LISTENING.get(uuid);
            if (listener) Char.removeEventListener('characteristicvaluechanged', listener);
            Lend.LISTENING.delete(uuid);
            if (Gatt.connected) await Char.stopNotifications();
            return {};
        }
        case RELAY_OPS.DISCONNECT:
            if (Gatt.connected) Gatt.disconnect();
            return {};
        default:
            throw new Error(`Unknown relay step: ${op}`);
    }
}

function _char(Lend, uuid) {
    const Char = Lend.CHARS.get(uuid);
    if (!Char) throw new Error(`Not connected to ${uuid}`);
    return Char;
}

function _answer(Lend, id, seq, ok, result) {
    const Params_ = ok ? { id, seq, ok: true, result } : { id, seq, ok: false, error: result };
    Lend.send(COMMANDS.BLUETOOTH_RELAY_ANSWER, Params_).catch(() => {});
}

function _event(Lend, event, data) {
    if (_Lend !== Lend || Lend.relay_id === null) return;
    const n = Lend.next_event++;
    Lend.send(COMMANDS.BLUETOOTH_RELAY_EVENT, { id: Lend.relay_id, n, event, data }).catch(() => {});
}

async function _holdScreen(Lend) {
    if (!navigator.wakeLock || (Lend.WakeLock && !Lend.WakeLock.released)) return;
    try {
        const Lock = await navigator.wakeLock.request('screen');
        if (_Lend === Lend) Lend.WakeLock = Lock;
        else Lock.release().catch(() => {});
    } catch { /* refused: the sheet still says to keep it open */ }
}

function _toBase64(View) {
    const Bytes_ = new Uint8Array(View.buffer, View.byteOffset, View.byteLength);
    let text = '';
    for (const byte of Bytes_) text += String.fromCharCode(byte);
    return btoa(text);
}

function _fromBase64(text) {
    const raw = atob(String(text ?? ''));
    const Bytes_ = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) Bytes_[i] = raw.charCodeAt(i);
    return Bytes_;
}
