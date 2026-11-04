// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER DIRECT ADAPTER — Matter through @matter/main, with no matterjs-server
// ============================================================================
// Chosen by config.matter.direct, on the dev server only while this is built.
//
// ★ THIS EXTENDS THE OLD ADAPTER ON PURPOSE, FOR NOW. Everything not yet replaced
// keeps working with no copy of it, and every override below names something that
// depended on the websocket. Shared knowledge moves out into its own file here as
// each part is rebuilt. When the old adapter is empty, this becomes MatterAdapter.
//
// A "raw node" in the inherited code is, here, { node_id, Peer, ... }. It has no
// attribute map: _getRawAttr reads the library's state.
// ============================================================================

import { MatterAdapter } from './MatterAdapter.js';
import { MatterFabric }  from './MatterFabric.js';
import { MatterTime }    from './MatterTime.js';
import { MatterFirmware } from './MatterFirmware.js';
import { decodeSetupCode, pairingFailure, pairingOptions } from './MatterCommissioning.js';
import { promises as fsp } from 'fs';
import { log }           from '../../../../shared/Utils.js';
import { COMMISSION_TIMEOUT_MS } from '../../../../shared/Shared.js';
import { buildId }       from '../../../../shared/cid.js';
import { Fabric }        from '../../domain/Fabric.js';

// How long start-up waits for devices before its first sync, so a device still
// connecting does not read as offline and raise a notice. Measured: 5 seconds.
const _PEER_SETTLE_MS = 10000;
// A short discriminator is the top 4 bits of the 12-bit long one.
const _SHORT_DISCRIMINATOR_SHIFT = 8;
// CAP_NET_RAW, which the Bluetooth client's raw socket needs.
const _CAP_NET_RAW = 13n;

export class MatterDirectAdapter extends MatterAdapter {

    constructor(app, config = {}) {
        super(app, config);
        this._Link = new MatterFabric(app, config.direct, {
            onAttribute:    Report => this._onAttribute(Report),
            onClusterEvent: Report => this._onClusterEvent(Report),
            onPeerChange:   node_id => {
                this._onNodeEvent('node_updated', node_id);
                this._Time.peerChanged(node_id);
            },
            onPeerAdded:    node_id => this._onNodeEvent('node_added', node_id),
            onPeerRemoved:  node_id => this._onNodeEvent('node_removed', node_id),
        });
        this._Time = new MatterTime(app, this._Link);
        this._Firmware = new MatterFirmware(this._Link);
        // Nothing is passed on until the first sync has built the index it needs.
        this._synced = 0;
        this._CHANGED_DURING_SYNC = new Set();
    }

    // ========================================================================
    // CONNECTION
    // ========================================================================

    async connect() {
        this._disconnecting = 0;
        this._synced = 0;
        this._cancelReconnect();

        await this._Link.open();
        await this._Link.peersSettled(_PEER_SETTLE_MS);

        const fabric_id = this._Link.compressed_id;
        this.Fabric = new Fabric({
            fabric_cid: buildId(this.protocol, fabric_id),
            protocol:   this.protocol,
            fabric_id,
        });
        log(this.app, 'INFO', 'MatterDirectAdapter.connect', `Fabric CID: ${this.Fabric.fabric_cid}`);

        this._connected = 1;

        await this._loadCommandMaps();
        await this._refreshThreadSelection();
        if (this._onConnected) await this._onConnected();

        this._synced = 1;
        for (const node_id of this._CHANGED_DURING_SYNC) this._onNodeEvent('node_updated', node_id);
        this._CHANGED_DURING_SYNC.clear();
        this._Time.start();

        return this.Fabric.fabric_cid;
    }

    async disconnect() {
        this._disconnecting = 1;
        this._cancelReconnect();
        this._connected = 0;
        this._synced = 0;
        this._Time.stop();
        // These hold the library's device objects, which close with it. Reading
        // one throws, so nothing may find them before the next sync refills this.
        this._SYNC_CACHE.clear();
        await this._Link.close();
    }

    /**
     * Anything still reaching for the websocket says so by name, rather than
     * quietly reading as a device fault.
     */
    async sendCommand(command) {
        throw new Error(`Not built yet on @matter/main: ${command}`);
    }

    /**
     * Hold the store still for a bootable backup: the library is closed while it
     * is copied, then opened again and everything re-read.
     */
    async backupSettle() {
        return {
            paths:   [this._Link._Config.storage_path],
            exclude: ['matter.lock', 'matter.pid'],
            quiesce: () => this.disconnect(),
            resume:  () => this.connect(),
        };
    }

    // ========================================================================
    // PAIRING
    // ========================================================================

    get _Settings() {
        return this.app.config?.matter ?? {};
    }

    // ★ A save under `matter` restarts the server, because a person changing Matter
    // settings needs that. Our own state is already in effect, and a restart here
    // would kill the very pairing that asked for it.
    async _saveState(Patch_) {
        await this.app.Config.write({ matter: Patch_ }, { keep_running: true });
    }

    /**
     * The next node number, claimed for good before it is used.
     *
     * ★ IT ONLY EVER GOES UP. A removed device's watches and routines are kept,
     * flagged and still naming its cid, so handing its number to a new device
     * would quietly attach them to it. The highest number on the fabric plus one
     * would do exactly that after the newest device is removed. The library's own
     * default is a random 64-bit number, which is too big for a JS number.
     *
     * @returns {Promise<number>}
     */
    async _claimNodeId() {
        const Ids_ = this._Link.peers().map(Peer => Number(this._Link.nodeIdOf(Peer)));
        const node_id = Math.max(Number(this._Settings.next_node_id) || 1, ...Ids_.map(id => id + 1));
        await this._saveState({ next_node_id: node_id + 1 });
        return node_id;
    }

    async _pair(Find_) {
        const node_id = await this._claimNodeId();
        const Lib_ = this._Link.library;
        const Options_ = pairingOptions(Lib_, Find_, {
            node_id,
            use_ble:        this._Link.ble_enabled,
            wifi_ssid:      this._Settings.wifi_ssid,
            wifi_password:  this._Settings.wifi_password,
            thread_dataset: this._Settings.thread_dataset,
            timeout_ms:     COMMISSION_TIMEOUT_MS,
            onRefusal: refusal => log(this.app, 'WARN', 'MatterDirectAdapter._pair', refusal),
        });
        const Peer = await this._Link.commission(Options_).catch(error => {
            throw pairingFailure(Lib_, error);
        });
        return { node_id: this._Link.nodeIdOf(Peer) };
    }

    // The code itself is never logged: it proves ownership of the device.
    async commissionWithCode(setup_code) {
        return this._commissionOnce(`code:${setup_code}`, 'MatterDirectAdapter.commissionWithCode',
            'Commissioning with a setup code',
            () => this._pair(decodeSetupCode(this._Link.library, setup_code)));
    }

    /**
     * Pair the device on a card, with its PIN or its typed setup code.
     *
     * ★ The card supplies the exact discriminator, so a typed code cannot pair a
     * different unit of the same model. A code whose short discriminator disagrees
     * with the card is for some other device, and is refused.
     */
    async commissionDiscovered(protocol_ref, { passcode, setup_code }) {
        const long_discriminator = protocol_ref?.long_discriminator;
        const has_long = Number.isInteger(long_discriminator);
        let pin = passcode;
        if (setup_code) {
            const Code = decodeSetupCode(this._Link.library, setup_code);
            const { longDiscriminator: code_long, shortDiscriminator: code_short } = Code;
            const differs = has_long && (code_long !== undefined
                ? code_long !== long_discriminator
                : code_short !== undefined && code_short !== long_discriminator >> _SHORT_DISCRIMINATOR_SHIFT);
            if (differs) throw new Error('That code is for a different device');
            pin = Code.passcode;
        }
        const Find_ = has_long ? { passcode: pin, longDiscriminator: long_discriminator } : { passcode: pin };
        return this._commissionOnce(`disc:${long_discriminator ?? '?'}:${pin}`,
            'MatterDirectAdapter.commissionDiscovered',
            `Commissioning discovered device (D=${long_discriminator ?? '?'})`,
            () => this._pair(Find_));
    }

    async removeNode(node_id) {
        return this._Link.removePeer(this._requirePeer(node_id));
    }

    async _scanCommissionable() {
        return this._Link.discoverCommissionable();
    }

    async _getVendorNames() {
        return this._Link.vendorNames();
    }

    async _getFabricNodeIps() {
        const Ips_ = new Set();
        for (const Peer of this._Link.peers()) {
            for (const ip of this._Link.peerAddresses(Peer)) Ips_.add(String(ip).split('%')[0]);
        }
        return Ips_;
    }

    // ========================================================================
    // NETWORK CREDENTIALS: this server's own settings now
    // ========================================================================

    async setWifiCredentials(ssid, password) {
        await this._saveState({ wifi_ssid: ssid, wifi_password: password });
    }

    async _selectNetwork(hex, Target) {
        await this._saveState({ thread_dataset: hex });
        await this._refreshThreadSelection();
        log(this.app, 'INFO', 'Matter', `Thread network chosen: ${Target.network ?? Target.network_id}`);
    }

    async _refreshThreadSelection() {
        const hex = this._Settings.thread_dataset;
        if (!hex) {
            this._threadSelection = null;
            return;
        }
        try {
            const Dataset = this._Link.library.OperationalDataset.decode(hex);
            this._threadSelection = {
                network_id: Buffer.from(Dataset.extPanId).toString('hex').toLowerCase(),
                network:    Dataset.networkName ?? null,
            };
        } catch (error) {
            log(this.app, 'WARN', 'Matter', `Could not read the stored Thread network: ${error.message}`);
        }
    }

    getServerInfo() {
        return {
            compressed_fabric_id:   this._Link.compressed_id,
            bluetooth_enabled:      this._Link.ble_enabled,
            wifi_credentials_set:   !!(this._Settings.wifi_ssid && this._Settings.wifi_password),
            thread_credentials_set: !!this._Settings.thread_dataset,
            wifi_ssid:              this._Settings.wifi_ssid ?? null,
        };
    }

    // ========================================================================
    // BLUETOOTH: inside this process, so nothing to ask of a unit
    // ========================================================================

    async getBluetoothSetupInfo() {
        return { envFile: null, service: null };
    }

    async _nodeCanScanBle() {
        try {
            const status = await fsp.readFile('/proc/self/status', 'utf8');
            const hex = status.match(/^CapEff:\s*([0-9a-f]+)/mi)?.[1];
            return hex ? (BigInt(`0x${hex}`) & (1n << _CAP_NET_RAW)) !== 0n : null;
        } catch {
            return null;
        }
    }

    async getCommissionFacts() {
        const Info = this.getServerInfo();
        return {
            can_scan:           await this._nodeCanScanBle(),
            env_wired:          true,
            adapter_chosen:     Info.bluetooth_enabled,
            adapter_present:    Info.bluetooth_enabled ? true : null,
            middleware_ble:     Info.bluetooth_enabled,
            wifi_credentials:   Info.wifi_credentials_set,
            thread_credentials: Info.thread_credentials_set,
        };
    }

    async bluetoothAdapterInUse() {
        return this._Link._Config.bluetooth_hci ?? null;
    }

    async prepareBluetoothAdapter(hci_id) {
        if (this._Link._Config.bluetooth_hci === hci_id) return false;
        await this._saveState({ direct: { bluetooth_hci: hci_id } });
        return true;
    }

    // Reads the Bluetooth setting again by reopening the library.
    async restartServer() {
        await this.disconnect();
        await this.connect();
    }

    sudoCommands() {
        return [];
    }

    // ========================================================================
    // REPORTS FROM THE LIBRARY
    // ========================================================================

    _onAttribute({ node_id, endpoint_id, cluster_id, attribute_id, value }) {
        if (!this._synced || !this.Fabric) return;
        if (!this._inspectReport(node_id, endpoint_id, cluster_id, attribute_id, value)) return;
        this.dispatchEvent({
            event:     'attribute_updated',
            event_cid: buildId(this.Fabric.fabric_cid, node_id, endpoint_id, cluster_id, attribute_id, value),
        });
    }

    _onClusterEvent({ node_id, endpoint_id, cluster_id, event_id, data, event_number }) {
        if (!this._synced || !this.Fabric) return;
        this._Time.clusterEvent(node_id, cluster_id, event_id);
        this.dispatchEvent(this._clusterEvent(node_id, endpoint_id, cluster_id, event_id, data, event_number));
    }

    _onNodeEvent(event, node_id) {
        if (!this._synced) {
            this._CHANGED_DURING_SYNC.add(node_id);
            return;
        }
        this.dispatchEvent({ event, node_id });
    }

    // ========================================================================
    // SYNC: reads the library's state instead of a raw node
    // ========================================================================

    _rawNode(Peer) {
        const commissioned_at = this._Link.commissionedAt(Peer);
        return {
            node_id:           this._Link.nodeIdOf(Peer),
            Peer,
            is_bridge:         this._Link.isBridge(Peer),
            date_commissioned: commissioned_at === null ? null : new Date(commissioned_at).toISOString(),
            available:         this._Link.isAvailable(Peer),
        };
    }

    async getNodeList() {
        this._SYNC_CACHE.clear();
        return this._Link.peers().map(Peer => this._cacheAndBuildNodeInfo(this._rawNode(Peer)));
    }

    async getNodeInfo(node_id) {
        const Peer = this._Link.peerOf(node_id);
        if (!Peer) {
            log(this.app, 'INFO', 'MatterDirectAdapter.getNodeInfo', `Node ${node_id} no longer present`);
            return null;
        }
        return this._cacheAndBuildNodeInfo(this._rawNode(Peer));
    }

    async _freshRawNodes() {
        return this._Link.peers().map(Peer => this._rawNode(Peer));
    }

    _getRawAttr(Raw_Node, endpoint_id, cluster_id, attribute_id) {
        if (!Raw_Node?.Peer) return null;
        return this._Link.storedValue(Raw_Node.Peer, endpoint_id, cluster_id, attribute_id);
    }

    // MatterValues hands bytes over as hex.
    _bytesOf(raw) {
        return Buffer.from(raw, 'hex');
    }

    async getClusterList(node_id, endpoint_id) {
        const Raw_Node = this._SYNC_CACHE.get(node_id);
        if (!Raw_Node) {
            log(this.app, 'WARN', 'MatterDirectAdapter.getClusterList', `Node ${node_id} not in sync cache`);
            return [];
        }

        const server_list = this._getRawAttr(Raw_Node, endpoint_id,
            MatterAdapter.CLUSTER.DESCRIPTOR, MatterAdapter.ATTRIBUTE.DESCRIPTOR.SERVER_LIST);
        if (!Array.isArray(server_list)) {
            log(this.app, 'WARN', 'MatterDirectAdapter.getClusterList', `No ServerList for node ${node_id} endpoint ${endpoint_id}`);
            return [];
        }

        const cluster_list = [];
        for (const cluster_id of server_list) {
            if (cluster_id === MatterAdapter.OBSOLETE_SCENES_CLUSTER) continue;
            const attributes = this._Link.clusterAttributes(Raw_Node.Peer, endpoint_id, cluster_id);
            cluster_list.push({
                cluster_id,
                revision:  attributes.get(MatterAdapter.ATTRIBUTE.UNIVERSAL.CLUSTER_REVISION) ?? null,
                is_server: 1,
                attributes,
            });
        }
        return cluster_list;
    }

    // ========================================================================
    // COMMANDS AND WRITES
    // ========================================================================

    _requirePeer(node_id) {
        const Peer = this._Link.peerOf(node_id);
        if (!Peer) throw new Error(`Node ${node_id} is not on this fabric`);
        return Peer;
    }

    async _deviceCommand(node_id, endpoint_id, cluster_id, command_name, payload, timeout_ms = null) {
        return this._Link.invoke(this._requirePeer(node_id), endpoint_id, cluster_id, command_name, payload, timeout_ms);
    }

    async _readLive(node_id, endpoint_id, cluster_id, attribute_id, timeout_ms) {
        return this._Link.readAttribute(this._requirePeer(node_id), endpoint_id, cluster_id, attribute_id, timeout_ms);
    }

    // A hex string is what the value conversion takes for bytes.
    _hexArgument(hex) {
        return hex;
    }

    async _writeAttribute(node_id, endpoint_id, cluster_id, attribute_id, value) {
        return this._Link.writeAttribute(this._requirePeer(node_id), endpoint_id, cluster_id, attribute_id, value);
    }

    // The library takes the bytes themselves.
    _octetArgument(value) {
        return new Uint8Array(Buffer.from(value, 'utf8'));
    }

    // ========================================================================
    // FIRMWARE
    // ========================================================================

    async checkFirmwareUpdate(node_id) {
        return this._Firmware.check(this._requirePeer(node_id));
    }

    async applyFirmwareUpdate(node_id, version) {
        const state = this.getFirmware(node_id).state;
        if (state !== 'idle') throw new Error(`This device is already updating (${state}).`);
        await this._Firmware.apply(this._requirePeer(node_id), version);
        this._stampFirmwareHeard(node_id);
        this._FIRMWARE_ATTEMPTS.delete(Number(node_id));
    }

    // ========================================================================
    // READS
    // ========================================================================

    async pingNode(node_id) {
        const Peer = this._Link.peerOf(node_id);
        if (!Peer) return false;
        try {
            await this._Link.readAttribute(Peer, 0, MatterAdapter.CLUSTER.BASIC_INFO, 0);
            return true;
        } catch {
            return false;
        }
    }

    async readAttribute(node_id, endpoint_id, cluster_id, attribute_id) {
        const Peer = this._Link.peerOf(node_id);
        if (!Peer) return null;
        try {
            return await this._Link.readAttribute(Peer, endpoint_id, cluster_id, attribute_id);
        } catch (error) {
            const Node = this.Fabric ? this.app.DeviceService.getNode(buildId(this.Fabric.fabric_cid, node_id)) : null;
            log(this.app, Node && !Node.isAvailable() ? 'DEBUG' : 'ERROR', 'MatterDirectAdapter.readAttribute',
                `Failed to read ${node_id}/${endpoint_id}/${cluster_id}/${attribute_id}: ${error.message}`);
            return null;
        }
    }
}
