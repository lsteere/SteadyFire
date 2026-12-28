// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER PHONE RADIO — a phone's Bluetooth, lent through its helper app
// ============================================================================
// A radio MatterBluetooth can be lent for one pairing (design/
// Bluetooth_Helper_Design.md). The phone is a generic relay: it listens,
// connects, writes, subscribes and reports what arrives, as it is told, and
// knows nothing about Matter. Everything Matter — the service and characteristic
// ids, the BTP handshake, the session — is here, and the session is the
// library's own (BtpSessionHandler), the one the Pi's radio uses.
//
// ★ THE LIBRARY'S SCANNER DOES THE MATCHING, as with the Pi's radio: the phone
// reports what devices announce. A typed code can match several, and the library
// tries them at once: one channel each, every step naming its device.
//
// ★ IT ANSWERS ONLY A SEARCH FOR ONE DEVICE. A search for every device (the
// background scan for devices waiting to be added) would list the device being
// paired as waiting.
//
// ★ The phone says what packet size the link got; when it does not, what was
// asked for is assumed. A device that stalls on that size is renegotiated at the
// smallest, as the library's Pi channel does.
//
// Structure follows the library's NobleBleChannel (@matter/nodejs-ble), less
// what only noble needs.
// ============================================================================

import { RELAY_OPS, RELAY_EVENTS } from '../../../../shared/Shared.js';

const _ATT_MTU_ASKED   = 247;
const _ATT_MTU_MIN     = 23;
const _ATT_MTU_MAX     = 517;
// Devices a helper app may report in one pairing; a real room has a handful.
const _HEARD_MAX       = 256;
const _DEVICE_ID_MAX   = 64;
const _NAME_SHOWN_MAX  = 40;
const _CONNECT_TRIES   = 3;
const _DISCRIMINATOR_MASK = 0x0fff;

let _Classes = null;

/** The service whose data says a device is waiting to be paired. */
export const advertService = (Lib) => Lib.MatterBle.SERVICE_UUID.toLowerCase();

/**
 * One device a helper app heard, checked: what it reports is not trusted.
 *
 * @returns {?{device: string, name: ?string, rssi: *, Data_: Uint8Array}}
 */
function _checkAdvert(Lib, { device, name, rssi, service_data } = {}) {
    const data = service_data?.[advertService(Lib)];
    if (typeof device !== 'string' || device === '' || device.length > _DEVICE_ID_MAX || typeof data !== 'string') return null;
    return { device, name: typeof name === 'string' ? name : null, rssi, Data_: new Uint8Array(Buffer.from(data, 'base64')) };
}

/**
 * A device waiting to be paired that a helper app heard, as the library's scanner
 * describes one; null for anything else.
 *
 * @param {object} Lib
 * @param {object} Advert_ RELAY_EVENTS.ADVERT's data
 */
export function readPhoneAdvert(Lib, Advert_) {
    const Heard_ = _checkAdvert(Lib, Advert_ ?? {});
    if (!Heard_) return null;
    try {
        const { discriminator, vendorId, productId } = Lib.BtpCodec.decodeBleAdvertisementServiceData(Heard_.Data_);
        return {
            deviceIdentifier: Heard_.device,
            D:  discriminator & _DISCRIMINATOR_MASK,
            VP: `${vendorId}+${productId}`,
            CM: 1,
            DN: Heard_.name,
            addresses: [{ type: 'ble', peripheralAddress: Heard_.device }],
        };
    } catch {
        return null;
    }
}

/**
 * A phone's Bluetooth, as a radio for MatterBluetooth.lend.
 *
 * @param {object} Lib      - the loaded library
 * @param {object} Relay    - from App.BluetoothRelay: { id, request, onEvent, onClose }
 * @param {object} Hooks_ - onLog(level, text); onUnusable(error) when the phone
 *        cannot look for devices at all; isWanted(discriminator) for a device it heard
 */
export function createPhoneRadio(Lib, Relay, Hooks_) {
    _Classes ??= _define(Lib);
    return new _Classes.PhoneRadio(Relay, Hooks_);
}

function _define(Lib) {
    const { BleChannel, BleScanner, BtpCodec, BtpSessionHandler, MatterBle, ChannelType,
            BleError, BleDisconnectedError, AbortedError, InternalError, Bytes } = Lib;

    // The phone names services and characteristics in lower case.
    const _SERVICE = advertService(Lib);
    const _C1      = MatterBle.C1_CHARACTERISTIC_UUID.toLowerCase();
    const _C2      = MatterBle.C2_CHARACTERISTIC_UUID.toLowerCase();
    const _C3      = MatterBle.C3_CHARACTERISTIC_UUID.toLowerCase();

    const _toBase64   = Data => Buffer.from(Bytes.of(Data)).toString('base64');
    const _fromBase64 = text => new Uint8Array(Buffer.from(String(text ?? ''), 'base64'));

    /** The discriminator a device announces; null when it is not waiting to be paired. */
    function _discriminatorOf(Data_) {
        try {
            return BtpCodec.decodeBleAdvertisementServiceData(Data_).discriminator & _DISCRIMINATOR_MASK;
        } catch {
            return null;
        }
    }

    /** A relay failure, as the library's own kind: the device is out of reach. */
    function _lost(error) {
        return error instanceof BleError ? error
            : new BleDisconnectedError(`The phone lost the device: ${error?.message ?? error}`, { cause: error });
    }

    /** Is this event from `device`? */
    const _isFrom = (Event_, device) => Event_.data?.device === device;

    /**
     * Ask the phone to connect. Stopped, it lets go at once: the library waits
     * for every device it was trying, and a device out of reach takes its full
     * time to say so.
     */
    function _connect(Relay, Args_, abort) {
        return new Promise((resolve, reject) => {
            const onAbort = () => {
                Relay.request(RELAY_OPS.DISCONNECT, { device: Args_.device }).catch(() => {});
                reject(new AbortedError('Connecting through the phone was stopped'));
            };
            if (abort?.aborted) { reject(new AbortedError('Connecting through the phone was stopped')); return; }
            abort?.addEventListener('abort', onAbort, { once: true });
            Relay.request(RELAY_OPS.CONNECT, Args_)
                .then(resolve, error => reject(_lost(error)))
                .finally(() => abort?.removeEventListener('abort', onAbort));
        });
    }

    /** The ATT MTU a connect answered with, or what was asked for when it did not say. */
    function _attMtuOf(Found_) {
        const mtu = Found_?.mtu;
        return Number.isInteger(mtu) && mtu >= _ATT_MTU_MIN && mtu <= _ATT_MTU_MAX ? mtu : _ATT_MTU_ASKED;
    }

    /**
     * Write the handshake request and wait for the device's answer on C2.
     *
     * @returns {Promise<Uint8Array>} the handshake response
     */
    function _handshake(Relay, device, segment_size, abort) {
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
                if (!_isFrom(Event_, device)) return;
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
                await Relay.request(RELAY_OPS.WRITE, { device, characteristic: _C1, data: _toBase64(Request_) });
                await Relay.request(RELAY_OPS.SUBSCRIBE, { device, characteristic: _C2 });
            })().catch(error => finish(reject, _lost(error)));
        });
    }

    /** A Matter channel to the device, every byte carried by the phone. */
    class PhoneChannel extends BleChannel {
        static async create(Radio, device, listener, abort) {
            const Relay = Radio.relay;
            const Found_ = await _connect(Relay, {
                device, service: _SERVICE, characteristics: [_C1, _C2, _C3], mtu: _ATT_MTU_ASKED,
            }, abort);
            const found = new Set((Found_?.found ?? []).map(uuid => String(uuid).toLowerCase()));
            if (!found.has(_C1) || !found.has(_C2)) {
                Relay.request(RELAY_OPS.DISCONNECT, { device }).catch(() => {});
                throw new BleError('The device the phone reached is not a Matter device waiting to pair');
            }
            const segment_size = MatterBle.btpSegmentSizeFromAttMtu(_attMtuOf(Found_));
            const Channel = new PhoneChannel(Radio, device, listener);
            try {
                const Response_ = await _handshake(Relay, device, segment_size, abort);
                await Channel._adopt(Response_, segment_size);
            } catch (error) {
                Channel._release();
                Relay.request(RELAY_OPS.DISCONNECT, { device }).catch(() => {});
                throw error;
            }
            return Channel;
        }

        constructor(Radio, device, listener) {
            super();
            this._Radio    = Radio;
            this._device   = device;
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
            return `${this.type}://${this._Radio.address}/${this._device}`;
        }

        get connected() {
            return this._connected;
        }

        get _usable() {
            return !this._closing && !this._session_lost && this._connected;
        }

        _onEvent(Event_) {
            if (!_isFrom(Event_, this._device)) return;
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
                        await this._Relay.request(RELAY_OPS.WRITE, { device: this._device, characteristic: _C1, data: _toBase64(Data) });
                    } catch (error) {
                        throw new BleDisconnectedError(error?.message ?? String(error), { cause: error });
                    }
                },
                async () => {
                    if (!this._connected) return;
                    this._Relay.request(RELAY_OPS.UNSUBSCRIBE, { device: this._device, characteristic: _C2 })
                        .catch(() => {})
                        .then(() => this._Relay.request(RELAY_OPS.DISCONNECT, { device: this._device }))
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
            await this._Relay.request(RELAY_OPS.UNSUBSCRIBE, { device: this._device, characteristic: _C2 });
            this._assertUsable();
            const Response_ = await _handshake(this._Relay, this._device, MatterBle.MINIMUM_ATT_MTU, this._Lifetime.signal);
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
            if (was_connected) this._Relay.request(RELAY_OPS.DISCONNECT, { device: this._device }).catch(() => {});
            this.emitClosed();
        }
    }

    /** Reports what the helper app hears while the library searches. */
    class _Listener {
        constructor(Radio) {
            this._Radio = Radio;
            this._callback = null;
            this._offEvent = Radio.relay.onEvent(Event_ => {
                if (Event_.event === RELAY_EVENTS.ADVERT) this._heard(Event_.data ?? {});
            });
        }

        setDiscoveryCallback(callback) {
            this._callback = callback;
        }

        // Asked again whenever a search starts; a phone already scanning goes on.
        async startScanning() {
            try {
                await this._Radio.relay.request(RELAY_OPS.SCAN, { services: [_SERVICE] });
            } catch (error) {
                this._Radio.unusable(error);
                throw _lost(error);
            }
        }

        async stopScanning() {
            if (!this._Radio.relay.closed) await this._Radio.relay.request(RELAY_OPS.STOP_SCAN);
        }

        // The phone's socket outlives one pairing: a visit can pair several.
        release() {
            this._offEvent();
        }

        _heard(Event_) {
            const Heard_ = _checkAdvert(Lib, Event_);
            if (!Heard_) return;
            const address = this._Radio.hear(Heard_.device, Heard_.name, Heard_.rssi, Heard_.Data_);
            if (address !== null) this._callback?.({ address }, Heard_.Data_);
        }
    }

    /** The phone's side of the transport: one channel per device. */
    class _PhoneCentral {
        constructor(Radio) {
            this._Radio = Radio;
            this._listener = undefined;
            // device address -> its channel, and the ones on their way
            this._CHANNELS = new Map();
            this._CONNECTING = new Set();
        }

        onData(listener) {
            this._listener = listener;
            return { close: async () => { if (this._listener === listener) this._listener = undefined; } };
        }

        async close() {
            await Promise.all([...this._CHANNELS.values()].map(Channel => Channel.close()));
        }

        supports(type) {
            return type === ChannelType.BLE;
        }

        async openChannel(Address_, Options_ = {}) {
            const { abort } = Options_;
            const address = Address_?.peripheralAddress;
            const device = this._Radio.deviceAt(address);
            if (device === undefined) throw new BleError(`The phone has not found a device at ${address}`);
            if (!this._listener) throw new InternalError('The Bluetooth transport was not added yet');
            const Open = this._CHANNELS.get(address);
            if (this._CONNECTING.has(address) || (Open && !Open.isClosed)) {
                throw new BleError('The phone is already connected to the device');
            }
            this._CONNECTING.add(address);
            try {
                return await this._open(address, device, abort);
            } finally {
                this._CONNECTING.delete(address);
            }
        }

        async _open(address, device, abort) {
            let Last;
            for (let attempt = 1; attempt <= _CONNECT_TRIES; attempt++) {
                if (abort?.aborted) throw new AbortedError('Connecting through the phone was stopped');
                if (this._Radio.relay.closed) throw _lost(Last ?? new Error('the phone went away'));
                try {
                    const Channel = await PhoneChannel.create(this._Radio, device, this._listener, abort);
                    this._CHANNELS.set(address, Channel);
                    this._Radio.log('INFO', 'Connected to the device through the phone');
                    return Channel;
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
        constructor(Relay, { onLog, onUnusable, isWanted } = {}) {
            this.relay   = Relay;
            this.address = `relay:${Relay.id}`;
            this.searches_for_one = true;
            this._onLog  = onLog;
            this._onUnusable = onUnusable;
            this._isWanted = isWanted;
            // our address for a device -> the phone's own name for it
            this._DEVICES = new Map();
            this._Source = new _Listener(this);
            this.scanner = new BleScanner(this._Source);
            this.centralInterface = new _PhoneCentral(this);
        }

        /** The phone is taken back: listen no more. */
        release() {
            this._Source.release();
        }

        /** The phone heard a device. @returns {?string} its address here; null past the limit */
        hear(device, name, rssi, Data_) {
            const address = `${this.address}/${device}`;
            if (!this._DEVICES.has(address)) {
                if (this._DEVICES.size >= _HEARD_MAX) return null;
                this._DEVICES.set(address, device);
                const discriminator = _discriminatorOf(Data_);
                if (discriminator !== null) this.relay.noteHeard(!!this._isWanted?.(discriminator));
                this.log('INFO', `The phone hears "${String(name || '(no name)').slice(0, _NAME_SHOWN_MAX)}" (${device}, ${Number(rssi) || '?'} dBm)`);
            }
            return address;
        }

        /** The phone's name for a device; undefined when there is none. */
        deviceAt(address) {
            return this._DEVICES.get(address);
        }

        /** The phone refused to look: nothing will be found through it. */
        unusable(error) {
            this.log('WARN', `The phone cannot look for devices: ${error?.message ?? error}`);
            this._onUnusable?.(new Error(
                'The phone could not look for the device. Check that Bluetooth is on and that the helper app may use it, then try again.',
                { cause: error }));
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
