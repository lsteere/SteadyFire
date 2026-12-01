// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER PHONE RADIO — a phone's Bluetooth, lent through its browser
// ============================================================================
// A radio MatterBluetooth can be lent for one pairing (design/
// Phone_Bluetooth_Design.md). The phone is a generic relay: it connects, writes,
// subscribes and reports what arrives, as it is told, and knows nothing about
// Matter. Everything Matter — the service and characteristic ids, the BTP
// handshake, the session — is here, and the session is the library's own
// (BtpSessionHandler), the one the Pi's radio uses.
//
// ★ THE BROWSER CANNOT READ THE DEVICE'S ADVERTISEMENT. The person picked the
// device in the phone's own list, so the radio announces it itself, built from
// the setup code's discriminator, the way a device announces itself: again and
// again while anything searches. Finding, matching and waiting are then the
// library's own scanner, as on the Pi.
//
// ★ IT ANSWERS ONLY A SEARCH FOR ONE DEVICE. A search for every device (the
// background scan for devices waiting to be added) would list the device being
// paired as waiting.
//
// ★ The browser does not tell us the link's packet size, and negotiates the
// largest itself. So the handshake asks for an ATT MTU of 247, which the phone
// tests got (segment 244); a device that stalls on that size is renegotiated at
// the smallest, as the library's Pi channel does.
//
// Structure follows the library's NobleBleChannel (@matter/nodejs-ble), less
// what only noble needs.
// ============================================================================

import { RELAY_OPS, RELAY_EVENTS } from '../../../../shared/Shared.js';

const _ATT_MTU_ASKED   = 247;
const _ANNOUNCE_MS     = 1000;
const _CONNECT_TRIES   = 3;
// What the device's announcement would carry: [opcode 0][D][VID][PID][flags].
const _ADVERT_LENGTH   = 8;

let _Classes = null;

/**
 * A phone's Bluetooth, as a radio for MatterBluetooth.lend.
 *
 * @param {object} Lib      - the loaded library
 * @param {object} Relay    - from App.BluetoothRelay: { id, request, onEvent, onClose }
 * @param {object} Advert_  - { discriminator, vendor_id, product_id } to announce
 * @param {Function} onLog  - (level, text)
 */
export function createPhoneRadio(Lib, Relay, Advert_, onLog) {
    _Classes ??= _define(Lib);
    return new _Classes.PhoneRadio(Relay, Advert_, onLog);
}

function _define(Lib) {
    const { BleChannel, BleScanner, BtpCodec, BtpSessionHandler, MatterBle, ChannelType,
            BleError, BleDisconnectedError, AbortedError, InternalError, Bytes } = Lib;

    // Web Bluetooth names services and characteristics in lower case.
    const _SERVICE = MatterBle.SERVICE_UUID.toLowerCase();
    const _C1      = MatterBle.C1_CHARACTERISTIC_UUID.toLowerCase();
    const _C2      = MatterBle.C2_CHARACTERISTIC_UUID.toLowerCase();
    const _C3      = MatterBle.C3_CHARACTERISTIC_UUID.toLowerCase();

    const _toBase64   = Data => Buffer.from(Bytes.of(Data)).toString('base64');
    const _fromBase64 = text => new Uint8Array(Buffer.from(String(text ?? ''), 'base64'));

    function _advertBytes({ discriminator, vendor_id = 0, product_id = 0 }) {
        const View = new DataView(new ArrayBuffer(_ADVERT_LENGTH));
        View.setUint8(0, 0);
        View.setUint16(1, discriminator, true);
        View.setUint16(3, vendor_id, true);
        View.setUint16(5, product_id, true);
        View.setUint8(7, 0);
        return new Uint8Array(View.buffer);
    }

    /** A relay failure, as the library's own kind: the device is out of reach. */
    function _lost(error) {
        return error instanceof BleError ? error
            : new BleDisconnectedError(`The phone lost the device: ${error?.message ?? error}`, { cause: error });
    }

    /**
     * Write the handshake request and wait for the device's answer on C2.
     *
     * @returns {Promise<Uint8Array>} the handshake response
     */
    function _handshake(Relay, segment_size, abort) {
        const Request_ = BtpCodec.encodeBtpHandshakeRequest({
            versions:         MatterBle.BTP_SUPPORTED_VERSIONS,
            attMtu:           segment_size,
            clientWindowSize: MatterBle.BTP_MAXIMUM_WINDOW_SIZE,
        });
        return new Promise((resolve, reject) => {
            let done = false;
            const finish = (settle, value) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                offEvent();
                offClose();
                abort?.removeEventListener('abort', onAbort);
                settle(value);
            };
            const offEvent = Relay.onEvent(Event_ => {
                if (Event_.event === RELAY_EVENTS.DISCONNECTED) {
                    finish(reject, new BleDisconnectedError('The device dropped the connection during the handshake'));
                } else if (Event_.event === RELAY_EVENTS.VALUE && Event_.data?.characteristic === _C2) {
                    const Data_ = _fromBase64(Event_.data.data);
                    if (BtpCodec.isHandshakeResponse(Data_)) finish(resolve, Data_);
                }
            });
            const offClose = Relay.onClose(reason => finish(reject, _lost(reason)));
            const timer = setTimeout(() => finish(reject, new BleError('The device did not answer the Bluetooth handshake')),
                Number(MatterBle.BTP_CONN_RSP_TIMEOUT));
            const onAbort = () => finish(reject, new AbortedError('The Bluetooth handshake was stopped'));
            if (abort?.aborted) { onAbort(); return; }
            abort?.addEventListener('abort', onAbort, { once: true });
            (async () => {
                await Relay.request(RELAY_OPS.WRITE, { characteristic: _C1, data: _toBase64(Request_) });
                await Relay.request(RELAY_OPS.SUBSCRIBE, { characteristic: _C2 });
            })().catch(error => finish(reject, _lost(error)));
        });
    }

    /** A Matter channel to the device, every byte carried by the phone. */
    class PhoneChannel extends BleChannel {
        static async create(Radio, listener, abort) {
            const Relay = Radio.relay;
            const Found_ = await Relay.request(RELAY_OPS.CONNECT, {
                service: _SERVICE, characteristics: [_C1, _C2, _C3],
            }).catch(error => { throw _lost(error); });
            const found = new Set((Found_?.found ?? []).map(uuid => String(uuid).toLowerCase()));
            if (!found.has(_C1) || !found.has(_C2)) {
                Relay.request(RELAY_OPS.DISCONNECT).catch(() => {});
                throw new BleError('The device the phone picked is not a Matter device waiting to pair');
            }
            const segment_size = MatterBle.btpSegmentSizeFromAttMtu(_ATT_MTU_ASKED);
            const Channel = new PhoneChannel(Radio, listener);
            try {
                const Response_ = await _handshake(Relay, segment_size, abort);
                await Channel._adopt(Response_, segment_size);
            } catch (error) {
                Channel._release();
                Relay.request(RELAY_OPS.DISCONNECT).catch(() => {});
                throw error;
            }
            return Channel;
        }

        constructor(Radio, listener) {
            super();
            this._Radio    = Radio;
            this._Relay    = Radio.relay;
            this._listener = listener;
            this._connected    = true;
            this._closing      = false;
            this._session_lost = false;
            this._Session      = undefined;
            this._Renegotiation = undefined;
            this._Lifetime     = new AbortController();
            this._CLOSE_LISTENERS = new Set();
            this._QUEUE        = [];
            this._waiter       = undefined;
            this._iterator_done = false;
            // While renegotiating, C2's values are the handshake's.
            this._routes_values = false;
            this._offEvent = this._Relay.onEvent(Event_ => this._onEvent(Event_));
            this._offClose = this._Relay.onClose(() => this._onLost('the phone went away'));
        }

        get name() {
            return `${this.type}://${this._Radio.address}`;
        }

        get connected() {
            return this._connected;
        }

        get _usable() {
            return !this._closing && !this._session_lost && this._connected;
        }

        _onEvent(Event_) {
            if (Event_.event === RELAY_EVENTS.DISCONNECTED) {
                this._onLost('the device disconnected');
                return;
            }
            if (Event_.event !== RELAY_EVENTS.VALUE || Event_.data?.characteristic !== _C2) return;
            if (!this._routes_values || !this._Session) return;
            this._Session.handleIncomingBleData(_fromBase64(Event_.data.data)).catch(error => {
                this._Radio.log('DEBUG', `Error handling data from the device: ${error?.message ?? error}`);
            });
        }

        _release() {
            this._offEvent?.();
            this._offClose?.();
            this._offEvent = this._offClose = null;
        }

        _onLost(why) {
            if (!this._connected) return;
            this._Radio.log('DEBUG', `Bluetooth channel lost: ${why}`);
            this._connected = false;
            this._routes_values = false;
            this._Lifetime.abort();
            this._release();
            this._terminateIterator();
            for (const listener of this._CLOSE_LISTENERS) listener();
            this._Session?.close().catch(() => {});
            this.emitClosed();
        }

        async _adopt(Response_, segment_size) {
            this._routes_values = false;
            const Session = await BtpSessionHandler.createAsCentral(
                Response_,
                async Data => {
                    try {
                        await this._Relay.request(RELAY_OPS.WRITE, { characteristic: _C1, data: _toBase64(Data) });
                    } catch (error) {
                        throw new BleDisconnectedError(error?.message ?? String(error), { cause: error });
                    }
                },
                async () => {
                    if (!this._connected) return;
                    this._Relay.request(RELAY_OPS.UNSUBSCRIBE, { characteristic: _C2 })
                        .catch(() => {})
                        .then(() => this._Relay.request(RELAY_OPS.DISCONNECT))
                        .catch(() => {});
                },
                async Data => {
                    this._pushMessage(Data);
                    this._listener(this, Data);
                },
                segment_size,
            );
            if (!this._usable) {
                Session.suspend();
                throw new BleDisconnectedError('The channel was lost while the Bluetooth session was set up');
            }
            this._Session = Session;
            Session.closed.once(() => {
                this._session_lost = true;
                this._terminateIterator();
                this.emitClosed();
            });
            Session.stalledAfterHandshake.once(Replay_ => this._startRenegotiation(Replay_));
            this._routes_values = true;
        }

        _startRenegotiation(Replay_) {
            if (this._Renegotiation) return;
            this._Renegotiation = this._renegotiate(Replay_).catch(async error => {
                if (this._closing) return;
                this._Radio.log(this._connected ? 'WARN' : 'DEBUG',
                    `Renegotiating the Bluetooth session failed: ${error?.message ?? error}`);
                await this.close().catch(() => {});
            });
        }

        async _renegotiate(Replay_) {
            this._routes_values = false;
            this._Radio.log('INFO', `The device did not answer any Bluetooth packet; retrying with ${MatterBle.MINIMUM_ATT_MTU}-byte segments`);
            await this._Relay.request(RELAY_OPS.UNSUBSCRIBE, { characteristic: _C2 });
            this._assertUsable();
            const Response_ = await _handshake(this._Relay, MatterBle.MINIMUM_ATT_MTU, this._Lifetime.signal);
            this._assertUsable();
            await this._adopt(Response_, MatterBle.MINIMUM_ATT_MTU);
            this._assertUsable();
            for (const Message of Replay_) await this._Session.sendMatterMessage(Message);
        }

        _assertUsable() {
            if (!this._usable) throw new BleDisconnectedError('The channel was lost while the Bluetooth session was renegotiated');
        }

        async send(Data) {
            await this._Renegotiation;
            if (!this._usable) throw new BleDisconnectedError('Cannot send: the phone is no longer connected to the device');
            if (!this._Session) throw new InternalError('No Bluetooth session');
            await this._Session.sendMatterMessage(Data);
        }

        onClose(listener) {
            this._CLOSE_LISTENERS.add(listener);
            return { close: async () => { this._CLOSE_LISTENERS.delete(listener); } };
        }

        _pushMessage(Message) {
            if (this._waiter) {
                const resolve = this._waiter;
                this._waiter = undefined;
                resolve({ value: Message, done: false });
            } else if (!this._iterator_done) {
                this._QUEUE.push(Message);
            }
        }

        [Symbol.asyncIterator]() {
            return {
                next: () => {
                    if (this._QUEUE.length > 0) return Promise.resolve({ value: this._QUEUE.shift(), done: false });
                    if (this._iterator_done || !this._connected) return Promise.resolve({ value: undefined, done: true });
                    return new Promise(resolve => { this._waiter = resolve; });
                },
            };
        }

        _terminateIterator() {
            if (this._iterator_done) return;
            this._iterator_done = true;
            this._waiter?.({ value: undefined, done: true });
            this._waiter = undefined;
        }

        async close() {
            const was_connected = this._connected;
            this._closing = true;
            this._connected = false;
            this._routes_values = false;
            this._Lifetime.abort();
            this._release();
            this._terminateIterator();
            await this._Session?.close();
            if (was_connected) this._Relay.request(RELAY_OPS.DISCONNECT).catch(() => {});
            this.emitClosed();
        }
    }

    /** Announces the picked device while the library searches. */
    class _Announcer {
        constructor(address, Advert_) {
            this._Peripheral = { address };
            this._Data = _advertBytes(Advert_);
            this._callback = null;
            this._timer = null;
        }

        setDiscoveryCallback(callback) {
            this._callback = callback;
        }

        async startScanning() {
            this._announce();
            if (this._timer) return;
            this._timer = setInterval(() => this._announce(), _ANNOUNCE_MS);
            this._timer.unref?.();
        }

        async stopScanning() {
            clearInterval(this._timer);
            this._timer = null;
        }

        _announce() {
            this._callback?.(this._Peripheral, this._Data);
        }
    }

    /** The phone's side of the transport: one device, the one it picked. */
    class _PhoneCentral {
        constructor(Radio) {
            this._Radio = Radio;
            this._listener = undefined;
            this._Channel = undefined;
        }

        onData(listener) {
            this._listener = listener;
            return { close: async () => { if (this._listener === listener) this._listener = undefined; } };
        }

        async close() {
            await this._Channel?.close();
        }

        supports(type) {
            return type === ChannelType.BLE;
        }

        async openChannel(Address_, Options_ = {}) {
            const { abort } = Options_;
            if (Address_?.peripheralAddress !== this._Radio.address) {
                throw new BleError(`The phone can reach only the device it picked, not ${Address_?.peripheralAddress}`);
            }
            if (!this._listener) throw new InternalError('The Bluetooth transport was not added yet');
            if (this._Channel && !this._Channel.isClosed) throw new BleError('The phone is already connected to the device');
            let Last;
            for (let attempt = 1; attempt <= _CONNECT_TRIES; attempt++) {
                if (abort?.aborted) throw new AbortedError('Connecting through the phone was stopped');
                if (this._Radio.relay.closed) throw _lost(Last ?? new Error('the phone went away'));
                try {
                    this._Channel = await PhoneChannel.create(this._Radio, this._listener, abort);
                    this._Radio.log('INFO', 'Connected to the device through the phone');
                    return this._Channel;
                } catch (error) {
                    if (abort?.aborted || error instanceof AbortedError) throw error;
                    Last = error;
                    this._Radio.log('INFO', `Connecting through the phone failed (try ${attempt}): ${error?.message ?? error}`);
                }
            }
            throw new BleError('The phone could not connect to the device', { cause: Last });
        }
    }

    class PhoneRadio {
        constructor(Relay, Advert_, onLog) {
            this.relay   = Relay;
            this.address = `relay:${Relay.id}`;
            this.searches_for_one = true;
            this._onLog  = onLog;
            this.scanner = new BleScanner(new _Announcer(this.address, Advert_));
            this.centralInterface = new _PhoneCentral(this);
        }

        get peripheralInterface() {
            throw new InternalError('A phone relay is never advertised through');
        }

        log(level, text) {
            this._onLog?.(level, text);
        }
    }

    return { PhoneRadio };
}
