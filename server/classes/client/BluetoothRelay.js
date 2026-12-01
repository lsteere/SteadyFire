// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BLUETOOTH RELAY — a phone lending its Bluetooth to one pairing
// ============================================================================
// Mounted on App.BluetoothRelay (design/Phone_Bluetooth_Design.md). The phone
// picks a device in its own Bluetooth list and then carries out GATT steps the
// server asks for — connect, write, subscribe — reporting what the device sends.
// Protocol-agnostic: what the steps mean is the protocol adapter's.
//
// ★ THE ONE PLACE THE SERVER ASKS A CLIENT SOMETHING. A request goes to one
// socket (buildRelay) and is answered by a command from it,
// bluetooth.relayAnswer, matched by its counter and timed out here.
//
// ★★ A RELAY BELONGS TO ONE PAIRING ON ONE SOCKET (D4). It is opened by the
// pairing.withCode that carries the pick, closed when that request ends or the
// socket closes, and anything naming it from another socket is refused. A
// socket lends to one pairing at a time. Nothing to persist: a restart ends
// every pairing.
//
// ★★ WHAT THE DEVICE SENDS IS APPLIED IN ORDER. Every command waits on its
// sign-in check before it runs, so two events sent in order can reach their
// handlers out of it. Each event carries the phone's own counter (`n`) and is
// held until the ones before it have been applied.
// ============================================================================

import crypto from 'crypto';
import { ERRORS, RELAY_OPS, buildRelay } from '../../../shared/Shared.js';
import { log } from '../../../shared/Utils.js';

// A connect is a Bluetooth connection and a service lookup; the rest are one
// GATT step each, and BTP's own timeouts are 15 s.
const _CONNECT_TIMEOUT_MS = 30000;
const _STEP_TIMEOUT_MS    = 15000;
// Events waiting on an earlier one. A pairing sends a few hundred in all, and a
// gap this wide is a phone that lost one, not one that is slow.
const _HELD_EVENTS_MAX    = 256;

function _relayError(message, cause) {
    const error = new Error(message, cause ? { cause } : undefined);
    error.code = ERRORS.RELAY_LOST;
    return error;
}

export class BluetoothRelay {
    constructor(App) {
        this.App = App;
        // id -> relay
        this._BY_ID = new Map();
        // socket id -> relay
        this._BY_SOCKET = new Map();
    }

    /**
     * Open a relay on the socket that sent the pairing request.
     *
     * @param {object} connection - from SocketHub: { socket_id, isOpen, send, onClose }
     * @param {{name: ?string}} Pick_ - the device as the phone's list showed it
     * @returns {object} the relay: { id, name, closed, request, onEvent, onClose, close }
     */
    open(connection, { name = null } = {}) {
        if (!connection?.send || !connection.onClose || !connection.isOpen?.()) {
            throw _relayError('Only an open app connection can lend its Bluetooth');
        }
        if (this._BY_SOCKET.has(connection.socket_id)) {
            const busy = new Error('This phone is already lending its Bluetooth to a pairing');
            busy.code = ERRORS.CONFLICT;
            throw busy;
        }
        const Relay = new _Relay(this, crypto.randomUUID(), connection, typeof name === 'string' ? name : null);
        this._BY_ID.set(Relay.id, Relay);
        this._BY_SOCKET.set(connection.socket_id, Relay);
        return Relay;
    }

    /** The phone's answer to one request. */
    answer(connection, Params_) {
        this._own(connection, Params_?.id).answer(Params_);
    }

    /** Something the device sent, or that it went away. */
    event(connection, Params_) {
        this._own(connection, Params_?.id).event(Params_);
    }

    _own(connection, id) {
        const Relay = this._BY_ID.get(String(id ?? ''));
        if (!Relay || Relay.socket_id !== connection?.socket_id) {
            const refused = new Error('No such Bluetooth relay on this connection');
            refused.code = ERRORS.FORBIDDEN;
            throw refused;
        }
        return Relay;
    }

    _forget(Relay) {
        this._BY_ID.delete(Relay.id);
        if (this._BY_SOCKET.get(Relay.socket_id) === Relay) this._BY_SOCKET.delete(Relay.socket_id);
    }
}

class _Relay {
    constructor(Owner, id, connection, name) {
        this._Owner      = Owner;
        this.id          = id;
        this.name        = name;
        this.socket_id   = connection.socket_id;
        this._connection = connection;
        this.closed      = false;
        this._close_reason = null;
        this._seq        = 0;
        // seq -> { resolve, reject, timer, op }
        this._PENDING    = new Map();
        this._next_event = 1;
        // n -> event, waiting on an earlier one
        this._HELD       = new Map();
        this._EVENT_LISTENERS = new Set();
        this._CLOSE_LISTENERS = new Set();
        this._offSocket  = connection.onClose(() => this.close(_relayError('The phone disconnected from the server')));
    }

    /**
     * Ask the phone to do one step.
     *
     * @param {string} op - RELAY_OPS
     * @param {object} [Args_]
     * @returns {Promise<object>} its result
     */
    request(op, Args_ = {}) {
        if (this.closed) return Promise.reject(this._close_reason);
        const seq = ++this._seq;
        const timeout_ms = op === RELAY_OPS.CONNECT ? _CONNECT_TIMEOUT_MS : _STEP_TIMEOUT_MS;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this._PENDING.delete(seq);
                reject(_relayError(`The phone did not answer "${op}" in time`));
            }, timeout_ms);
            this._PENDING.set(seq, { resolve, reject, timer, op });
            this._connection.send(buildRelay(this.id, seq, op, Args_));
        });
    }

    answer({ seq, ok, result, error } = {}) {
        const Pending = this._PENDING.get(Number(seq));
        if (!Pending) return;   // timed out already, or never asked
        this._PENDING.delete(Number(seq));
        clearTimeout(Pending.timer);
        if (ok === true) Pending.resolve(result ?? {});
        else Pending.reject(_relayError(`The phone could not ${Pending.op}: ${error ?? 'no reason given'}`));
    }

    event({ n, event, data } = {}) {
        const number = Number(n);
        if (this.closed || !Number.isInteger(number) || number < this._next_event) return;
        this._HELD.set(number, { event, data });
        if (this._HELD.size > _HELD_EVENTS_MAX) {
            this.close(_relayError('The phone lost track of what the device sent'));
            return;
        }
        while (this._HELD.has(this._next_event)) {
            const Event_ = this._HELD.get(this._next_event);
            this._HELD.delete(this._next_event);
            this._next_event++;
            for (const listener of this._EVENT_LISTENERS) this._guard(() => listener(Event_));
        }
    }

    /** @returns {Function} stops listening */
    onEvent(listener) {
        this._EVENT_LISTENERS.add(listener);
        return () => this._EVENT_LISTENERS.delete(listener);
    }

    /** Called once, with the reason, when the relay ends. @returns {Function} stops listening */
    onClose(listener) {
        if (this.closed) {
            this._guard(() => listener(this._close_reason));
            return () => {};
        }
        this._CLOSE_LISTENERS.add(listener);
        return () => this._CLOSE_LISTENERS.delete(listener);
    }

    /** End the relay: every step still waiting fails, and the phone lets go. */
    close(reason = null) {
        if (this.closed) return;
        this.closed = true;
        this._close_reason = reason ?? _relayError('The pairing no longer needs the phone');
        this._offSocket?.();
        for (const Pending of this._PENDING.values()) {
            clearTimeout(Pending.timer);
            Pending.reject(this._close_reason);
        }
        this._PENDING.clear();
        this._HELD.clear();
        if (this._connection.isOpen()) this._connection.send(buildRelay(this.id, 0, RELAY_OPS.CLOSE));
        for (const listener of this._CLOSE_LISTENERS) this._guard(() => listener(this._close_reason));
        this._CLOSE_LISTENERS.clear();
        this._EVENT_LISTENERS.clear();
        this._Owner._forget(this);
    }

    _guard(fn) {
        try {
            fn();
        } catch (error) {
            log(this._Owner.App, 'ERROR', 'BluetoothRelay', 'A relay listener threw', error);
        }
    }
}
