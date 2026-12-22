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
//
// ★★ THE HELPER APP JOINS WITH A PASS (design/Bluetooth_Helper_Design.md H2).
// The signed-in app asks for one; it names the person, their session and the
// device to pair, and the setup code stays here. The helper never signs in: the
// pass is good for one join, within two minutes, and grants one relay, for one
// visit (HelperVisit). Memory only, like the relays, and kept by digest so a heap dump holds none.
// ============================================================================

import crypto from 'crypto';
import { BROWSER_RELAY_OPS, ERRORS, HELPER_WORDS, RELAY_OPS, buildRelay } from '../../../shared/Shared.js';
import { log } from '../../../shared/Utils.js';

// A connect is a Bluetooth connection and a service lookup; the rest are one
// GATT step each, and BTP's own timeouts are 15 s.
const _CONNECT_TIMEOUT_MS = 30000;
const _STEP_TIMEOUT_MS    = 15000;
// Events waiting on an earlier one. A pairing sends a few hundred in all, and a
// gap this wide is a phone that lost one, not one that is slow.
const _HELD_EVENTS_MAX    = 256;
// And their size: a full Bluetooth value is under 1 KB as sent, but one message
// may be 8 MB (SocketHub), so a count alone would hold gigabytes.
const _HELD_CHARS_MAX     = 1024 * 1024;

const _PASS_BYTES        = 16;
const _PASS_LIFE_MS      = 2 * 60_000;
const _WORDS_MAX_LENGTH  = 300;
const _HELPER_OPS_MAX    = 64;
// Sessions whose helper is remembered; a house has a handful.
const _HELPERS_MAX       = 200;

const _digest = (secret) => crypto.createHash('sha256').update(String(secret)).digest('hex');

/** The words a pass carries, kept to the ones known and to a length. */
function _cleanWords(Words_) {
    const clean = (text) => typeof text === 'string' ? text.slice(0, _WORDS_MAX_LENGTH) : '';
    return Object.fromEntries(Object.values(HELPER_WORDS).map(key => [key, clean(Words_?.[key])]));
}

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
        // session token digest -> pass. One per session: asking again replaces it.
        this._PASSES = new Map();
        // session token digest -> what its helper app last did. Memory only.
        this._HELPERS = new Map();
    }

    /**
     * A pass for one visit of the helper app on this phone.
     *
     * @param {object} Pass_
     * @param {string} Pass_.user_id
     * @param {string} Pass_.token   the asking session; checked again at the join
     * @param {object} Pass_.Target_ { setup_code }, { discovery_id } or {} (HelperVisit)
     * @param {object} Pass_.Words_  HELPER_WORDS -> text
     * @returns {{pass: string, expires_in_ms: number}}
     */
    mintPass({ user_id, token, Target_, Words_ }) {
        this._forgetOldPasses();
        const pass = crypto.randomBytes(_PASS_BYTES).toString('base64url');
        this._PASSES.set(_digest(token), {
            pass_digest: _digest(pass),
            expires_at:  Date.now() + _PASS_LIFE_MS,
            user_id, token, Target_,
            Words_: _cleanWords(Words_),
        });
        return { pass, expires_in_ms: _PASS_LIFE_MS };
    }

    /** Spend a pass. @returns {?object} what it was minted with; null when it is not good */
    redeemPass(pass) {
        this._forgetOldPasses();
        const digest = _digest(pass);
        for (const [key, Pass_] of this._PASSES) {
            if (Pass_.pass_digest !== digest) continue;
            this._PASSES.delete(key);
            return Pass_;
        }
        return null;
    }

    /**
     * Note that a session's helper app has connected, for helperState.
     *
     * @param {string} token
     * @param {object} Helper_ - { version, available, update } of one that connected
     */
    noteHelper(token, { version, available, update }) {
        const key = _digest(token);
        const joins = (this._HELPERS.get(key)?.joins ?? 0) + 1;
        this._HELPERS.delete(key);
        this._HELPERS.set(key, { joins, version, available, update });
        // Oldest first: a Map keeps the order.
        if (this._HELPERS.size > _HELPERS_MAX) this._HELPERS.delete(this._HELPERS.keys().next().value);
    }

    /** The asking session's helper: { joins, version, available, update }, or null. */
    helperState(token) {
        return token ? this._HELPERS.get(_digest(token)) ?? null : null;
    }

    _forgetOldPasses() {
        const now = Date.now();
        for (const [key, Pass_] of this._PASSES) if (Pass_.expires_at <= now) this._PASSES.delete(key);
    }

    /**
     * Open a relay on the socket that sent the pairing request.
     *
     * @param {object} connection - from SocketHub: { socket_id, isOpen, send, onClose }
     * @param {{name: ?string, ops: ?string[]}} Lend_ - name: the device as the
     *        phone's list showed it; ops: what a helper app says it can do
     * @returns {object} the relay: { id, name, closed, reached, Heard_, can, request, screen, startSearch, onEvent, onClose, close }
     */
    open(connection, { name = null, ops = null } = {}) {
        if (!connection?.send || !connection.onClose || !connection.isOpen?.()) {
            throw _relayError('Only an open app connection can lend its Bluetooth');
        }
        if (this._BY_SOCKET.has(connection.socket_id)) {
            const busy = new Error('This phone is already lending its Bluetooth to a pairing');
            busy.code = ERRORS.CONFLICT;
            throw busy;
        }
        const Relay = new _Relay(this, crypto.randomUUID(), connection, {
            name: typeof name === 'string' ? name : null,
            ops:  Array.isArray(ops) ? ops.filter(op => typeof op === 'string').slice(0, _HELPER_OPS_MAX) : BROWSER_RELAY_OPS,
        });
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
    constructor(Owner, id, connection, { name, ops }) {
        this._Owner      = Owner;
        this.id          = id;
        this.name        = name;
        this._OPS        = new Set(ops);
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
        this._held_chars = 0;
        this._EVENT_LISTENERS = new Set();
        this._CLOSE_LISTENERS = new Set();
        this.startSearch();
        this._offSocket  = connection.onClose(() => this.close(_relayError('The phone disconnected from the server')));
    }

    /** Can this phone do a step at all? */
    can(op) {
        return this._OPS.has(op);
    }

    /** A pairing begins to look: what the one before it reached and heard is not its own. */
    startSearch() {
        // Has the phone connected to any device yet?
        this.reached = false;
        // What a phone that listens has heard waiting: the device wanted, others?
        this.Heard_  = { wanted: false, other: false };
    }

    /** Draw the helper's screen. Never a reason to fail: a browser shows its own. */
    screen(Screen_) {
        if (!this.can(RELAY_OPS.SCREEN)) return;
        this.request(RELAY_OPS.SCREEN, Screen_).catch(() => {});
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
        if (!this.can(op)) return Promise.reject(_relayError(`This phone cannot do "${op}"`));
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
        if (ok === true) {
            if (Pending.op === RELAY_OPS.CONNECT) this.reached = true;
            Pending.resolve(result ?? {});
        }
        else Pending.reject(_relayError(`The phone could not ${Pending.op}: ${error ?? 'no reason given'}`));
    }

    event({ n, event, data } = {}) {
        const number = Number(n);
        if (this.closed || !Number.isInteger(number) || number < this._next_event) return;
        if (this._HELD.has(number)) return;   // sent twice
        // One that is next in line is not held, so it need not be measured.
        const chars = number === this._next_event ? 0 : JSON.stringify([event, data]).length;
        this._HELD.set(number, { event, data, chars });
        this._held_chars += chars;
        if (this._HELD.size > _HELD_EVENTS_MAX || this._held_chars > _HELD_CHARS_MAX) {
            this.close(_relayError('The phone lost track of what the device sent'));
            return;
        }
        while (this._HELD.has(this._next_event)) {
            const Event_ = this._HELD.get(this._next_event);
            this._HELD.delete(this._next_event);
            this._held_chars -= Event_.chars;
            this._next_event++;
            for (const listener of this._EVENT_LISTENERS) this._guard(() => listener(Event_));
        }
    }

    /** @returns {Function} stops listening */
    onEvent(listener) {
        this._EVENT_LISTENERS.add(listener);
        return () => this._EVENT_LISTENERS.delete(listener);
    }

    /** The adapter's word on a device the phone heard: is it the one wanted? */
    noteHeard(is_wanted) {
        this.Heard_[is_wanted ? 'wanted' : 'other'] = true;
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
