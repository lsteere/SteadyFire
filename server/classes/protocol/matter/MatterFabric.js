// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER FABRIC — @matter/main, running in this process
// ============================================================================
// Starts the library, opens the store, and watches the devices. Reports what it
// sees through the handlers it is given; it knows nothing of the app.
//
// ★ NOTHING FROM THE LIBRARY IS IMPORTED AT THE TOP OF THIS FILE. Importing it
// reads process.env and process.argv on the spot, so both have to be right first
// (_importLibrary), and a server with this switched off never loads it at all.
//
// ★ AN OBSERVER MUST NOT THROW. These observables belong to the library and
// rethrow: a throw starves its own listeners, and the decommission event fires
// inside a transaction. Every handler runs through _guard.
// ============================================================================

import fs   from 'fs';
import path from 'path';
import { log, isDebug } from '../../../../shared/Utils.js';
import { NAME as BRAND } from '../../../../shared/Brand.js';
import { clusterValues, fromAppValue, toAppValue } from './MatterValues.js';
import { advertFields, waitingOnNetwork } from './MatterCommissioning.js';
import { createBluetooth } from './MatterBluetooth.js';
import { pairingSearch } from './MatterPairingSearch.js';
import { createPhoneRadio } from './MatterPhoneRadio.js';
import { isAnotherServer, describeProcess } from '../../host/InstanceLock.js';

const _ADMIN_NODE_ID     = 112233n;

// Matter's limit on a fabric label, in UTF-8 bytes.
const _LABEL_MAX_BYTES   = 32;

/**
 * What a device's other apps call this server: the brand and something no
 * other server of ours carries — its server name, else a code from its own
 * fabric id (the first four hex digits of the compressed id).
 *
 * ★★ A DEVICE REFUSES A NAME ANOTHER OF ITS APPS HAS. Matter requires every
 * fabric label on a device to differ, and every server had the bare brand: the
 * second server to pair a device got LabelConflict (status 10) and no label at
 * all, so the device's Share sheet on the first named it by its maker id —
 * Matter's test id, "Test Vendor" (2026-12-11, dev and tst).
 *
 * @param {?string} server_name  config.server_name, already through serverName()
 * @param {?bigint} global_id    the fabric's compressed id, once it is open
 * @returns {string}
 */
export function fabricLabel(server_name, global_id) {
    const code = global_id != null ? BigInt(global_id).toString(16).toUpperCase().padStart(16, '0').slice(0, 4) : null;
    const tail = server_name ?? code;
    if (!tail) return BRAND;
    let label = `${BRAND} ${tail}`;
    while (Buffer.byteLength(label, 'utf8') > _LABEL_MAX_BYTES) label = label.slice(0, -1);
    return label.trim();
}
const _READ_TIMEOUT_MS   = 30000;
// Opening a window is two commands; a sleepy device may take a wake-up for each.
const _WINDOW_TIMEOUT_MS = 60000;
const _RENEW_WAIT_MS     = 5000;
const _OTA_PROVIDER_ID   = 'ota-provider';
const _AGGREGATOR_DEVICE_TYPE = 14;
const _DESCRIPTOR_CLUSTER     = 29;
const _DEVICE_TYPE_LIST       = 0;
const _SCAN_SECONDS      = 3;
const _SEED_WAIT_MS      = 60000;

// The drivers the existing store was written with, read when the library loads.
const _STORAGE_DRIVER      = 'wal';
const _STORAGE_BLOB_DRIVER = 'dir';

// The files the library guards each store folder with.
const _LOCK_FILE = 'matter.lock';
const _PID_FILE  = 'matter.pid';

/**
 * Remove the locks a server left when it did not shut down — a crash, a power
 * cut, a disk copied while it ran.
 *
 * ★ The library calls a lock stale only when the process id it records is
 * dead. After a reboot that id often belongs to something else (otbr-agent, on
 * 2026-11-13), so the library calls the store held on every retry and Matter
 * stays down until someone deletes the files.
 *
 * Cleared unless the recorded id can be another server: the rule is
 * InstanceLock's, shared with the server's own lock. Ours is the library's to
 * manage.
 */
function _clearStaleLocks(app, storage_path) {
    let Entries_;
    try {
        Entries_ = fs.readdirSync(storage_path, { withFileTypes: true });
    } catch {
        return;
    }
    for (const Entry of Entries_) {
        if (!Entry.isDirectory()) continue;
        const dir      = path.join(storage_path, Entry.name);
        const pid_path = path.join(dir, _PID_FILE);
        let pid;
        try {
            pid = parseInt(fs.readFileSync(pid_path, 'utf8'), 10);
        } catch {
            continue;
        }
        if (pid === process.pid || isAnotherServer(pid)) continue;
        fs.rmSync(path.join(dir, _LOCK_FILE), { force: true });
        fs.rmSync(pid_path, { force: true });
        log(app, 'WARN', 'MatterFabric.open',
            `Cleared the lock on ${Entry.name} left by a server that did not shut down: ${describeProcess(pid)}`);
    }
}

// The library puts no limit on how long a request waits for a device.
async function _within(Work, timeout_ms, message) {
    let timer;
    const Timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeout_ms);
    });
    try {
        return await Promise.race([Work, Timeout]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * A log value with every byte string replaced by its length, before matter.js
 * renders it. ★ At INFO the library prints each command's and write's fields,
 * so a Door Lock SetCredential carries the access-code PIN as hex — and every
 * log line is a stored system_log row. Bytes are where PINs, keys and
 * certificates live, so all of them go, whatever the cluster.
 *
 * Walks what LogFormat walks: Diagnostic wrappers (presentation kept), lazy
 * values (functions), arrays and plain objects. Any other class instance is
 * left as it is, so it renders exactly as before.
 */
function _redactBytes(Value, Bytes, Diagnostic, depth = 0) {
    if (Value === null || Value === undefined || depth > 12) return Value;
    if (Bytes.isBytes(Value)) return `‹${Value.byteLength} bytes›`;
    if (typeof Value === 'function') return _redactBytes(Value(), Bytes, Diagnostic, depth + 1);
    if (typeof Value !== 'object') return Value;
    if (Array.isArray(Value)) return Value.map(Item => _redactBytes(Item, Bytes, Diagnostic, depth + 1));
    if (Diagnostic.value in Value) {
        // Named, not spread: a class can supply either one from its prototype.
        const Out = { [Diagnostic.value]: _redactBytes(Value[Diagnostic.value], Bytes, Diagnostic, depth + 1) };
        if (Diagnostic.presentation in Value) Out[Diagnostic.presentation] = Value[Diagnostic.presentation];
        return Out;
    }
    const Proto = Object.getPrototypeOf(Value);
    if (Proto !== Object.prototype && Proto !== null) return Value;
    const Out = {};
    for (const key of Object.keys(Value)) Out[key] = _redactBytes(Value[key], Bytes, Diagnostic, depth + 1);
    if (Diagnostic.presentation in Value) Out[Diagnostic.presentation] = Value[Diagnostic.presentation];
    return Out;
}

// The store's folder, the same on every server.
export const MATTER_STORE_NAME = 'fabric';

export class MatterFabric {

    /**
     * @param {object} app
     * @param {object} Config_    - { storage_path, store, fabric_id, vendor_id, bluetooth_hci }
     * @param {object} Handlers_  - onAttribute, onClusterEvent, onPeerChange, onPeerAdded, onPeerRemoved, onSubscriptionLive
     */
    constructor(app, Config_, Handlers_) {
        this.app       = app;
        this._Config   = Config_;
        this._Handlers = Handlers_;
        this._Lib      = null;
        this._Node     = null;
        this._Fabric   = null;
        this._REMOVING = new WeakSet();   // peers this server is unpairing itself
        // Peers whose changes are passed on. A peer's first report repeats every
        // attribute it has, which is a seed rather than news, so it starts here
        // only once that report is done. onPeerChange then has it re-read whole.
        this._REPORTING = new WeakSet();
        // Commissioned peers being watched -> node_id. A removed peer no longer
        // has an address to ask.
        this._WATCHED = new WeakMap();
        // One per process, kept across open()s (see _bluetooth).
        this._Bluetooth = null;
    }

    get ble_enabled() {
        return this.bluetooth_hci !== null;
    }

    get bluetooth_hci() {
        return this._Config.bluetooth_hci ?? null;
    }

    /** Takes effect the next time the fabric opens. */
    set bluetooth_hci(hci_id) {
        this._Config.bluetooth_hci = hci_id;
    }

    get storage_path() {
        return this._Config.storage_path;
    }

    /**
     * The registry's certificates and vendor names, seeded with the copy that ships
     * in the package so neither waits on the internet. Once per environment: they
     * outlive a close and reopen.
     *
     * ★ NEVER FROM GITHUB. The library also reads the Matter project's test
     * certificates from GitHub's API, one file at a time: 19 lookups at every
     * start and every day, of the 60 an hour GitHub allows an internet
     * connection. Three restarts used them up, and checking for a new version of
     * this server was refused (prd, 2026-12-19). The copy in the package has
     * them all but two, which the library cannot read and drops.
     */
    _startDclServices(Env) {
        const { DclCertificateService, DclVendorInfoService, Dcl_Data } = this._Lib;
        if (!Env.maybeGet(DclCertificateService)) {
            new DclCertificateService(Env.root, {
                fetchTestCertificates:   true,
                fetchGithubCertificates: false,
                seed: {
                    paaRoots:  Dcl_Data.paaRoots({ includeTest: true }),
                    cdSigners: Dcl_Data.cdSigners({ includeTest: true }),
                },
            });
        }
        if (!Env.maybeGet(DclVendorInfoService)) {
            new DclVendorInfoService(Env.root, { seed: { vendors: Dcl_Data.vendors({ includeTest: false }) } });
        }
    }

    // They hold stores open under the same folder, which a backup copies while the
    // library is closed, and which a clean exit has to let go of.
    async _closeDclServices() {
        if (!this._Lib) return;
        const { Environment, DclCertificateService, DclVendorInfoService, DclOtaUpdateService } = this._Lib;
        const Root = Environment.default.root;
        for (const Type of [DclOtaUpdateService, DclVendorInfoService, DclCertificateService]) {
            if (Root.maybeGet(Type)) await Root.close(Type);
        }
    }

    get library() {
        return this._Lib;
    }

    get otaProvider() {
        return this._Provider;
    }

    /** The library's service for what the registry offers and what is stored here. */
    async otaUpdateService() {
        const Service = await this._Node.act(Agent => Agent.get(this._Lib.DclBehavior).otaUpdateService);
        await Service.construction;
        return Service;
    }

    /**
     * Drop what earlier scans heard from this device, so pairing uses only an address
     * it announces from now.
     *
     * ★ A device can change its Bluetooth address every time it enters pairing mode,
     * and our once-a-minute scan keeps the old ones on file for many minutes (they age
     * only while listening). Pairing then races a connection to every one of them. It
     * picked the right address and the device still fell silent part way through, 2
     * times in 2 with old addresses on file, and paired 2 times in 2 once they were
     * cleared. Why the race upsets the device is not known.
     */
    //
    // Asked of EVERY radio (MatterBluetooth.forgetDevice), whichever pairs.
    _forgetBluetoothRecords({ longDiscriminator, shortDiscriminator }) {
        if (longDiscriminator === undefined && shortDiscriminator === undefined) return;
        const Identifier = longDiscriminator !== undefined ? { longDiscriminator } : { shortDiscriminator };
        this._Bluetooth?.forgetDevice(Identifier);
    }

    /**
     * Pair a device, and return it once it has reported itself.
     *
     * @param {object} Options_ - from MatterCommissioning.pairingOptions
     * @returns {Promise<object>} the commissioned peer
     */
    async commission(Options_) {
        this._forgetBluetoothRecords(Options_);
        const Peer = await pairingSearch(this._Lib, this._Node, Options_);

        if (!Peer.lifecycle.isSeeded) {
            await new Promise(resolve => {
                const timer = setTimeout(done, _SEED_WAIT_MS);
                function done() {
                    clearTimeout(timer);
                    Peer.lifecycle.seeded.off(done);
                    resolve();
                }
                Peer.lifecycle.seeded.on(done);
            });
        }

        this._watchPeer(Peer);
        this._REPORTING.add(Peer);
        this._guard('peer added', () => this._Handlers.onPeerAdded?.(this.nodeIdOf(Peer)));
        return Peer;
    }

    /**
     * Unpair a device. A reachable one is told to drop the fabric, or it never
     * pairs again without a factory reset. One that cannot be told only goes from
     * here, and keeps thinking it is paired.
     *
     * @returns {Promise<boolean>} whether the device itself was told
     */
    async removePeer(Peer) {
        this._REMOVING.add(Peer);
        if (this.isAvailable(Peer)) {
            try {
                await Peer.decommission();
                return true;
            } catch (error) {
                log(this.app, 'WARN', 'MatterFabric.removePeer', `Could not tell the device: ${error.message}`);
            }
        }
        await Peer.delete();
        return false;
    }

    /**
     * One scan for devices waiting to pair, on the network and over Bluetooth, where
     * a sealed device announces itself until it has a network to join.
     *
     * @returns {Promise<object[]>} advertisements, the newest of each device
     */
    async discoverCommissionable() {
        const { Seconds, CommissioningClient, MdnsService } = this._Lib;
        // ★★ ONLY WHAT IS HEARD DURING THIS SCAN (user, 2026-11-30): a device
        // waiting to be added is one announcing itself NOW. The library's
        // Bluetooth scanner also reports what it remembers, and forgets only
        // after 60 s of LISTENING — 3 s a minute here, so ~20 minutes — which
        // kept a paired device's card on Home. Cleared first, so this scan
        // reports only what it hears; App.Discovery's missed-scan allowance
        // keeps a card from flickering. Never during a pairing: the adapter
        // does not scan while one runs.
        this._Bluetooth?.forgetDevice({});
        const Found_ = await this._Node.peers.discover({
            timeout: Seconds(_SCAN_SECONDS),
            discoveryCapabilities: { onIpNetwork: true, ble: this.ble_enabled },
        });

        const By_Device = new Map();
        for (const Peer of Found_) {
            const Descriptor_ = await Peer.act(Agent => Agent.get(CommissioningClient).descriptor);
            if (!Descriptor_) continue;
            const Fields_ = advertFields(Descriptor_, this._Lib);
            if (Fields_.over_bluetooth) By_Device.set(Fields_.instance_name, Fields_);
        }
        // One on the network is read from what it says now (see waitingOnNetwork),
        // and wins over the same device heard over Bluetooth.
        for (const Descriptor_ of await waitingOnNetwork(this._Node.env.get(MdnsService).names, this._Lib)) {
            const Fields_ = advertFields(Descriptor_, this._Lib);
            By_Device.set(Fields_.instance_name, Fields_);
        }
        return [...By_Device.values()];
    }

    /** The addresses a paired device was last known at. */
    peerAddresses(Peer) {
        const { CommissioningClient, ServerAddress } = this._Lib;
        const Addresses_ = Peer.maybeStateOf(CommissioningClient)?.addresses ?? [];
        return Addresses_.filter(ServerAddress.isIp).map(Address => Address.ip);
    }

    /** Vendor id -> name, from the registry's seed and whatever it has fetched since. */
    vendorNames() {
        const Vendors_ = this._Node?.env.maybeGet(this._Lib.DclVendorInfoService)?.vendors;
        const Names = {};
        for (const [vendor_id, Vendor_] of Vendors_ ?? []) Names[vendor_id] = Vendor_.vendorName;
        return Names;
    }

    async _importLibrary() {
        if (this._Lib) return this._Lib;

        process.env.MATTER_STORAGE_DRIVER     ??= _STORAGE_DRIVER;
        process.env.MATTER_STORAGE_BLOBDRIVER ??= _STORAGE_BLOB_DRIVER;

        // It would read our own flags as settings of its own.
        const Argv_ = process.argv;
        process.argv = Argv_.slice(0, 2);
        try {
            const [Main, Protocol, Types, Node_, Model_, Clusters, Dcl_Data, Ota_Provider, Basic_Information] = await Promise.all([
                import('@matter/main'),
                import('@matter/main/protocol'),
                import('@matter/main/types'),
                import('@matter/node'),
                import('@matter/main/model'),
                import('@matter/main/clusters'),
                import('@matter/dcl-data/node'),
                import('@matter/node/endpoints/ota-provider'),
                import('@matter/node/behaviors/basic-information'),
            ]);
            this._Lib = {
                ...Main, ...Protocol, ...Types, ...Node_,
                Matter: Model_.Matter,
                GeneralCommissioning: Clusters.GeneralCommissioning,
                Dcl_Data,
                OtaProviderEndpoint: Ota_Provider.OtaProviderEndpoint,
                BasicInformationClient: Basic_Information.BasicInformationClient,
            };
        } finally {
            process.argv = Argv_;
        }
        this._routeLibraryLog();
        return this._Lib;
    }

    /**
     * The library's log lines go through ours, so they have the one format, reach
     * system_log, and a warning or error from it counts like any other. Its NOTICE
     * is news about normal running, which is our INFO. `@matter/` marks a line as
     * the library's: our own Matter code logs under names beginning `Matter`.
     */
    _routeLibraryLog() {
        const { Logger, LogFormat, LogLevel, Bytes, Diagnostic } = this._Lib;
        const Levels_ = new Map([
            [LogLevel.DEBUG,  'DEBUG'],
            [LogLevel.INFO,   'DEBUG'],
            [LogLevel.NOTICE, 'INFO'],
            [LogLevel.WARN,   'WARN'],
            [LogLevel.ERROR,  'ERROR'],
            [LogLevel.FATAL,  'ERROR'],
        ]);
        Logger.destinations.default.add = Message => {
            const text = Message.values
                .map(Value => LogFormat.format(_redactBytes(Value, Bytes, Diagnostic), LogFormat.PLAIN))
                .join(' ');
            log(this.app, Levels_.get(Message.level) ?? 'INFO', `@matter/${Message.facility}`, text);
        };
    }

    /**
     * matter.js logs at our debug detail while debug is on, and only its news
     * otherwise. Its INFO is every read, write, command and subscription — what
     * debug is for; its DEBUG is every frame, mDNS packet and crypto step, too
     * much to store a row per line. Applied live; does nothing before the
     * library is loaded, because open() applies it then.
     */
    applyLogLevel() {
        if (!this._Lib) return;
        const level = isDebug() ? 'info' : 'notice';
        // Both: the environment's variable is re-read into Logger.level when it
        // changes, so setting only one would be undone by the other.
        this._Lib.Environment.default.vars.set('log.level', level);
        this._Lib.Logger.level = level;
    }

    /**
     * Open the store and bring the devices up.
     *
     * ★ THE STORE MUST ALREADY EXIST, or the library would create a brand new
     * fabric beside the devices paired to the old one. Stage 3 adds the first-run
     * case, deliberately.
     */
    async open({ network_interface = null, may_create = false } = {}) {
        // ★ Before the library is touched: ServerNode.create writes a store that is
        // not there, so the fabric check below would refuse AFTER leaving an empty
        // one, and every retry (every 5 seconds) then opens a fabric the paired
        // devices have never heard of.
        const { storage_path, store, fabric_id, vendor_id, server_name } = this._Config;
        if (!may_create && !fs.existsSync(path.join(storage_path, store))) {
            throw new Error(`Store ${store} is missing from ${storage_path}, and a new fabric would orphan the paired devices`);
        }
        // Before the registry services and the node take their locks.
        // It holds the fabric's private keys: no other account may read it.
        try {
            fs.mkdirSync(storage_path, { recursive: true });
            fs.chmodSync(storage_path, 0o700);
        } catch (error) {
            log(this.app, 'WARN', 'MatterFabric', `Could not make ${storage_path} private: ${error.message}`);
        }

        _clearStaleLocks(this.app, storage_path);

        const { Environment, Logger, ServerNode, ControllerBehavior, DclBehavior, FabricId, VendorId, NodeId,
                FabricManager, FabricAuthority, ChangeNotificationService,
                Endpoint, OtaProviderEndpoint, SoftwareUpdateManager, Ble } = await this._importLibrary();
        const { bluetooth_hci } = this;

        const Env = Environment.default;
        Env.vars.set('storage.path', storage_path);
        Env.vars.set('runtime.signals', false);     // the app owns process signals
        this.applyLogLevel();
        // Its scan announces itself at every pass, and our discovery scans once a
        // minute — held at warn even with debug on.
        Logger.facilityLevels = { Discovery: 'warn' };
        if (network_interface) Env.vars.set('mdns.networkInterface', network_interface);
        // ★ Our Bluetooth, never the package's: its bundle installs a radio of its
        // own while `ble.enable` is true and DELETES whatever Bluetooth is set
        // while it is unset, ours included. Held false, before it loads.
        Env.vars.set('ble.enable', false);
        // Installed with or without a radio here: a phone can lend its own.
        Env.set(Ble, await this._bluetooth(Env, bluetooth_hci));
        this._startDclServices(Env);

        const Admin_ = {
            // What a device's other apps call us (fabricLabel). The library sends a
            // changed label to each device itself, once per start.
            adminFabricLabel: fabricLabel(server_name, null),
            adminFabricId:    FabricId(BigInt(fabric_id)),
            adminNodeId:      NodeId(_ADMIN_NODE_ID),
        };

        this._Node = await ServerNode.create(ServerNode.RootEndpointWithoutGroupcast.with(ControllerBehavior, DclBehavior), {
            environment: Env,
            id:          store,
            network:     { ble: false, tcp: true, transportPreference: 'tcp' },
            basicInformation: {
                vendorName: BRAND, productName: BRAND, productLabel: 'Server', productId: 1,
                hardwareVersion: 1, softwareVersion: 1, vendorId: VendorId(vendor_id),
            },
            // Always on: with no radio here it finds nothing until a phone is lent.
            controller:    { ...Admin_, ble: true },
            commissioning: { enabled: false },              // a controller is never itself commissionable
            subscriptions: { persistenceEnabled: false },
            dcl:           { fetchTestCertificates: true, fetchGithubCertificates: false },
        });

        // The id is the one this store already holds it under.
        this._Provider = await this._Node.add(new Endpoint(OtaProviderEndpoint.with(SoftwareUpdateManager), { id: _OTA_PROVIDER_ID }));

        const Stored_ = Array.from(await this._Node.env.load(FabricManager));
        const new_fabric = may_create && Stored_.length === 0;
        if (!new_fabric && (Stored_.length !== 1 || BigInt(Stored_[0].fabricId) !== BigInt(fabric_id))) {
            await this.close();
            throw new Error(`Store ${store} does not hold the expected fabric ${fabric_id} (found ${Stored_.length})`);
        }

        const Authority = await this._Node.env.load(FabricAuthority);
        this._Fabric = await Authority.defaultFabric({ ...Admin_, adminVendorId: VendorId(vendor_id) });
        // A server with no name is told apart by its fabric's id, known only now.
        // Before start, so pairing and the once-per-start push both use it.
        const label = fabricLabel(server_name, this._Fabric.globalId);
        if (label !== Admin_.adminFabricLabel) {
            await this._Fabric.setLabel(label);
            // ★ The controller starts on first touch, and its start awaits. set()
            // touches it synchronously, so on its own it would start the
            // controller inside set's transaction, refuse ("still initializing"),
            // and roll back underneath that start — crashing the controller
            // until the node closes, on every retry. Every server with no name
            // ran no Matter at all (v0.15.0, tst). Wait for it to be up first.
            await this._Node.act('controller', Agent => Agent.load(ControllerBehavior));
            await this._Node.set({ controller: { adminFabricLabel: label } });
        }

        this._Node.env.get(ChangeNotificationService).change.on(Change => this._guard('change', () => this._onChange(Change)));
        for (const Peer of this.peers()) this._watchPeer(Peer);
        // ⚠ peers.added also fires for every advertisement a scan sees and for a
        // pairing still under way, so "added" is announced by commission() once a
        // device has really joined. Only a watched peer's removal is news.
        this._Node.peers.deleted.on(Peer => this._guard('peer removed', () => {
            if (!this._WATCHED.has(Peer)) return;
            // Not asked for here: the device said it left the fabric, because
            // another app took it out or it was reset.
            this._Handlers.onPeerRemoved?.(this._WATCHED.get(Peer), { left: !this._REMOVING.has(Peer) });
        }));

        await this._Node.start();
        log(this.app, 'INFO', 'MatterFabric.open', `Fabric ${fabric_id} open with ${this.peers().length} device(s)`);
    }

    /**
     * The Bluetooth the library uses: this server's radio when it has one, behind
     * MatterBluetooth so a phone can be lent to it.
     *
     * ★ ONE PER PROCESS. open() runs again on every retry and reconnect, and each
     * new Pi radio is another client of the Bluetooth socket beside the last —
     * where the stale-socket hang lives. A change of radio restarts the server
     * (MatterAdapter.prepareBluetoothAdapter), so the one built first stays right.
     */
    async _bluetooth(Env, bluetooth_hci) {
        if (this._Bluetooth) return this._Bluetooth;
        const Radios_ = [];
        if (this.ble_enabled) {
            const { NodeJsBle } = await import('@matter/nodejs-ble');
            Radios_.push(new NodeJsBle({ environment: Env, hciId: Number(bluetooth_hci) }));
        }
        this._Bluetooth = createBluetooth(this._Lib, Radios_,
            text => log(this.app, 'INFO', 'MatterBluetooth', text));
        return this._Bluetooth;
    }

    /**
     * Lend a phone's Bluetooth for one pairing; while it is lent, it is the only
     * radio that finds or connects (MatterBluetooth, D8).
     *
     * @param {object} Relay   - from App.BluetoothRelay
     * @param {object} Advert_ - { discriminator, vendor_id, product_id }: what the
     *        picked device would announce, for a phone that cannot listen itself
     * @param {object} Hooks_  - onUnusable(error): the phone cannot look for devices;
     *        isWanted(discriminator): is a device it heard the one being paired?
     * @returns {Function} async; takes the phone back
     */
    lendPhone(Relay, Advert_, Hooks_) {
        if (!this._Bluetooth) throw new Error('Matter is not running');
        const key = `relay:${Relay.id}`;
        const Radio = createPhoneRadio(this._Lib, Relay, Advert_, {
            onLog: (level, text) => log(this.app, level, 'MatterPhoneRadio', text),
            ...Hooks_,
        });
        this._Bluetooth.lend(key, Radio);
        log(this.app, 'INFO', 'MatterFabric.lendPhone', 'A phone lent its Bluetooth for a pairing');
        return () => {
            Radio.release();
            return this._Bluetooth.withdraw(key);
        };
    }

    async close() {
        const Node_ = this._Node;
        this._Node = null;
        this._Fabric = null;
        this._Provider = null;
        if (Node_) await Node_.close();
        await this._closeDclServices();
    }

    /**
     * The id our cids are built on: the fabric's compressed id, ROUNDED.
     *
     * ★★ Every Matter cid already stored holds this id as it arrived over the
     * old websocket's JSON, as a number too big to hold exactly (…976836 stored
     * as …977000). The exact value is a different fabric as far as the app can
     * tell, so it would duplicate every device. Rounded the same way, on purpose.
     */
    get compressed_id() {
        return this._Fabric ? String(Number(this._Fabric.globalId)) : null;
    }

    peers() {
        return this._Node ? this._Node.peers.commissioned.filter(Peer => !this._isLeaving(Peer)) : [];
    }

    /**
     * Is this device, or this endpoint of one, being taken down? The library goes
     * on listing a device it is removing, and throws at a read of it.
     */
    _isLeaving(Endpoint) {
        const { Inactive, Destroying, Destroyed } = this._Lib.Lifecycle.Status;
        return [Inactive, Destroying, Destroyed].includes(Endpoint.construction.status);
    }

    nodeIdOf(Peer) {
        return toAppValue(Peer.peerAddress?.nodeId);
    }

    peerOf(node_id) {
        return this.peers().find(Peer => String(this.nodeIdOf(Peer)) === String(node_id)) ?? null;
    }

    isAvailable(Peer) {
        return Peer.lifecycle.isConnected === true;
    }

    /**
     * Wait until every device has connected, or the time runs out. A device that
     * has not connected by then reports later through onPeerChange.
     */
    async peersSettled(timeout_ms) {
        const Waiting_ = this.peers().filter(Peer => !this.isAvailable(Peer));
        if (Waiting_.length === 0) return;

        await new Promise(resolve => {
            const timer = setTimeout(finish, timeout_ms);
            function finish() {
                clearTimeout(timer);
                for (const Peer of Waiting_) Peer.lifecycle.connectionStateChanged.off(check);
                resolve();
            }
            const check = () => {
                if (Waiting_.every(Peer => this.isAvailable(Peer))) finish();
            };
            for (const Peer of Waiting_) Peer.lifecycle.connectionStateChanged.on(check);
        });
    }

    endpointsOf(Peer) {
        const Out_ = [];
        const walk = Endpoint => {
            Out_.push(Endpoint);
            for (const Child of Endpoint.parts) walk(Child);
        };
        walk(Peer);
        return Out_;
    }

    endpointOf(Peer, endpoint_id) {
        return this.endpointsOf(Peer).find(Endpoint => Endpoint.number === Number(endpoint_id)) ?? null;
    }

    clusterTypeOf(Endpoint, cluster_id) {
        const { ClusterBehavior } = this._Lib;
        return Object.values(Endpoint.behaviors.supported)
            .find(Type => ClusterBehavior.is(Type) && Type.cluster.id === Number(cluster_id)) ?? null;
    }

    /**
     * Every attribute one cluster holds, as last reported. Costs no network.
     *
     * @returns {Map<number, *>} attribute_id -> value, empty for an absent cluster
     *          or a device being removed
     */
    clusterAttributes(Peer, endpoint_id, cluster_id) {
        const Endpoint = this.endpointOf(Peer, endpoint_id);
        const Type = Endpoint && !this._isLeaving(Endpoint) ? this.clusterTypeOf(Endpoint, cluster_id) : null;
        return Type ? clusterValues(Endpoint.stateOf(Type), Type.cluster) : new Map();
    }

    /** One attribute as last reported, or null. Costs no network. */
    storedValue(Peer, endpoint_id, cluster_id, attribute_id) {
        return this.clusterAttributes(Peer, endpoint_id, cluster_id).get(Number(attribute_id)) ?? null;
    }

    /**
     * Replace a device's subscription with a new one, for when it has gone silent
     * in a way the library will only notice when the old one times out.
     *
     * ★ It waits for the old one to end first. The library acts on the setting when
     * it gets round to it, so false then true at once could read true both times
     * and replace nothing.
     */
    async renewSubscription(Peer) {
        const { NetworkClient } = this._Lib;
        const Status = Peer.eventsOf(NetworkClient).subscriptionStatusChanged;
        let onStatus, timer;
        const ended = new Promise(resolve => {
            onStatus = is_active => { if (!is_active) resolve(); };
            Status.on(onStatus);
            timer = setTimeout(resolve, _RENEW_WAIT_MS);
        });
        try {
            await Peer.setStateOf(NetworkClient, { autoSubscribe: false });
            await ended;
        } finally {
            clearTimeout(timer);
            Status.off(onStatus);
        }
        await Peer.setStateOf(NetworkClient, { autoSubscribe: true });
    }

    /** A bridge is a node with an Aggregator endpoint. */
    isBridge(Peer) {
        return this.endpointsOf(Peer).some(Endpoint => {
            const Types_ = this.storedValue(Peer, Endpoint.number, _DESCRIPTOR_CLUSTER, _DEVICE_TYPE_LIST);
            return Array.isArray(Types_) && Types_.some(Item => Item?.deviceType === _AGGREGATOR_DEVICE_TYPE);
        });
    }

    commissionedAt(Peer) {
        return Peer.maybeStateOf(this._Lib.CommissioningClient)?.commissionedAt ?? null;
    }

    /**
     * Read one attribute from the device itself.
     *
     * @returns {Promise<*>} the value in the app's vocabulary
     * @throws if the device cannot be read
     */
    // fabric_filter false reads a fabric-scoped list whole, every app's entry
    // rather than only ours (the apps a device is shared with).
    async readAttribute(Peer, endpoint_id, cluster_id, attribute_id, timeout_ms = _READ_TIMEOUT_MS, { fabric_filter = true } = {}) {
        const { Read, EndpointNumber, ClusterId, AttributeId } = this._Lib;
        const Request = Read({ fabricFilter: fabric_filter, attributes: [{
            endpointId:  EndpointNumber(Number(endpoint_id)),
            clusterId:   ClusterId(Number(cluster_id)),
            attributeId: AttributeId(Number(attribute_id)),
        }] });

        const Endpoint = this.endpointOf(Peer, endpoint_id);
        const Type = Endpoint ? this.clusterTypeOf(Endpoint, cluster_id) : null;
        const Model = Object.values(Type?.cluster.attributes ?? {}).find(Item => Item?.id === Number(attribute_id))?.schema ?? null;

        const reading = (async () => {
            for await (const Chunk of Peer.interaction.read(Request)) {
                for await (const Entry of Chunk) {
                    if (Entry.kind === 'attr-value') return toAppValue(Entry.value, Model);
                    if (Entry.kind === 'attr-status') throw new Error(`Device answered status ${Entry.status}`);
                }
            }
            return null;
        })();

        return _within(reading, timeout_ms, 'Read timed out');
    }

    /**
     * Open a device to one more app under a fresh random code (an enhanced
     * commissioning window, which every device supports). The library closes
     * any window already open first.
     *
     * @returns {Promise<{manual_code: string}>} the 11-digit code, unformatted
     */
    async openCommissioningWindow(Peer, seconds) {
        const Codes_ = await _within(Peer.openEnhancedCommissioningWindow(this._Lib.Seconds(seconds)),
            _WINDOW_TIMEOUT_MS, 'The device did not answer');
        return { manual_code: String(Codes_.manualPairingCode) };
    }

    _clusterModel(cluster_id) {
        const Cluster_ = this._Lib.Matter.clusters.find(Item => Item.id === Number(cluster_id));
        if (!Cluster_) throw new Error(`Cluster ${cluster_id} is not defined by the library`);
        return Cluster_;
    }

    /**
     * Send a command to a device, by the command's catalog name. The library sends
     * it as a timed request by itself when the command requires one.
     *
     * @param {object} Fields_ - arguments in the app's vocabulary, by camelCase name
     * @param {number|null} timeout_ms - how long to wait for the reply, or no limit.
     *        The command may still arrive: this only stops waiting.
     * @returns {Promise<object|undefined>} the device's reply, if the command has one
     * @throws if the device refuses it or cannot be reached
     */
    async invoke(Peer, endpoint_id, cluster_id, command_name, Fields_, timeout_ms = null) {
        const { Invoke, ClusterType, EndpointNumber, Status } = this._Lib;
        const Cluster_ = this._clusterModel(cluster_id);
        const lower = String(command_name).toLowerCase();
        const Command_ = Cluster_.commands.find(Item => Item.name.toLowerCase() === lower && Item.isRequest !== false);
        if (!Command_) throw new Error(`Command ${command_name} is not defined on cluster ${cluster_id}`);

        // A command can take its arguments from another's: MoveToLevelWithOnOff
        // declares none of its own and is typed as MoveToLevel.
        const Declared_ = Command_.children?.length ? Command_.children : (Command_.definingModel?.children ?? []);
        const Converted = {};
        for (const [key, value] of Object.entries(Fields_ ?? {})) {
            Converted[key] = fromAppValue(value, Declared_.find(Item => Item.propertyName === key) ?? null);
        }

        const Request = Invoke({ commands: [{
            endpoint: EndpointNumber(Number(endpoint_id)),
            cluster:  ClusterType(Cluster_),
            command:  Command_.propertyName,
            fields:   Object.keys(Converted).length > 0 ? Converted : undefined,
        }] });

        const invoking = (async () => {
            for await (const Data_ of Peer.interaction.invoke(Request)) {
                for (const Entry of Data_) {
                    if (Entry.kind === 'cmd-response') return toAppValue(Entry.data);
                    if (Entry.kind === 'cmd-status') {
                        if (Entry.status !== Status.Success) {
                            throw Object.assign(new Error(`Device answered status ${Entry.status}`), { cluster_status: Entry.clusterStatus });
                        }
                        return undefined;
                    }
                }
            }
            return undefined;
        })();
        return timeout_ms ? _within(invoking, timeout_ms, `${command_name} timed out`) : invoking;
    }

    /**
     * Write one attribute on a device.
     *
     * @throws if the device refuses it or cannot be reached
     */
    async writeAttribute(Peer, endpoint_id, cluster_id, attribute_id, value) {
        const { Write, ClusterType, EndpointNumber, Status } = this._Lib;
        const Cluster_ = this._clusterModel(cluster_id);
        const Attribute_ = Cluster_.attributes.find(Item => Item.id === Number(attribute_id));
        if (!Attribute_) throw new Error(`Attribute ${attribute_id} is not defined on cluster ${cluster_id}`);

        const Results_ = await Peer.interaction.write(Write(Write.Attribute({
            endpoint:   EndpointNumber(Number(endpoint_id)),
            cluster:    ClusterType(Cluster_),
            attributes: Attribute_.propertyName,
            value:      fromAppValue(value, Attribute_),
        })));
        for (const Result of Results_) {
            if (Result.status !== Status.Success) throw new Error(`Device answered status ${Result.status}`);
        }
        return Results_.map(Result => ({ status: Result.status }));
    }

    _guard(what, work) {
        try {
            work();
        } catch (error) {
            log(this.app, 'WARN', 'MatterFabric', `Failed handling ${what}: ${error.message}`);
        }
    }

    _watchPeer(Peer) {
        const { NetworkClient, NodeConnectionState } = this._Lib;
        const node_id = this.nodeIdOf(Peer);
        this._WATCHED.set(Peer, node_id);

        // The peer is up before it is observed when it was commissioned just now.
        if (Peer.lifecycle.connectionState === NodeConnectionState.Connected) this._REPORTING.add(Peer);

        Peer.lifecycle.connectionStateChanged.on(() => this._guard('connection state', () => {
            this._Handlers.onPeerChange?.(node_id);
        }));
        Peer.eventsOf(NetworkClient).subscriptionStatusChanged.on(is_active => this._guard('subscription', () => {
            if (is_active) this._Handlers.onSubscriptionLive?.(node_id, this._reportingIntervalOf(Peer));
            if (!is_active || this._REPORTING.has(Peer)) return;
            this._REPORTING.add(Peer);
            this._Handlers.onPeerChange?.(node_id);
        }));
    }

    /**
     * Seconds between reports the DEVICE chose for its live subscription, or null.
     * It answers our ceiling with anything up to MAX(its idle time, 60 minutes),
     * and the library calls it gone only once a report is that late. Read only
     * while live: with no subscription under it the library answers one hour.
     */
    _reportingIntervalOf(Peer) {
        const { NetworkClient } = this._Lib;
        const seconds = Peer.behaviors.internalsOf(NetworkClient).activeSubscription?.maxInterval;
        return Number.isFinite(seconds) ? seconds : null;
    }

    _peerOfEndpoint(Endpoint) {
        let Root = Endpoint;
        while (Root.owner !== undefined && Root.owner !== this._Node) Root = Root.owner;
        return Root !== this._Node && Root.owner === this._Node ? Root : null;
    }

    _onChange(Change) {
        const { ClusterBehavior } = this._Lib;
        if (!Change.behavior || !ClusterBehavior.is(Change.behavior)) return;
        const Peer = this._peerOfEndpoint(Change.endpoint);
        if (!Peer || !this._REPORTING.has(Peer)) return;

        const node_id     = this.nodeIdOf(Peer);
        const endpoint_id = Change.endpoint.number;
        const Cluster_    = Change.behavior.cluster;

        if (Change.kind === 'event') {
            this._Handlers.onClusterEvent?.({
                node_id, endpoint_id,
                cluster_id:   Cluster_.id,
                event_id:     Change.event.id,
                data:         toAppValue(Change.payload ?? {}),
                event_number: toAppValue(Change.number),
            });
            return;
        }
        if (Change.kind !== 'update') return;

        // A name, not a number: a change names the attribute. A whole-cluster
        // update names none, and is every attribute it has.
        const Values = clusterValues(Change.endpoint.stateOf(Change.behavior), Cluster_);
        const ids = (Change.properties ?? Object.keys(Cluster_.attributes ?? {}))
            .map(property => Cluster_.attributes?.[property]?.id)
            .filter(id => id !== undefined && Values.has(id));

        for (const attribute_id of ids) {
            this._Handlers.onAttribute?.({
                node_id, endpoint_id, cluster_id: Cluster_.id, attribute_id, value: Values.get(attribute_id),
            });
        }
    }
}
