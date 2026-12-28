// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER BLUETOOTH — the one Bluetooth the library sees, over a list of radios
// ============================================================================
// matter.js takes ONE `Ble` from its environment: a scanner, a central transport
// and a peripheral interface. It keeps only the FIRST Bluetooth scanner it is
// given (`ScannerSet.scannerFor` is first by type), so a second radio — the
// phone, relayed through its helper app — cannot sit beside the Pi's. It has to sit
// behind the same `Ble`, and this is that `Ble`.
//
// Scanning asks the radios and merges what they hear. Connecting goes to the
// radio that heard the address: each radio's transport can only reach the
// devices its own scanner found.
//
// ★★ WHILE A PHONE IS LENT, IT IS THE ONLY RADIO THAT FINDS OR CONNECTS
// (design/Phone_Bluetooth_Design.md D8). The person chose the phone for a
// reason, usually that the Pi is out of range, and two radios racing one device
// would give a failure two causes. It holds for the whole server, not one
// pairing: the library's searches do not say which pairing they are for.
// Stopping, forgetting and closing still reach every radio, so a search the
// Pi began before the phone arrived can still be stopped.
//
// ★ A server with no radio of its own still has this, with no radios: the
// controller's Bluetooth is always on, and finds nothing until a phone is lent.
//
// ★ The library loads lazily (MatterFabric._importLibrary), so this file cannot
// import `Ble` to extend it. The class is defined from the loaded library the
// first time one is asked for.
// ============================================================================

let _BluetoothClass = null;

/**
 * The Bluetooth matter.js uses, over the server's own radios (none or one).
 * Phones are lent to it later, one per pairing (lend / withdraw).
 *
 * @param {object} Lib - the loaded library (MatterFabric._importLibrary)
 * @param {object[]} Radios_ - each a library `Ble`
 * @param {Function} [onLog] - (text)
 */
export function createBluetooth(Lib, Radios_, onLog) {
    _BluetoothClass ??= _defineBluetooth(Lib);
    return new _BluetoothClass(Radios_, onLog);
}

function _defineBluetooth({ Ble, BleError, ChannelType, ServerAddress }) {

    /** The radio's own Bluetooth address of a device record, or null. */
    function _bleAddressOf(Address_) {
        return ServerAddress.isBle(Address_) ? Address_.peripheralAddress : null;
    }

    /** A search for every device rather than one. */
    function _isOpenSearch(Identifier) {
        return !Identifier || Object.keys(Identifier).length === 0;
    }

    class MatterBluetooth extends Ble {
        constructor(Radios_ = [], onLog = null) {
            super();
            this._onLog = onLog;
            this._Radios = [...Radios_];
            // key -> a lent radio
            this._LENT = new Map();
            // peripheralAddress -> the radio that heard it.
            this._RADIO_OF = new Map();
            // The library's listeners for incoming data, held so a radio lent
            // later is given them too.
            this._LISTENERS = new Set();
            this._Scanner = new _Scanner(this);
            this._Central = new _Central(this);
        }

        get scanner()             { return this._Scanner; }
        get centralInterface()    { return this._Central; }
        // A controller never advertises itself; kept for the contract.
        get peripheralInterface() { return this._Radios[0]?.peripheralInterface; }

        /** The radios that find and connect now (D8). */
        radios() {
            return this._LENT.size > 0 ? [...this._LENT.values()] : [...this._Radios];
        }

        /** Every radio, for stopping, forgetting and closing. */
        allRadios() {
            return [...this._Radios, ...this._LENT.values()];
        }

        /**
         * Lend a radio for a while (a phone, for one pairing).
         *
         * @param {string} key
         * @param {object} Radio - Ble-shaped; `searches_for_one` keeps it out of
         *        searches for every device
         */
        lend(key, Radio) {
            if (this._LENT.has(key)) throw new Error(`Radio ${key} is already lent`);
            this._LENT.set(key, Radio);
            for (const Listener of this._LISTENERS) Listener.attach(Radio);
        }

        /** Take a lent radio back, and let go of what it heard. */
        async withdraw(key) {
            const Radio = this._LENT.get(key);
            if (!Radio) return;
            this._LENT.delete(key);
            for (const [address, Owner] of this._RADIO_OF) {
                if (Owner === Radio) this._RADIO_OF.delete(address);
            }
            for (const Listener of this._LISTENERS) await Listener.detach(Radio);
            await Promise.all([Radio.scanner.close(), Radio.centralInterface.close()]);
        }

        /** Remember which radio heard a device, so a connection goes back through it. */
        noteHeard(Radio, Device_) {
            for (const Address_ of Device_?.addresses ?? []) {
                const address = _bleAddressOf(Address_);
                if (address !== null) this._RADIO_OF.set(address, Radio);
            }
            return Device_;
        }

        forgetHeard(Addresses_) {
            for (const Address_ of Addresses_ ?? []) {
                const address = _bleAddressOf(Address_);
                if (address !== null) this._RADIO_OF.delete(address);
            }
        }

        /**
         * Drop what EVERY radio remembers hearing, lent or not: from one device
         * (Identifier: its discriminator), or from all of them ({}). The
         * library's own clean-up after a pairing cannot reach the Pi's record
         * when a phone paired: it matches vendor + product, which a phone
         * cannot read.
         */
        forgetDevice(Identifier = {}) {
            for (const Radio of this.allRadios()) {
                const Addresses_ = Radio.scanner.getDiscoveredCommissionableDevices(Identifier)
                    .flatMap(Device_ => Device_.addresses ?? []);
                if (Addresses_.length === 0) continue;
                Radio.scanner.forgetCommissionedDevice?.(Addresses_);
                this.forgetHeard(Addresses_);
            }
        }

        radioFor(Address_) {
            const Radios_ = this.radios();
            const address = _bleAddressOf(Address_);
            const Heard = address !== null ? this._RADIO_OF.get(address) : undefined;
            const Radio = Heard && Radios_.includes(Heard) ? Heard : Radios_[0];
            if (!Radio) throw new BleError('There is no Bluetooth radio to reach the device with');
            return Radio;
        }

        /**
         * How strongly our own radio heard the device it is about to connect to,
         * beside the outcome that follows it in the log: whether the server could
         * tell that a device is close enough is to be decided from these.
         */
        logSignal(Radio, Address_) {
            const address = _bleAddressOf(Address_);
            if (address === null || !this._Radios.includes(Radio)) return;
            try {
                const rssi = Radio.scanner.getDiscoveredDevice?.(address)?.peripheral?.rssi;
                if (Number.isInteger(rssi)) this._onLog?.(`The server's Bluetooth heard ${address} at ${rssi} dBm; connecting`);
            } catch {
                // no longer on file; the connection says so itself
            }
        }

        searchRadios(Identifier) {
            const Radios_ = this.radios();
            return _isOpenSearch(Identifier) ? Radios_.filter(Radio => !Radio.searches_for_one) : Radios_;
        }
    }

    /** The radios' scanners, as one. */
    class _Scanner {
        constructor(Owner) {
            this._Owner = Owner;
            this.type = ChannelType.BLE;
        }

        async findCommissionableDevicesContinuously(Identifier, callback, Timeout, cancelSignal) {
            const Owner = this._Owner;
            const Lists_ = await Promise.all(Owner.searchRadios(Identifier).map(Radio =>
                Radio.scanner.findCommissionableDevicesContinuously(
                    Identifier,
                    Device_ => callback(Owner.noteHeard(Radio, Device_)),
                    Timeout,
                    cancelSignal,
                ).then(Found_ => Found_.map(Device_ => Owner.noteHeard(Radio, Device_)))));
            return Lists_.flat();
        }

        getDiscoveredCommissionableDevices(Identifier) {
            const Owner = this._Owner;
            return Owner.searchRadios(Identifier).flatMap(Radio =>
                Radio.scanner.getDiscoveredCommissionableDevices(Identifier)
                    .map(Device_ => Owner.noteHeard(Radio, Device_)));
        }

        cancelCommissionableDeviceDiscovery(Identifier, resolvePromise) {
            for (const Radio of this._Owner.allRadios()) {
                Radio.scanner.cancelCommissionableDeviceDiscovery(Identifier, resolvePromise);
            }
        }

        forgetCommissionedDevice(Addresses_, Identity_) {
            for (const Radio of this._Owner.allRadios()) {
                Radio.scanner.forgetCommissionedDevice?.(Addresses_, Identity_);
            }
            this._Owner.forgetHeard(Addresses_);
        }

        async close() {
            await Promise.all(this._Owner.allRadios().map(Radio => Radio.scanner.close()));
        }
    }

    /** One of the library's data listeners, given to every radio. */
    class _Listener {
        constructor(listener) {
            this._listener = listener;
            this._BY_RADIO = new Map();
        }

        attach(Radio) {
            this._BY_RADIO.set(Radio, Radio.centralInterface.onData(this._listener));
        }

        async detach(Radio) {
            const Handle = this._BY_RADIO.get(Radio);
            this._BY_RADIO.delete(Radio);
            await Handle?.close();
        }

        async close() {
            await Promise.all([...this._BY_RADIO.keys()].map(Radio => this.detach(Radio)));
        }
    }

    /** The radios' central transports, as one; a connection goes to the radio that heard it. */
    class _Central {
        constructor(Owner) {
            this._Owner = Owner;
        }

        onData(listener) {
            const Owner = this._Owner;
            const Listener = new _Listener(listener);
            for (const Radio of Owner.allRadios()) Listener.attach(Radio);
            Owner._LISTENERS.add(Listener);
            return {
                close: async () => {
                    Owner._LISTENERS.delete(Listener);
                    await Listener.close();
                },
            };
        }

        async close() {
            await Promise.all(this._Owner.allRadios().map(Radio => Radio.centralInterface.close()));
        }

        supports(type, address) {
            return this._Owner.radios().some(Radio => Radio.centralInterface.supports(type, address));
        }

        async openChannel(Address_, Options_) {
            const Radio = this._Owner.radioFor(Address_);
            this._Owner.logSignal(Radio, Address_);
            return Radio.centralInterface.openChannel(Address_, Options_);
        }
    }

    return MatterBluetooth;
}
