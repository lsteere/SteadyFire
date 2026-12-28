// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER PROTOCOL ADAPTER
// ============================================================================
// All Matter-specific logic lives in this folder. Matter runs inside this
// process through @matter/main, and MatterFabric is the only file that touches
// the library. Extends ProtocolAdapter, so SyncService can drive the sync
// hierarchy without knowing anything about Matter.
//
// Its parts, beside it in this folder:
//   MatterFabric        the library itself — the only file that imports it
//   MatterCommands      a command's arguments shaped for the wire, replies named
//   MatterCredentials   a lock's users and access codes
//   MatterCommissioning, MatterTime, MatterFirmware, MatterValues
//
// Responsibilities:
// - Opening and closing the fabric
// - Reports from the library -> clean typed events
// - Sending commands (shaped by MatterCommands)
// - ProtocolAdapter sync interface:
//     getNodeList()                   lists the devices, primes _SYNC_CACHE
//     getEndpointList(node_id)        reads from _SYNC_CACHE
//     getClusterList(node_id, ep_id)  reads from _SYNC_CACHE
// - ProtocolAdapter runtime interface:
//     sendAttributeCommand()          generic attribute -> Matter command
//     sendAttributeCommandEntry()     pre-resolved command -> Matter command
//
// A "raw node" here is { node_id, Peer, ... }. It has no attribute map:
// _getRawAttr reads the library's state. Raw nodes never leave this file.
//
// Protocol constants (static CLUSTER / ATTRIBUTE):
//   Well-known Matter spec IDs used during discovery, namespaced by cluster
//   to avoid ambiguity. Attribute ID 3 means PartsList in Descriptor but
//   ProductName in Basic Information.
// ============================================================================

import { exec }                   from 'child_process';
import fs                         from 'fs';
import path                       from 'path';
import { promisify }              from 'util';
import { MATTER_STORE_NAME, MatterFabric } from './MatterFabric.js';
import { MatterTime }             from './MatterTime.js';
import { MatterFirmware }         from './MatterFirmware.js';
import { MatterSharing }          from './MatterSharing.js';
import { MatterCommands }         from './MatterCommands.js';
import { MatterCredentials }      from './MatterCredentials.js';
import { advertFields, bluetoothPicker, connectedThreadNetworks, decodeSetupCode, discriminatorLabel, isSetupCode,
         isWantedDevice, pairingFailure, pairingKey, pairingOptions, phoneAdvert, pickedDeviceRefusal, productName,
         readTypedCode, shortDiscriminatorOf, typedCode, UnreachableThreadNetworkError } from './MatterCommissioning.js';
import { advertService, readPhoneAdvert } from './MatterPhoneRadio.js';
import { matterReadiness }        from './MatterReadiness.js';
import { ProtocolAdapter }        from '../ProtocolAdapter.js';
import { installRoot }            from '../../Config.js';
import { serverName }             from '../../../../shared/Manifest.js';
import { log }                    from '../../../../shared/Utils.js';
import { COMMISSION_TIMEOUT_MS, ERRORS, RELAY_OPS, formatDurationWords } from '../../../../shared/Shared.js';
import { buildId, parseId }       from '../../../../shared/cid.js';
import { GLOBAL_ATTRIBUTE }       from '../../../../shared/GlobalAttributes.js';
import { canOpenRawBluetooth }    from '../../host/Bluetooth.js';
import { defaultRouteInterface, hasIpv6Route } from '../../host/Network.js';
import { Fabric }                 from '../../domain/Fabric.js';
import { ThreadBorderRouter }     from '../../host/ThreadBorderRouter.js';

const execAsync = promisify(exec);

// How long start-up waits for devices before its first sync, so a device still
// connecting does not read as offline and raise a notice. Measured: 5 seconds.
const _PEER_SETTLE_MS = 10000;
// Why an attempt was stopped when a newer request for the same device took its
// place. Never reaches a caller: every caller of the old attempt is handed the
// new one's answer.
const _SUPERSEDED = 'PAIRING_SUPERSEDED';

export class MatterAdapter extends ProtocolAdapter {
    // The switch on the Matter settings page. ABSENT reads ON — an install from
    // before the switch existed has no `matter` block at all. A fresh install
    // writes it false (config.example.json): Matter waits to be switched on.
    static PROTOCOL       = 'Matter';
    static OBSOLETE_SCENES_CLUSTER = 5;
    static CONFIG_SECTION = 'matter';
    static isSwitchedOn(config) {
        return config?.matter?.enabled !== false;
    }

    static TIMEOUT_MS         = 60000;   // ordinary command round-trip

    // This server's fabric. The vendor id is a test id, the generic choice; changing
    // either means a new fabric.
    static FABRIC_ID  = 1;
    static VENDOR_ID  = 0xFFF1;

    // ★ Commissioning is not an ordinary command. It is a multi-stage
    // conversation (Bluetooth discovery, PASE, network onboarding, then operational
    // discovery over the new link), and a minute is not enough: a sleepy Thread
    // lock took about 6.5 minutes on 2026-09-27. Giving up early teaches a person to
    // retry something that was working. The cap exists because a device that cannot
    // be reached after the handshake may never produce a final failure. See shared
    // COMMISSION_TIMEOUT_MS.
    static COMMISSION_TIMEOUT_MS = COMMISSION_TIMEOUT_MS;
    // RECONNECT_DELAY_MS and the reconnect loop itself are inherited from
    // ProtocolAdapter — every protocol retries a missing server the same way.

    // OTBR (Thread border router) systemd service — a Matter/Thread transport
    // detail, so reachability checks for it live in this adapter.
    static OTBR_SERVICE = 'otbr-agent';
    // How long hearing another machine's border router is believed. See
    // borderRouterHealth.
    static BORDER_ROUTER_HEARD_MS = 5 * 60 * 1000;
    // How long our own border router's process must have run to read up. A
    // crash loop's never does (~8 s alive of each ~11 s cycle). Under the 30 s
    // health pass, so the first pass after a recovery reads it up. See
    // borderRouterHealth.
    static BORDER_ROUTER_SETTLE_MS = 15_000;
    // How long a radio change follows the border router onto its new radio to
    // carry its network over, and how often it looks. A network radio can be
    // slow to answer. See _followRadio.
    static CARRY_NETWORK_MS      = 10 * 60 * 1000;
    static CARRY_NETWORK_POLL_MS = 3_000;

    // GeneralDiagnostics InterfaceTypeEnum: the network interface is Thread.
    static INTERFACE_TYPE_THREAD = 4;

    // ── Well-known Matter spec cluster IDs ───────────────────────────────────
    static CLUSTER = {
        DESCRIPTOR:       29,  // Topology discovery (endpoint list, parts list)
        BASIC_INFO:       40,  // Device identity (vendor, product, serial number)
        BRIDGED_BASIC_INFO: 57,  // A bridged child's identity — same attribute ids as BASIC_INFO
        ON_OFF:            6,  // On/Off
        LEVEL_CONTROL:     8,  // Dimming (CurrentLevel 0–254)
        WIFI_DIAGNOSTICS: 54,  // Wi-FiNetworkDiagnostics (RSSI etc.) — Wi-Fi nodes only
        GENERAL_DIAGNOSTICS: 51,  // NetworkInterfaces (the radio's hardware address), RebootCount
        NETWORK_COMMISSIONING: 49,  // Networks — which network the radio is joined to
        GENERAL_COMMISSIONING: 48,  // the fail-safe a network move is made under
        THREAD_DIAGNOSTICS:  53,  // NetworkName — the Thread mesh's name for a person
        DOOR_LOCK:       257,  // DoorLock — the only cluster carrying user credentials
        OTA_REQUESTOR:    42,  // OtaSoftwareUpdateRequestor — firmware update progress
        SWITCH:           59,  // Switch — buttons: presses arrive as events
    };

    // ── Well-known Matter spec attribute IDs, namespaced by cluster ──────────
    // Attribute IDs are only unique within a cluster -- the same integer means
    // different things in different clusters, so always qualify with the cluster.
    static ATTRIBUTE = {
        DESCRIPTOR: {
            ENDPOINT_TYPE_LIST: 0,  // [{endpoint_type_id, revision}, ...] for this endpoint
            SERVER_LIST:        1,  // [cluster_id, ...] clusters implemented on this endpoint
            PARTS_LIST:         3,  // [endpoint_id, ...] child endpoints (bridges only)
        },
        BASIC_INFO: {
            VENDOR_NAME:   1,   // string
            VENDOR_ID:     2,   // integer
            PRODUCT_NAME:  3,   // string
            PRODUCT_ID:    4,   // integer
            NODE_LABEL:    5,   // string — the name this unit's owner or vendor app gave it
            PART_NUMBER:   12,  // string — manufacturer model/part number
            SERIAL_NUMBER: 15,  // string
            UNIQUE_ID:     18,  // string — vendor's own per-unit identifier
            SOFTWARE_VERSION:        9,   // int32u — the number an update targets
            SOFTWARE_VERSION_STRING: 10,  // string — the same thing for a person
        },
        LEVEL_CONTROL: {
            CURRENT_LEVEL: 0,   // uint8 0–254 — present brightness/level
        },
        WIFI_DIAGNOSTICS: {
            BSSID: 0,  // octet string — the access point the node is joined to
            RSSI:  4,  // int8s dBm (negative) — signal strength, read-only pull
        },
        GENERAL_DIAGNOSTICS: {
            NETWORK_INTERFACES: 0,  // list of interface structs — see _getHardwareId
            REBOOT_COUNT:       1,  // uint16 — moves on every restart; see _noteRebootCount
        },
        NETWORK_COMMISSIONING: {
            NETWORKS:               1,  // list of { networkID, connected } — see networkOf
            LAST_NETWORKING_STATUS: 5,  // NetworkCommissioningStatusEnum of the last connect; 0 = Success
            LAST_NETWORK_ID:        6,  // bytes — the network that last connect was to
        },
        GENERAL_COMMISSIONING: {
            BASIC_COMMISSIONING_INFO: 1,  // { failSafeExpiryLengthSeconds, maxCumulativeFailsafeSeconds }
        },
        THREAD_DIAGNOSTICS: {
            ROUTING_ROLE: 1,  // RoutingRoleEnum, resolved by the catalog to its name — see repeaterRole
            NETWORK_NAME: 2,  // string
        },
        OTA_REQUESTOR: {
            UPDATE_STATE:          2,  // OtaUpdateStateEnum — see _FIRMWARE_STATE
            UPDATE_STATE_PROGRESS: 3,  // uint8 0–100, nullable while not downloading
        },
        SWITCH: {
            NUMBER_OF_POSITIONS: 0,  // uint8, fixed — 2 for a plain button
            MULTI_PRESS_MAX:     2,  // uint8, fixed — most presses one multi-press counts
        },
    };

    // Switch cluster events and FeatureMap bits the watch editor reads.
    static SWITCH_EVENT = {
        INITIAL_PRESS:  1,
        SHORT_RELEASE:  3,
    };
    static SWITCH_FEATURE = {
        LATCHING:    1 << 0,  // LS  — stays where it is put
        MOMENTARY:   1 << 1,  // MS  — springs back to position 0
        MULTI_PRESS: 1 << 4,  // MSM — counts presses into MultiPressComplete
    };

    // The Concentration Measurement clusters (CO₂, PM2.5, TVOC …) let the DEVICE
    // pick the unit, and say which in MeasurementUnit — the same attribute id in
    // every one of them. Indexed by MeasurementUnitEnum, spelled for printing.
    static MEASUREMENT_UNIT_ATTR = 8;
    // …and rate it in LevelValue, decided from the MeasuredValue beside it.
    static MEASURED_VALUE_ATTR = 0;
    static LEVEL_VALUE_ATTR    = 10;
    static MEASUREMENT_UNITS = ['ppm', 'ppb', 'ppt', 'mg/m³', 'µg/m³', 'ng/m³', 'particles/m³', 'Bq/m³'];

    constructor(app, config = {}) {
        super();
        this.app = app;
        this._connected      = 0;
        this._reconnectTimer = null;
        this._disconnecting  = 0;  // set by disconnect() to suppress reconnect

        // Protocol identity
        this.protocol = MatterAdapter.PROTOCOL;

        // Fabric domain object -- populated by connect()
        this.Fabric = null;

        this._Link = new MatterFabric(app, {
            // Beside config.json, which is at the prefix on an install and the repo
            // root in development. Its real path: a release reaches it by a symlink.
            storage_path:  path.join(installRoot(), 'matter_data'),
            store:         MATTER_STORE_NAME,
            fabric_id:     MatterAdapter.FABRIC_ID,
            vendor_id:     MatterAdapter.VENDOR_ID,
            // Part of what other apps call this server (MatterFabric fabricLabel).
            server_name:   serverName(app.config?.server_name),
            bluetooth_hci: app.config?.matter?.bluetooth_hci ?? null,
        }, {
            onAttribute:    Report => this._onAttribute(Report),
            onClusterEvent: Report => this._onClusterEvent(Report),
            onPeerChange:   node_id => {
                this._onNodeEvent('node_updated', node_id);
                this._Time.peerChanged(node_id);
            },
            // How long this device may go unheard before it reads offline: its
            // own choice, so it is logged rather than assumed.
            // ★ The first ones go live inside open(), before this.Fabric is set,
            // so the cid is built the way connect() builds it.
            onSubscriptionLive: (node_id, seconds) => {
                const fabric_id = this._Link.compressed_id;
                if (seconds === null || fabric_id === null) return;
                log(this.app, 'INFO', 'MatterAdapter', `${buildId(this.protocol, fabric_id, node_id)} reports at least ` +
                    `every ${formatDurationWords(seconds)}, so it can be silent that long before it reads offline`);
            },
            onPeerAdded:    node_id => this._onNodeEvent('node_added', node_id),
            onPeerRemoved:  (node_id, Details_) => this._onNodeEvent('node_removed', node_id, Details_),
        });
        this._Time = new MatterTime(app, this._Link);
        this._Firmware = new MatterFirmware(this._Link);
        this._Sharing  = new MatterSharing(this._Link);
        this._Commands = new MatterCommands(app, this.protocol);
        // A lock's users and codes. It reaches the device only through these
        // two calls, so it never holds a peer.
        this._Credentials = new MatterCredentials(app, this.protocol, {
            Commands: this._Commands,
            read:     (node_id, endpoint_id, cluster_id, attribute_id) =>
                          this.readAttribute(node_id, endpoint_id, cluster_id, attribute_id),
            command:  (node_id, endpoint_id, cluster_id, command_name, payload) =>
                          this._deviceCommand(node_id, endpoint_id, cluster_id, command_name, payload),
        });
        // Nothing is passed on until the first sync has built the index it needs.
        this._synced = 0;
        this._CHANGED_DURING_SYNC = new Set();

        // Called after every successful connect (initial and reconnect).
        // Assigned by the orchestrator (Server.js) so Matter doesn't need to
        // know about SyncService or any other app-level component.
        this._onConnected = config.onConnected || null;

        // Sync cache -- populated by getNodeList(), read by getEndpointList()
        // and getClusterList(). Cleared at the start of each sync cycle.
        this._SYNC_CACHE = new Map();  // node_id (number) -> Raw_Node
        // node_id (number) -> ms of the last OTA Requestor report. What
        // getFirmware's `reported_at` answers from — see _stampFirmwareHeard.
        this._FIRMWARE_HEARD = new Map();
        // node_id (number) -> { phase, attempt }: the last UpdateState phase and
        // how many downloads have begun since the update was started. See
        // _countFirmwareAttempt.
        this._FIRMWARE_ATTEMPTS = new Map();

        // Commissions in flight, keyed by pairingKey (PIN + short discriminator,
        // whichever way the device was asked for) -> the newest request's slot.
        // See _commissionOnce. Discovery scans short-circuit
        // while it is non-empty: a commissionable browse must not run across an
        // active PASE handshake. A single 0/1 flag used to do this, and the first of
        // two overlapping attempts to finish cleared it while the other was still
        // pairing.
        this._COMMISSIONS = new Map();

        // Cached IP set of nodes already in our fabric, used to suppress stale
        // commissionable adverts of devices we already have (see
        // discoverCommissionable / _getFabricNodeIps). Rebuilt on a TTL.
        this._fabricIps   = null;   // Set<string> | null
        this._fabricIpsAt = 0;      // ms of last successful build

        // The Thread border router, for mapping the mesh under Matter-over-Thread.
        // Thread knows radios, not nodes; this adapter joins the two.
        this._BorderRouter = new ThreadBorderRouter(app, {
            url:          config.otbrUrl,
            last_dataset: this._Settings.border_router_thread_dataset,
            onNetwork:    hex => this._saveState({ border_router_thread_dataset: hex }),
        });

        // The Thread network this server has chosen: { network_id, network } or null,
        // read from the stored dataset without its key. Cached because networkOf
        // answers synchronously; refreshed on connect and whenever it changes. See
        // selectedNetwork.
        this._threadSelection = null;
        // Nodes being moved onto it right now (moveNodeNetwork), by node id.
        this._MOVING = new Set();
        // What a device being moved reported about its connect, after it was
        // told to connect: { status, id }, by node id. See _moveNode.
        this._MOVE_HEARD = new Map();
        // The network a device was found on at the end of a move. It outranks the
        // stored value, which a device can change without saying so. Memory only.
        this._MOVED_TO = new Map();
        // When a move's fail-safe runs out, by node id: until then a device whose
        // move failed may still be on the network it was moving to. A mesh walk
        // taken before then is not evidence of where it is now. See _networkFound.
        this._MOVE_RETURNS_AT = new Map();
        // The last time another machine's border router was heard, for the
        // network in use: { network_id, at, Routers_ }. See borderRouterHealth.
        this._Heard_Routers = null;
        // When the otbr-agent last seen UP started, and whether its devices'
        // reports are being renewed now (and must be again after). See
        // _borderRouterStarted.
        this._otbr_started   = null;
        this._renewing       = false;
        this._renew_again    = false;
        // The network a radio change is carrying onto our border router's new
        // radio now ({ network_id, network } or null), and the change it
        // belongs to. Memory only. See _followRadio.
        this._Carrying       = null;
        this._carry_gen      = 0;
        // Our border router is starting on a radio just chosen. See _followRadio.
        this._radio_starting = false;
    }

    // ========================================================================
    // REPORTS
    // ========================================================================

    /**
     * What every attribute report is checked for, wherever it came from.
     *
     * @returns {boolean} false if the report is to be dropped
     */
    _inspectReport(node_id, endpoint_id, cluster_id, attribute_id, raw_value) {
        // A Matter dimmer crossing an on/off transition snaps CurrentLevel
        // to its MinLevel floor (spec behavior; raw 1 on devices without a
        // MinLevel attribute, observed on the wire) before reporting the
        // real brightness up to a second later. Raw 0–1 resolves to 0% —
        // not a meaningful brightness (being off is the OnOff cluster's
        // job) — and fed into the pipeline it logs a throwaway
        // "Current Level: 0" row and steals the turn-on command's origin
        // stamp from the settled value (see Event origin stamps), so the
        // curve icon lands on the 0 and the real level logs as a bare
        // device report. Drop anything that resolves to 0% here at the
        // wire boundary (raw 2 already rounds to 1%) — deterministic and
        // independent of device or server timing. YoLink never reports a
        // 0 level, so this keeps the two protocols consistent. The
        // remembered brightness is preserved because in-memory
        // CurrentLevel never sees the floor value.
        if (cluster_id   === MatterAdapter.CLUSTER.LEVEL_CONTROL
         && attribute_id === MatterAdapter.ATTRIBUTE.LEVEL_CONTROL.CURRENT_LEVEL
         && Number(raw_value) <= 1) {
            log(this.app, 'DEBUG', 'MatterAdapter.normalizeMessage',
                `Dropped transient CurrentLevel=${raw_value} (0% floor) for node=${node_id} endpoint=${endpoint_id}`);
            return false;
        }

        // A device being moved can say it stayed where it was in a report while
        // no read of it gets through (2026-12-10: a night light, for 4½ minutes).
        const Heard = cluster_id === MatterAdapter.CLUSTER.NETWORK_COMMISSIONING
            ? this._MOVE_HEARD.get(Number(node_id)) : null;
        if (Heard) {
            if (attribute_id === MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.LAST_NETWORKING_STATUS) Heard.status = raw_value;
            if (attribute_id === MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.LAST_NETWORK_ID)        Heard.id     = this._hexOf(raw_value);
        }

        if (cluster_id === MatterAdapter.CLUSTER.OTA_REQUESTOR) {
            this._stampFirmwareHeard(node_id);
            if (attribute_id === MatterAdapter.ATTRIBUTE.OTA_REQUESTOR.UPDATE_STATE) {
                this._countFirmwareAttempt(node_id, raw_value);
            }
        }

        if (cluster_id   === MatterAdapter.CLUSTER.GENERAL_DIAGNOSTICS
         && attribute_id === MatterAdapter.ATTRIBUTE.GENERAL_DIAGNOSTICS.REBOOT_COUNT) {
            this._noteRebootCount(node_id, raw_value);
        }

        return true;
    }

    /**
     * A cluster event, named from the catalog, as dispatchEvent carries it.
     */
    _clusterEvent(node_id, endpoint_id, cluster_id, event_id, event_data, event_number) {
        const event_cid = buildId(this.Fabric.fabric_cid, node_id, endpoint_id, cluster_id, event_id);
        const Resolved  = this._resolveEventPayload(cluster_id, event_id, event_data);

        // ★ THE LOCK TELLS US WHEN OUR NAMES WENT STALE. Every add and
        // clear arrives as a LockUserChange, so the cache is invalidated
        // by the device rather than by a timer nobody can tune. Dropped
        // rather than re-read: the next reader pays for the refresh, and
        // an event burst then costs one read instead of one per event.
        if (Resolved.event_name === 'LockUserChange') {
            this._Credentials.forget(buildId(this.Fabric.fabric_cid, node_id, endpoint_id, cluster_id));
        }

        // ⚠ cluster_cid, NOT event_cid, is what travels as the ADDRESS.
        // A cid's sixth segment is the attribute slot — parseId() reads
        // parts[5] as attribute_id and event_id BOTH — so
        // `...257.2` is equally DoorLock's ActuatorEnabled attribute and
        // its LockOperation event. Everything downstream that resolves a
        // cid to a name would read it as the attribute. The event's
        // identity therefore rides in the payload, where it is
        // unambiguous, and the cid names the cluster it happened on.
        return {
            event:      'node_event',
            event_cid,
            event_data,
            cluster_cid: buildId(this.Fabric.fabric_cid, node_id, endpoint_id, cluster_id),
            cluster_event_id: event_id,
            event_name: Resolved.event_name,
            fields:     Resolved.fields,
            // Matter's per-node monotonic event counter. Unique in
            // practice — 127 payloads measured, 127 distinct
            // (node_id, event_number), zero repeats — so it is the
            // idempotency key if a reconnect ever re-delivers.
            sequence:   event_number ?? null,
        };
    }

    // ========================================================================
    // COMMAND SENDING
    // ========================================================================

    /**
     * The catalog's arguments as a person fills them in
     * (ProtocolAdapter.reviseArgList) — see MatterCommands.reviseArgList.
     */
    reviseArgList(cluster_id, args) {
        return this._Commands.reviseArgList(cluster_id, args);
    }

    async sendClusterCommand(cluster_cid, command_name, value = null) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);
        const payload = this._Commands.compose(cluster_id, command_name, value);

        // ⚠ THE LOG LINE IS A RECORDER LIKE ANY OTHER. DEBUG is on in normal
        // operation and system_log is readable, so a PIN printed here would be
        // a stored PIN. Redacted by the catalog's own marker, which covers any
        // secret argument added later without touching this line.
        const logged     = this._Commands.redact(cluster_id, command_name, payload);
        const payloadStr = Object.keys(payload).length > 0
            ? JSON.stringify(logged)
            : '(none)';
        log(this.app, 'DEBUG', 'MatterAdapter.sendClusterCommand', `Sending command: ${cluster_cid} command=${command_name} payload=${payloadStr}`);

        return await this._deviceCommand(node_id, endpoint_id, cluster_id, command_name, payload);
    }

    /**
     * Redact a command's arguments for anything that RECORDS them — the event
     * log, a debug line, an error report. Named on the adapter because the
     * catalog that knows which argument is a secret is loaded here, and asked
     * by DeviceService so no recorder needs to know the protocol.
     *
     * @param {string} cluster_cid
     * @param {string} command_name
     * @param {*}      value
     * @returns {*} the value with secret arguments replaced
     */
    redactParams(cluster_cid, command_name, value) {
        const { cluster_id } = parseId(cluster_cid);
        return this._Commands.redact(cluster_id, command_name, value);
    }

    // ========================================================================
    // ACCESS CREDENTIALS — see MatterCredentials (ProtocolAdapter contract)
    // ========================================================================

    supportsCredentials(cluster_cid)                 { return this._Credentials.supports(cluster_cid); }
    async listCredentials(cluster_cid, include_codes = true) { return this._Credentials.list(cluster_cid, include_codes); }
    async credentialNames(cluster_cid, refresh = false)      { return this._Credentials.names(cluster_cid, refresh); }
    describeClusterEvent(cluster_cid, event_name, fields)    { return this._Credentials.describeEvent(cluster_cid, event_name, fields); }
    async addCredential(cluster_cid, code)                   { return this._Credentials.add(cluster_cid, code); }
    async changeCredentialPin(cluster_cid, index, pin)       { return this._Credentials.changePin(cluster_cid, index, pin); }
    async removeCredential(cluster_cid, index)               { return this._Credentials.remove(cluster_cid, index); }

    // ========================================================================
    // SWITCH EVENTS (ProtocolAdapter contract)
    // ========================================================================

    /**
     * Exact choices for a Switch event field, from the button's own fixed
     * attributes (ProtocolAdapter.eventFieldChoices).
     *
     * ★ THE PRESS COUNT. TotalNumberOfPressesCounted runs 1…MultiPressMax, and
     * the spec sends 0 for MORE presses than that — so "above 1" would miss
     * three presses on a button that counts to two. Offered as exact choices,
     * with the 0 named for what it means. The ongoing count starts at 2: the
     * first press is not "ongoing".
     *
     * THE POSITION. NewPosition / PreviousPosition run over NumberOfPositions,
     * from 1 on a momentary switch (0 is at rest, never pressed) and from 0 on a
     * latching one. A plain button has one pressed position, so this answers a
     * list of one and the editor leaves the field out.
     *
     * WHO. A lock event's UserIndex is the slot whose code was used; offered
     * as the people in those slots (MatterCredentials.whoChoices).
     */
    eventFieldChoices(cluster_cid, event_id, field_name) {
        const cluster_id = Number(parseId(cluster_cid).cluster_id);
        if (cluster_id === MatterAdapter.CLUSTER.DOOR_LOCK) {
            return field_name === 'UserIndex' ? this._Credentials.whoChoices(cluster_cid) : null;
        }
        if (cluster_id !== MatterAdapter.CLUSTER.SWITCH) return null;
        const Cluster = this.app.DeviceService?.getCluster(cluster_cid);
        if (!Cluster) return null;
        const A = MatterAdapter.ATTRIBUTE.SWITCH;

        if (field_name === 'TotalNumberOfPressesCounted' || field_name === 'CurrentNumberOfPressesCounted') {
            const max = Number(Cluster.getAttribute(A.MULTI_PRESS_MAX));
            if (!(max >= 2)) return null;
            const out = [];
            for (let n = field_name === 'CurrentNumberOfPressesCounted' ? 2 : 1; n <= max; n++) {
                out.push({ value: String(n), presses: n });
            }
            if (field_name === 'TotalNumberOfPressesCounted') out.push({ value: '0', more_than_presses: max });
            return out;
        }

        if (field_name === 'NewPosition' || field_name === 'PreviousPosition') {
            const positions = Number(Cluster.getAttribute(A.NUMBER_OF_POSITIONS));
            if (!(positions >= 2)) return null;
            const features  = Number(Cluster.getFeatureMap() ?? 0);
            const momentary = (features & MatterAdapter.SWITCH_FEATURE.MOMENTARY) && !(features & MatterAdapter.SWITCH_FEATURE.LATCHING);
            const out = [];
            for (let p = momentary ? 1 : 0; p < positions; p++) out.push({ value: String(p), position: p });
            return out;
        }
        return null;
    }

    /**
     * InitialPress and ShortRelease fire on every press — both presses of a
     * double included — on a button that counts multi-presses. Only
     * MultiPressComplete knows single from double (ProtocolAdapter.watchEventNote).
     */
    watchEventNote(cluster_cid, event_id) {
        if (Number(parseId(cluster_cid).cluster_id) !== MatterAdapter.CLUSTER.SWITCH) return null;
        if (event_id !== MatterAdapter.SWITCH_EVENT.INITIAL_PRESS && event_id !== MatterAdapter.SWITCH_EVENT.SHORT_RELEASE) return null;
        const features = Number(this.app.DeviceService?.getCluster(cluster_cid)?.getFeatureMap() ?? 0);
        return (features & MatterAdapter.SWITCH_FEATURE.MULTI_PRESS)
            ? { every_press: true, use_event: 'MultiPressComplete' }
            : null;
    }

    /**
     * Write a value to a single cluster attribute on a Matter device.
     *
     * @param {string} cluster_cid  - Composite cluster ID
     * @param {number} attribute_id - Attribute ID
     * @param {*}      value        - Value to write
     */
    async writeClusterAttribute(cluster_cid, attribute_id, value) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);

        log(this.app, 'DEBUG', 'MatterAdapter.writeClusterAttribute', `Writing attribute: ${cluster_cid} attribute_id=${attribute_id} value=${JSON.stringify(value)}`);

        return await this._writeAttribute(node_id, endpoint_id, cluster_id, attribute_id, value);
    }

    /**
     * Sample pull-only telemetry for this fabric — Wi-Fi RSSI
     * (WiFiNetworkDiagnostics cluster 54, attribute 4 on endpoint 0). Matter
     * reads RSSI on demand but the device never pushes it as an attribute report,
     * so the event-driven telemetry logger never sees it. Called on an interval
     * by App.TelemetryPoller (ProtocolAdapter contract).
     *
     * Each live reading is routed through Event.onEndpointAttributeChange() — the
     * same path a real device push takes — so state refresh and the telemetry
     * write (for any attribute flagged is_telemetry) are reused, not duplicated.
     * Watch evaluation still runs on the reading, but no watch targets RSSI, so
     * it is a no-op — there is no watch-suppression flag involved.
     *
     * Only nodes whose diagnostics cluster is already in the in-memory index are
     * polled: that's the Wi-Fi vs Thread filter (Thread nodes expose cluster 53
     * instead, bridge children none), so there are no wasted round-trips.
     *
     * ★ THE CLUSTER FILTER IS NOT A LIVENESS FILTER, and reading it as one cost
     * an ERROR every 15 minutes for as long as a device stayed away. Going
     * offline sets status = 2 and leaves the index intact ON PURPOSE, so an
     * absent device keeps its service structure — which means it goes on
     * passing both tests above and goes on being read. Availability is asked
     * separately, as the Firmware sweep already asks it.
     *
     * @returns {Promise<string[]>} node_cids that returned an RSSI reading
     */
    async pollTelemetry() {
        if (!this.isConnected() || !this.Fabric) return [];

        const cluster_id   = MatterAdapter.CLUSTER.WIFI_DIAGNOSTICS;
        const attribute_id = MatterAdapter.ATTRIBUTE.WIFI_DIAGNOSTICS.RSSI;
        const sampled = [];

        for (const Node of Object.values(this.app.DeviceService.getAllNodes())) {
            if (Node.protocol !== this.protocol) continue;

            // Only ask a device we believe is up — a live read to an absent one
            // can only ever abort. Status 1 is online; offline, removed and
            // pending all wait for a later pass, and the restore path re-syncs
            // the node long before this next fires.
            if (!Node.isAvailable()) continue;

            // Diagnostics cluster present in memory ⇒ a Wi-Fi node. Skip the rest.
            const cluster_cid = `${Node.node_cid}.0.${cluster_id}`;
            if (!this.app.DeviceService.getCluster(cluster_cid)) continue;

            const value = await this.readAttribute(Node.node_id, 0, cluster_id, attribute_id);
            if (value === null) continue;

            // Feed it into the normal pipeline exactly like a device push would.
            const event_cid = buildId(
                this.Fabric.fabric_cid, Node.node_id, 0, cluster_id, attribute_id, value
            );
            await this.app.Event.onEndpointAttributeChange(event_cid);
            sampled.push(Node.node_cid);
        }

        return sampled;
    }

    // ========================================================================
    // PROTOCOL ADAPTER - SYNC INTERFACE
    // ========================================================================
    // These three methods implement the ProtocolAdapter contract.
    // They are called by SyncService during the hierarchy sync walk.
    //
    // All Matter-specific attribute paths and data structures are contained
    // here. SyncService receives only clean, protocol-agnostic data objects
    // and knows nothing about these paths.

    /**
     * Get all functional endpoints for a node, excluding the root endpoint (0).
     * Reads from _syncCache -- must call getNodeList() first.
     *
     * @param {number} node_id
     * @returns {Promise<object[]>} Clean endpoint info objects (see ProtocolAdapter)
     */
    async getEndpointList(node_id) {
        const Raw_Node = this._SYNC_CACHE.get(node_id);

        if (!Raw_Node) {
            log(this.app, 'WARN', 'MatterAdapter.getEndpointList', `getEndpointList: node ${node_id} not in sync cache`);
            return [];
        }

        // PartsList (Descriptor cluster, attr 3 on endpoint 0) lists all
        // functional endpoint IDs. Root endpoint 0 is never in PartsList,
        // so we always prepend it — it hosts diagnostic clusters (WiFi, Thread,
        // Ethernet diagnostics, etc.) that contain useful data.
        // Fall back to scanning attribute keys if PartsList is missing.
        const Parts_List = this._getRawAttr(Raw_Node, 0,
            MatterAdapter.CLUSTER.DESCRIPTOR,
            MatterAdapter.ATTRIBUTE.DESCRIPTOR.PARTS_LIST
        );

        let endpoint_ids;
        if (Array.isArray(Parts_List) && Parts_List.length > 0) {
            endpoint_ids = Parts_List;
        } else {
            // Fallback: scan attribute map keys for all endpoint IDs
            const found = new Set();
            if (Raw_Node.attributes) {
                for (const key of Object.keys(Raw_Node.attributes)) {
                    const ep_id = parseInt(key.split('/')[0]);
                    if (!isNaN(ep_id) && ep_id !== 0) found.add(ep_id);
                }
            }
            endpoint_ids = Array.from(found).sort((a, b) => a - b);
        }

        // Always include root endpoint 0 first
        endpoint_ids = [0, ...endpoint_ids];

        const endpoint_list = [];
        for (const ep_id of endpoint_ids) {
            const Type_Info = this._parseEndpointType(Raw_Node, ep_id);
            if (Type_Info) {
                endpoint_list.push({
                    endpoint_id:            ep_id,
                    endpoint_type_id:       Type_Info.endpoint_type_id,
                    endpoint_type_revision: Type_Info.revision
                });
            } else {
                log(this.app, 'WARN', 'MatterAdapter.getEndpointList', `No endpoint type found for node ${node_id} endpoint ${ep_id}`);
            }
        }

        return endpoint_list;
    }

    // ========================================================================
    // UI HELPER METHODS
    // ========================================================================
    // What the client needs to RENDER a control that this protocol's own
    // vocabulary decides: which enum options a given device actually accepts,
    // what a numeric attribute's real bounds are, and how to word an argument.
    // Called through the adapter contract (Commands.js NODE_GET_CONTROL and the
    // routine editor), never from the sync hierarchy — they read the in-memory
    // Cluster, they do not build it.

    /**
     * Protocol-agnostic entry point for filtering enum options based on
     * live device state. Called by Commands.js NODE_GET_CONTROL for every
     * writable enum attribute — returns the unmodified array for any
     * cluster/attribute combination that doesn't need filtering.
     *
     * @param {object}   Cluster      - In-memory Cluster object
     * @param {number}   cluster_id
     * @param {number}   attribute_id
     * @param {object[]} options      - [{ value, label }, ...]
     * @returns {object[]} Filtered (or unmodified) options
     */
    filterEnumOptions(Cluster, cluster_id, attribute_id, options) {
        // Thermostat (513) SystemMode (28): constrain to modes the device supports
        if (cluster_id === 513 && attribute_id === 28) {
            return this._filterSystemModeOptions(Cluster, options);
        }
        return options;
    }

    /**
     * Filter SystemMode options for a Thermostat endpoint based on the device's
     * ControlSequenceOfOperation (attr 27) and AUTO feature flag.
     *
     * Matter spec Table 78: ControlSequenceOfOperation → valid SystemMode values.
     *   0 CoolingOnly             → Off(0), Cool(3)
     *   1 CoolingOnlyWithReheat   → Off(0), Cool(3)
     *   2 HeatingOnly             → Off(0), Heat(4), EmergencyHeat(5)
     *   3 HeatingOnlyWithReheat   → Off(0), Heat(4), EmergencyHeat(5)
     *   4 CoolingAndHeating       → Off(0), Cool(3), Heat(4), EmergencyHeat(5), [Auto(1) if AUTO feature]
     *   5 CoolingAndHeatingReheat → same as 4
     *
     * @param {object}   Cluster  - In-memory Cluster object for thermostat (cluster 513)
     * @param {object[]} options  - [{ value, label }, ...] from cluster_type_value_dict
     * @returns {object[]} Filtered options
     */
    _filterSystemModeOptions(Cluster, options) {
        const CTRL_SEQ_ATTR  = 27;  // ControlSequenceOfOperation
        const SYS_MODE_AUTO  = 1;   // SystemMode: Auto

        const features = Cluster.active_features ?? [];

        // Resolve ControlSequenceOfOperation from live attribute if present.
        // getAttribute() returns the resolved new_value, which may be a non-numeric
        // string if cluster_adapter_dict has an entry for this attribute.
        // Coerce to integer; fall back to deriving from FeatureMap when absent or
        // non-numeric (NaN).
        const rawSeq = Cluster.getAttribute(CTRL_SEQ_ATTR);
        let seq = (rawSeq != null) ? Number(rawSeq) : NaN;
        if (isNaN(seq)) {
            const hasHeat = features.includes('HEAT');
            const hasCool = features.includes('COOL');
            if      (hasCool && hasHeat) seq = 4;  // CoolingAndHeating
            else if (hasCool)            seq = 0;  // CoolingOnly
            else if (hasHeat)            seq = 2;  // HeatingOnly
            else                         return options;  // No capability info — can't filter
        }

        // Valid SystemMode item_ids per ControlSequenceOfOperation value.
        // Matter spec Table 78.
        const VALID_BY_SEQ = {
            0: new Set([0, 3]),              // CoolingOnly
            1: new Set([0, 3]),              // CoolingOnlyWithReheat
            2: new Set([0, 4, 5]),           // HeatingOnly
            3: new Set([0, 4, 5]),           // HeatingOnlyWithReheat
            4: new Set([0, 1, 3, 4, 5]),     // CoolingAndHeating (Auto gated below)
            5: new Set([0, 1, 3, 4, 5]),     // CoolingAndHeatingWithReheat
        };

        const valid = VALID_BY_SEQ[seq];
        if (!valid) return options;  // Unknown sequence value — return unmodified

        // Auto(1) additionally requires the AUTO feature bit to be active
        if (!features.includes('AUTO')) {
            valid.delete(SYS_MODE_AUTO);
        }

        return options.filter(opt => valid.has(opt.value));
    }

    /**
     * Maps Thermostat setpoint attributes to the sibling Abs-limit attributes
     * that define their valid range. Values returned are already in Celsius
     * (post-ValueResolver) so callers need no further scaling.
     */
    getAttrLimits(cluster_id, attribute_id) {
        const THERMOSTAT = 513;
        if (cluster_id !== THERMOSTAT) return null;
        const LIMITS = {
            17: { min_attr_id: 5, max_attr_id: 6 },  // OccupiedCoolingSetpoint
            18: { min_attr_id: 3, max_attr_id: 4 },  // OccupiedHeatingSetpoint
            19: { min_attr_id: 5, max_attr_id: 6 },  // UnoccupiedCoolingSetpoint
            20: { min_attr_id: 3, max_attr_id: 4 },  // UnoccupiedHeatingSetpoint
        };
        return LIMITS[attribute_id] ?? null;
    }

    /**
     * SystemMode (513.28) declares nine values, and a given thermostat can
     * reach only some of them. ControlSequenceOfOperation (513.27) is what says
     * which: a heating-only furnace that is offered "Cool" answers the write
     * with CONSTRAINT_ERROR, which reaches the user as a control that visibly
     * does nothing.
     *
     * ★ Auto is listed ONLY for the two sequences that do both. The spec ties
     * it to supporting heat and cool together, and a thermostat that cannot
     * cool has nothing to switch between.
     *
     * ⚠ Precooling (6), FanOnly (7), Dry (8) and Sleep (9) appear under NO
     * sequence, so they are never offered. They are genuinely optional modes
     * and ControlSequenceOfOperation says nothing about them — there is no
     * declared fact here to read, and inventing one would put a mode on screen
     * on the strength of a guess. A device that really does one of them earns
     * its row by being added here, deliberately.
     *
     * @param {number} cluster_id
     * @param {number} attribute_id
     * @returns {{ gate_attr_id: number, allowed: Object<number, number[]> } | null}
     */
    getAttrOptionGate(cluster_id, attribute_id) {
        const THERMOSTAT  = 513;
        const SYSTEM_MODE = 28;
        if (cluster_id !== THERMOSTAT || attribute_id !== SYSTEM_MODE) return null;

        // SystemModeEnum:  0 Off · 1 Auto · 3 Cool · 4 Heat · 5 EmergencyHeat
        const OFF = 0, AUTO = 1, COOL = 3, HEAT = 4, EMERGENCY_HEAT = 5;

        // ControlSequenceOfOperationEnum, keyed by its value.
        return {
            gate_attr_id: 27,
            allowed: {
                0: [OFF, COOL],                                  // CoolingOnly
                1: [OFF, COOL],                                  // CoolingWithReheat
                2: [OFF, HEAT, EMERGENCY_HEAT],                  // HeatingOnly
                3: [OFF, HEAT, EMERGENCY_HEAT],                  // HeatingWithReheat
                4: [OFF, AUTO, COOL, HEAT, EMERGENCY_HEAT],      // CoolingAndHeating
                5: [OFF, AUTO, COOL, HEAT, EMERGENCY_HEAT],      // CoolingAndHeatingWithReheat
            },
        };
    }

    /**
     * Short, human-readable hint for a command argument whose meaning isn't
     * obvious from its name/type — units, scale, or value semantics. Returned
     * to the client as arg.hint and shown beneath the input. Keeps Matter field
     * semantics (LevelControl's 0–254 scale, the 1/10-second transition unit)
     * in the adapter instead of leaking protocol knowledge into the UI.
     *
     * @param {number} cluster_id
     * @param {string} arg_name
     * @returns {string|null}
     */
    getArgHint(cluster_id, arg_name) {
        const LEVEL_CONTROL = 8;
        if (cluster_id === LEVEL_CONTROL) {
            if (arg_name === 'Level')          return 'Raw level 0–254, not a percentage (254 = full, 127 ≈ 50%)';
            // TransitionTime is not answered here any more: reviseArgList
            // replaces it with transition_ms, in milliseconds, and that
            // descriptor carries its own wording. A hint about tenths of a
            // second would now describe a field nobody is shown.
        }
        return null;
    }

    /**
     * Matter owns its own fabric, so it can genuinely unpair a node.
     */
    get can_remove_node() {
        return true;
    }

    // ========================================================================
    // FIRMWARE (Matter OTA)
    // ========================================================================
    // Matter splits OTA across two device types and we sit on both sides of the
    // wire without implementing either ourselves:
    //   · OTA Requestor (type 18, cluster 42) — the DEVICE. It reports progress
    //     through the two attributes read below.
    //   · OTA Provider  (type 20, cluster 41) — serves the images. MatterFabric
    //     hosts one, which announces itself to every node on the fabric, resolves
    //     images against the Distributed Compliance Ledger and transfers them over BDX.
    //
    // ★ So there is no image hosting, signature checking or BDX in this file, and
    // there must never be: all of it lives in the library's provider, which
    // MatterFabric starts and MatterFirmware asks.

    // Matter's OtaUpdateStateEnum (cluster 42, attribute 2) collapsed onto the
    // five states the ProtocolAdapter contract defines. The delay states are not
    // separate to a person — a device waiting to retry a query is still querying,
    // and one waiting for permission to apply is still applying — so they fold
    // into the phase they belong to rather than becoming words nobody can act on.
    //
    // ★★ KEYED ON THE RESOLVED NAME, NOT THE ENUM NUMBER. UpdateState is a
    // `mapped` attribute, so what reaches the index is cluster_adapter_dict's
    // internal_value ('Idle', 'Downloading'), never the ordinal the device sent.
    // A table keyed on 0-8 would miss every single time and read as 'idle'
    // throughout a download — the silent-wrong-answer kind of failure, since
    // nothing throws and the card simply never moves.
    //
    // The ordinals are kept alongside as a fallback for the one case that puts a
    // raw number in the index: no adapter row for the value, where ValueResolver
    // logs MISSING_DATA and stores what arrived.
    static _FIRMWARE_STATE = {
        Unknown:              'idle',        // the device won't say; nothing known to be running
        Idle:                 'idle',
        Querying:             'checking',
        DelayedOnQuery:       'checking',    // busy response, will re-ask
        Downloading:          'downloading',
        Applying:             'applying',
        DelayedOnApply:       'applying',
        RollingBack:          'failed',      // image rejected, old firmware going back on
        DelayedOnUserConsent: 'applying',

        0: 'idle', 1: 'idle', 2: 'checking', 3: 'checking',
        4: 'downloading', 5: 'applying', 6: 'applying', 7: 'failed', 8: 'applying',
    };

    /**
     * Matter's operational transport on Wi-Fi and Ethernet is IPv6, and a
     * Thread device behind another machine's border router is reached over the
     * LAN's IPv6 too. A device that also answers on IPv4 hides a lost address
     * rather than surviving it.
     */
    get needs_lan_ipv6() {
        return true;
    }

    /**
     * We host the OTA Provider, so firmware genuinely can be updated from here.
     */
    get can_update_firmware() {
        return true;
    }

    // Every Matter device belongs to several apps at once (MatterSharing).
    get can_share_node() {
        return true;
    }

    /**
     * Installed version + live progress, both read from what we already hold.
     *
     * The version comes from the sync cache (Basic Information, refreshed each
     * sync and after the reboot that ends an update). Progress comes from the
     * LIVE cluster index instead, because that is the copy attribute reports
     * keep current — the sync cache would show whatever was true at the last
     * walk, which during a download is exactly the wrong answer.
     *
     * ⚠ The two hold DIFFERENT SPELLINGS of a value and it matters here. The
     * sync cache is raw wire data, so SoftwareVersion is the integer the device
     * sent. The cluster index is post-ValueResolver, so a `mapped` attribute
     * like UpdateState has already become its internal_value string.
     */
    getFirmware(node_id) {
        const Raw_Node = this._SYNC_CACHE.get(Number(node_id));

        const version = Raw_Node
            ? this._getAttr(Raw_Node, MatterAdapter.ATTRIBUTE.BASIC_INFO.SOFTWARE_VERSION)
            : null;
        const version_string = Raw_Node
            ? this._getAttr(Raw_Node, MatterAdapter.ATTRIBUTE.BASIC_INFO.SOFTWARE_VERSION_STRING)
            : null;

        // Cluster 42 lives on the ROOT endpoint, which is indexed like any other
        // (getEndpointList always prepends endpoint 0) even though it never
        // becomes a service.
        const Cluster = this.app.DeviceService?.getCluster(buildId(
            this.Fabric.fabric_cid, node_id, 0, MatterAdapter.CLUSTER.OTA_REQUESTOR
        ));

        // No cluster 42 at all — a device that declares no Requestor cannot be
        // updated over Matter and has no progress to report. 'idle' is the
        // honest answer: nothing is running. (Measured on this fabric: 8 of 11
        // nodes carry cluster 42; the other three must not break the card.)
        //
        // The value here is a RESOLVED name ('Idle', 'Downloading'), not an
        // ordinal — see _FIRMWARE_STATE.
        const reported_state = Cluster?.getAttribute(MatterAdapter.ATTRIBUTE.OTA_REQUESTOR.UPDATE_STATE);
        const state          = MatterAdapter._FIRMWARE_STATE[reported_state] ?? 'idle';

        // Spec-nullable, and null means "not saying" rather than zero — drawing
        // it as 0% would claim a download had made no progress.
        const raw_progress = Cluster?.getAttribute(MatterAdapter.ATTRIBUTE.OTA_REQUESTOR.UPDATE_STATE_PROGRESS);
        const progress = (state === 'downloading' && typeof raw_progress === 'number')
            ? raw_progress
            : null;

        const heard = this._FIRMWARE_HEARD.get(Number(node_id));

        return {
            version:        typeof version === 'number' ? version : null,
            version_string: version_string ?? null,
            state,
            progress,
            reported_at:    heard ? new Date(heard).toISOString() : null,
            attempt:        this._FIRMWARE_ATTEMPTS.get(Number(node_id))?.attempt || null,
        };
    }

    /**
     * Note that the device just said something about its update.
     *
     * ★ A device that goes silent mid-download never sends a last word, so
     * UpdateState keeps reading Downloading forever. Measured on a Thread switch
     * that dropped off the network at 15%: the card said "Downloading" with
     * nothing moving. The TIME of the last report is the only thing that tells
     * a slow transfer from a dead one — Downloading reports every few seconds.
     *
     * Also stamped when an update is started, so a device that never answers the
     * announcement at all goes quiet from that moment rather than never.
     */
    _stampFirmwareHeard(node_id) {
        this._FIRMWARE_HEARD.set(Number(node_id), Date.now());
    }

    /**
     * Count each download the device BEGINS — an entry into Downloading from
     * any other phase, never a repeated report of it.
     *
     * ★ A device that dies partway through is announced to again
     * and starts again from 0%, so a percentage alone reads as slow progress.
     * Measured on a Thread sensor that rebooted itself ~90s into every attempt:
     * 14%, Idle, 0%, 14%, Idle — indefinitely. The count is what says "loop".
     *
     * Counted from the WIRE value (the ordinal, before ValueResolver), folded
     * through _FIRMWARE_STATE, which accepts either spelling. Reset when an
     * update is started from here; after a server restart it counts from the
     * first download it sees, so it can only under-state.
     */
    _countFirmwareAttempt(node_id, raw_state) {
        const key    = Number(node_id);
        const phase  = MatterAdapter._FIRMWARE_STATE[raw_state] ?? 'idle';
        const Seen   = this._FIRMWARE_ATTEMPTS.get(key) ?? { phase: 'idle', attempt: 0 };
        const begins = phase === 'downloading' && Seen.phase !== 'downloading';
        this._FIRMWARE_ATTEMPTS.set(key, { phase, attempt: Seen.attempt + (begins ? 1 : 0) });
    }

    /**
     * Tell the core a node just restarted, from its RebootCount moving.
     *
     * ★ A sensor's first report after power-on can be a placeholder, not a
     * measurement. Measured on an IKEA ALPSTUGA (2026-10-22, PowerOnReboot):
     * at one second of uptime it sent 0 °C / 0 % / 0 ppm, then real values two
     * seconds later — and the 0 °C put the room in its "Pipe Freeze" band. The
     * count rides on endpoint 0, AHEAD of the endpoint readings in the same
     * report; the StartUp event arrives after them, too late to use.
     *
     * Compared with the indexed value, so the first count heard after OUR
     * restart (nothing indexed yet) or a resubscribe (unchanged) is not a
     * reboot. Any change counts: a factory reset starts the count from 0.
     */
    _noteRebootCount(node_id, raw_value) {
        const cluster_cid = buildId(this.Fabric.fabric_cid, node_id, 0, MatterAdapter.CLUSTER.GENERAL_DIAGNOSTICS);
        const previous    = this.app.DeviceService?.getCluster(cluster_cid)
            ?.getAttribute(MatterAdapter.ATTRIBUTE.GENERAL_DIAGNOSTICS.REBOOT_COUNT);
        if (previous == null || Number(previous) === Number(raw_value)) return;
        this.dispatchEvent({ event: 'node_rebooted', node_cid: buildId(this.Fabric.fabric_cid, node_id) });
    }

    // ========================================================================
    // MESH (Thread)
    // ========================================================================

    /**
     * Matter-over-Thread devices form a Thread mesh, and the local border
     * router can map it.
     */
    get can_map_mesh() {
        return true;
    }

    /**
     * On the Thread mesh: the node reported a ThreadNetworkDiagnostics cluster
     * on any endpoint at its last sync.
     */
    isMeshNode(node_cid) {
        return this._indexedClusters(node_cid, MatterAdapter.CLUSTER.THREAD_DIAGNOSTICS).length > 0;
    }

    /**
     * Does it relay for the mesh, by the last mesh walk, else by its own word:
     *   'active'  — Router or Leader: actively forwarding traffic for the mesh.
     *   'standby' — REED (Router-Eligible End Device): mains-powered and capable
     *               of routing, promoted to Router by the mesh only when needed.
     *   null      — not a repeater ((Sleepy)EndDevice), or the role is unknown.
     *
     * ★ WHAT THE MESH SHOWS OUTRANKS WHAT THE DEVICE REPORTED, as in networkOf.
     * A device promoted by the mesh need not report its new RoutingRole, and a
     * restart does not correct the stored one (2026-12-26: a night light
     * routing for the mesh still read REED). A walk calls every device that is
     * not routing an end device, so whether that one COULD route is still the
     * device's own word.
     */
    repeaterRole(node_cid) {
        const reported = this._reportedRepeaterRole(node_cid);
        const Seen = this.app.DeviceService.getLastMesh(this.protocol)
            ?.devices.find(D => D.node_cid === node_cid);
        if (Seen?.role === 'router')     return 'active';
        if (Seen?.role === 'end_device') return reported && 'standby';
        return reported;
    }

    // From ThreadNetworkDiagnostics RoutingRole, as the catalog names it.
    _reportedRepeaterRole(node_cid) {
        for (const Cluster of this._indexedClusters(node_cid, MatterAdapter.CLUSTER.THREAD_DIAGNOSTICS)) {
            const role = Cluster.getAttribute(MatterAdapter.ATTRIBUTE.THREAD_DIAGNOSTICS.ROUTING_ROLE);
            if (role == null) continue;
            return MatterAdapter._REPEATER_ROLE[role] ?? null;
        }
        return null;
    }

    static _REPEATER_ROLE = { Router: 'active', Leader: 'active', REED: 'standby' };

    // A node's indexed clusters of one id, on any endpoint — the index's copy,
    // so the answer matches what every other surface shows for the node.
    _indexedClusters(node_cid, cluster_id) {
        const DS = this.app.DeviceService;
        return DS.getEndpointsByNode(node_cid)
            .map(Endpoint => DS.getCluster(`${Endpoint.endpoint_cid}.${cluster_id}`))
            .filter(Boolean);
    }

    /**
     * Thread, Wi-Fi or Ethernet, from the node's own NetworkInterfaces list
     * (GeneralDiagnostics 51/0) as of the last sync — the first operational
     * interface of a kind we name. A node not synced since boot (offline,
     * unindexed) falls back to its stored hardware_id (_getHardwareId): an
     * 8-byte EUI64 is a Thread radio, a 6-byte MAC is Wi-Fi or Ethernet —
     * which of the two a MAC cannot tell, hence 'ip'.
     */
    connectionOf(node_row) {
        const Raw_Node   = this._SYNC_CACHE.get(Number(node_row?.node_id));
        const Interfaces = this._getRawAttr(Raw_Node, 0,
            MatterAdapter.CLUSTER.GENERAL_DIAGNOSTICS,
            MatterAdapter.ATTRIBUTE.GENERAL_DIAGNOSTICS.NETWORK_INTERFACES
        );
        for (const Interface of Array.isArray(Interfaces) ? Interfaces : []) {
            if ((Interface?.[1] ?? Interface?.isOperational) === false) continue;
            const connection = MatterAdapter._CONNECTION_OF_INTERFACE[Interface?.[7] ?? Interface?.type];
            if (connection) return connection;
        }

        const bytes = node_row?.hardware_id?.split(':').length;
        if (bytes === 8) return 'thread';
        if (bytes === 6) return 'ip';
        return null;
    }

    // GeneralDiagnostics InterfaceTypeEnum -> connection. Cellular (3) and
    // Unspecified (0) are not named; a node with only those falls through.
    static _CONNECTION_OF_INTERFACE = { 1: 'wifi', 2: 'ethernet', [MatterAdapter.INTERFACE_TYPE_THREAD]: 'thread' };

    /**
     * Matter's part of the network map (ProtocolAdapter.networkSegment).
     *
     *   Thread    the last mesh walk, re-keyed onto our devices: each device's
     *             path home with its link quality (never every repeater to every
     *             other, which draws a web). Our border router IS the server's
     *             node when it runs on it, marked as one, else it is under the LAN. A repeater
     *             that is not one of our devices stays on the map, since ours may
     *             go through it, named when it is another border router announcing
     *             itself. End devices that are not ours are one counted node
     *             under each repeater. A Thread device the walk did not place hangs off the
     *             border router of the mesh it says it is ON (networkOf `own`):
     *             ours when that is ours or it cannot say (asleep through the
     *             walk, offline, no walk yet), else that mesh's own border
     *             router under the LAN — the way we really reach it, and a
     *             mesh we cannot walk, so unmeasured. A mesh no border router
     *             announces gets one that is not answering.
     *   Wi-Fi     every Wi-Fi device under the house's router / Wi-Fi ('lan'),
     *             with its RSSI where it reports one (54/4). The access point's
     *             BSSID (54/0) is that node's detail, as the devices see it.
     *   Ethernet  and a device whose interface is not known ('ip'): under the
     *             same node, by wire (or by whichever of the two it uses).
     */
    networkSegment(Rows_) {
        const nodes = [], links = [], devices = {};
        const device_of = new Map(Rows_.map(Row => [Row.node_cid, Row.device_cid]));

        const Mesh = this.app.DeviceService.getLastMesh(this.protocol);
        const Announced_ = Mesh?.border_routers ?? [];
        // Named as the Thread card names it: the server it runs on, else its
        // address. What it announces itself as is too long to sit on the map.
        const borderRouterLabel = BR => {
            const name = BR.server ?? BR.address ?? BR.name;
            return { name, detail: [BR.name, BR.network, BR.address].filter(v => v && v !== name).join(' · ') };
        };
        const is_local = this._BorderRouter.is_local;

        const id_of   = new Map();   // extended address -> map id
        const unknown = new Set();   // extended address of each end device that is not ours
        let border_router = null;
        for (const Radio of Mesh?.devices ?? []) {
            const device_cid = Radio.node_cid ? device_of.get(Radio.node_cid) : null;
            const id = is_local && Radio.role === 'border_router' ? 'server'
                : device_cid ?? `${this.protocol}.thread.${Radio.id}`;
            id_of.set(Radio.id, id);
            const Announced = Announced_.find(BR => BR.id === Radio.id);
            if (id === 'server') nodes.push({ id, border_router: { network: Mesh.network } });
            else if (device_cid) devices[device_cid] = { role: Radio.role, sleepy: Radio.sleepy };
            // Our border router is equipment; any other radio is a device on
            // the mesh that is not ours, filtered with Thread like ours are —
            // another hub's border router named as it announces itself.
            else if (Radio.role === 'border_router') nodes.push({ id, role: Radio.role, online: Radio.answered, detail: Mesh.network, ...(Announced && borderRouterLabel(Announced)) });
            else if (Announced) nodes.push({ id, role: 'border_router', ...borderRouterLabel(Announced), online: Radio.answered, infra: false, connection: 'thread' });
            else if (Radio.role === 'end_device') unknown.add(Radio.id);
            else nodes.push({ id, role: Radio.role, sleepy: Radio.sleepy, online: Radio.answered, infra: false, connection: 'thread' });
            if (Radio.role === 'border_router') border_router = id;
        }
        const addMeshLink = (Link, to = id_of.get(Link.to)) => links.push({
            ...Link,
            from:     id_of.get(Link.from),
            to,
            radio:    'Thread',
            measured: Link.rssi != null,
            readings: (Link.readings ?? []).map(R => ({ ...R, heard_by: id_of.get(R.heard_by) ?? R.heard_by })),
        });
        const Unknown_Links = new Map();   // parent's extended address -> links to its unknown devices
        for (const Link of Mesh?.links ?? []) {
            if (!Link.on_path) continue;
            if (!unknown.has(Link.to)) { addMeshLink(Link); continue; }
            if (!Unknown_Links.has(Link.from)) Unknown_Links.set(Link.from, []);
            Unknown_Links.get(Link.from).push(Link);
        }
        // One node per parent, on the line of its weakest device.
        for (const [parent, Links_] of Unknown_Links) {
            const id = `${id_of.get(parent)}.unknown`;
            nodes.push({ id, role: 'end_device', count: Links_.length, infra: false, connection: 'thread' });
            addMeshLink(Links_.reduce((W, L) => ((L.rssi ?? Infinity) < (W.rssi ?? Infinity) ? L : W)), id);
        }

        // No walk yet: the Thread devices still need somewhere to hang.
        const thread_parent = () => {
            if (border_router) return border_router;
            if (is_local) return 'server';
            border_router = `${this.protocol}.thread`;
            nodes.push({ id: border_router, role: 'border_router' });
            return border_router;
        };

        // Another mesh's border router, reached over the LAN; one per mesh.
        const foreign_parent = Network_ => {
            const id = `${this.protocol}.thread.network.${Network_.network_id}`;
            if (!nodes.some(N => N.id === id)) {
                const Announced = Announced_.find(BR => BR.network_id === Network_.network_id);
                nodes.push(Announced
                    ? { id, role: 'border_router', ...borderRouterLabel(Announced), online: true }
                    : { id, role: 'border_router', missing_network: Network_.network ?? Network_.network_id, online: false });
                links.push({ from: 'lan', to: id, kind: 'ip' });
            }
            return id;
        };

        const bssids = new Set();
        for (const Row of Rows_) {
            if (Row.connection === 'thread') {
                if (!devices[Row.device_cid]) {
                    const Network_ = this.networkOf(Row.node_id);
                    const parent = Network_?.own === false ? foreign_parent(Network_) : thread_parent();
                    links.push({ from: parent, to: Row.device_cid, kind: 'thread' });
                }
            } else if (Row.connection === 'wifi') {
                const bssid = this._bssid(this._SYNC_CACHE.get(Number(Row.node_id)));
                if (bssid) bssids.add(bssid);
                const rssi = this.app.DeviceService.getWifiRssi(Row.node_cid, this.protocol);
                links.push({ from: 'lan', to: Row.device_cid, kind: 'wifi', radio: 'WiFi', rssi, measured: rssi != null });
            } else {
                links.push({ from: 'lan', to: Row.device_cid, kind: Row.connection });
            }
        }

        // Our border router is another box, reached over the LAN.
        if (border_router && border_router !== 'server') {
            links.push({ from: 'lan', to: border_router, kind: 'ip' });
        }
        if (bssids.size) nodes.push({ id: 'lan', detail: [...bssids].sort().join(', ') });
        return { nodes, devices, links };
    }

    /** The access point a Wi-Fi node is joined to (WiFiNetworkDiagnostics BSSID), as colon hex, or null. */
    _bssid(Raw_Node) {
        const raw = this._getRawAttr(Raw_Node, 0, MatterAdapter.CLUSTER.WIFI_DIAGNOSTICS, MatterAdapter.ATTRIBUTE.WIFI_DIAGNOSTICS.BSSID);
        if (typeof raw !== 'string' || raw === '') return null;
        const bytes = this._bytesOf(raw);
        return bytes.length === 6 ? [...bytes].map(b => b.toString(16).padStart(2, '0')).join(':') : null;
    }

    /**
     * The Thread mesh from the border router, with each radio named as the
     * node it belongs to.
     *
     * ★ THE JOIN IS THE LIVE NetworkInterfaces HARDWARE ADDRESS of the Thread
     * interface (GeneralDiagnostics 51/0, struct field 4, type 4) — which on
     * Thread IS the extended address the mesh reports. Three routes that look
     * equivalent are not:
     *   • node.hardware_id is a reading taken at commissioning, and a Thread
     *     extended address can change when the device re-attaches — one node
     *     here had moved on from its stored value.
     *   • ThreadNetworkDiagnostics ExtAddress (53/63) is optional, and null on
     *     every device measured.
     *   • Matter's own NeighborTable (53/7) carries extended addresses as JSON
     *     numbers, and a 64-bit value does not survive that.
     * So the nodes are fetched fresh rather than read from the sync cache.
     */
    async getMeshTopology() {
        const Mesh = await this._BorderRouter.getTopology();
        const SERVERS = await this._BorderRouter.serverNames(Mesh.border_routers.map(BR => BR.address));
        for (const BR of Mesh.border_routers) BR.server = SERVERS.get(BR.address) ?? null;

        // A radio is matched by its extended address, else by its mesh-local
        // address — some devices report their factory EUI-64 as the interface's
        // hardware address rather than the extended address the mesh knows them
        // by (a U-tec lock does). See ThreadBorderRouter.js.
        const node_cid_of     = new Map();   // ext address (hex)       -> node_cid
        const node_cid_of_iid = new Map();   // IPv6 interface id (hex) -> node_cid
        if (this.isConnected() && this.Fabric) {
            const Raw_Nodes = await this._freshRawNodes();
            for (const Raw_Node of Raw_Nodes ?? []) {
                const Thread_ = this._threadInterface(Raw_Node);
                if (!Thread_) continue;
                const node_cid = buildId(this.Fabric.fabric_cid, Raw_Node.node_id);
                if (Thread_.address) node_cid_of.set(Thread_.address, node_cid);
                for (const iid of Thread_.iids) node_cid_of_iid.set(iid, node_cid);
            }
        }

        for (const Device of Mesh.devices) {
            Device.node_cid = node_cid_of.get(Device.id)
                ?? (Device.ml_eid_iid ? node_cid_of_iid.get(Device.ml_eid_iid) : null)
                ?? null;
        }
        return Mesh;
    }

    /**
     * A node's Thread interface as it reports it: the hardware address, as
     * bare lower-case hex (the border router's spelling of an extended
     * address), and the interface id of every IPv6 address on it — one of
     * which is the mesh-local address the border router also lists. Null for
     * a node not on Thread.
     */
    _threadInterface(Raw_Node) {
        const Interfaces = this._getRawAttr(Raw_Node, 0,
            MatterAdapter.CLUSTER.GENERAL_DIAGNOSTICS,
            MatterAdapter.ATTRIBUTE.GENERAL_DIAGNOSTICS.NETWORK_INTERFACES
        );
        if (!Array.isArray(Interfaces)) return null;

        for (const Interface of Interfaces) {
            const type = Interface?.[7] ?? Interface?.type;
            if (type !== MatterAdapter.INTERFACE_TYPE_THREAD) continue;
            const raw = Interface[4] ?? Interface.hardwareAddress;
            const address = (typeof raw === 'string' && raw !== '')
                ? this._bytesOf(raw).toString('hex') : null;
            const iids = [];
            for (const ip of Interface[6] ?? Interface.iPv6Addresses ?? []) {
                if (typeof ip !== 'string') continue;
                const bytes = this._bytesOf(ip);
                if (bytes.length === 16) iids.push(bytes.subarray(8).toString('hex'));
            }
            return { address, iids };
        }
        return null;
    }

    // ========================================================================
    // NETWORK — which Thread network this server uses, and moving onto it
    // ========================================================================
    // ★ THE SELECTED NETWORK IS THE STORED THREAD DATASET. It is what a device
    // paired over Bluetooth is put on, so it is the house's network by definition.
    //
    // ★★ NOTHING MOVES BY ITSELF. Choosing a network only records it. Each device
    // is then moved by hand (moveNodeNetwork), and our border router last, by hand
    // (switchBorderRouter). A Pending Dataset, which asked a whole network to follow
    // by itself, was removed on 2026-11-04: on 2026-11-02 both sleepy devices that
    // had to follow one were stranded, and hand moves had landed every time.
    //
    // ★ "OWN" AND "SELECTED" ARE DIFFERENT QUESTIONS, both answered by networkOf.
    // The map draws where a device physically is — under our border router or
    // another one — so it asks `own`. The badge asks whether it is where it
    // belongs, `selected`. They differ while devices are being moved
    // to a chosen network, or when this server runs no border router at all.

    // The fail-safe a move is made under, and how long the confirm is left to
    // land before it runs out. Measured on an IKEA sleepy device (2026-11-01):
    // reachable again ~2 minutes after ConnectNetwork.
    static NETWORK_MOVE_FAILSAFE_S  = 300;
    static NETWORK_MOVE_MARGIN_MS   = 30_000;
    // ConnectNetwork's reply is expected to be lost — the device leaves the
    // path it would come back on — so it is not waited for long.
    static NETWORK_CONNECT_REPLY_MS = 45_000;
    static NETWORK_READ_MS          = 20_000;
    static NETWORK_RETRY_MS         = 5_000;
    // How often a move asks our own border router whether a device it cannot
    // reach has turned up on the network anyway (see _moveNode).
    static NETWORK_HEARD_CHECK_MS   = 60_000;
    // How long after a failed move's fail-safe runs out the mesh is walked
    // again: time for the device to rejoin its old network (about a minute,
    // measured 2026-12-21). See _walkAfterReturn.
    static NETWORK_RETURN_WALK_MS   = 90_000;
    static NETWORKING_SUCCESS       = 0;   // NetworkCommissioningStatusEnum Success
    // NetworkCommissioningStatusEnum and CommissioningErrorEnum, for refusals.
    static _NETWORKING_STATUS = {
        1: 'OutOfRange', 2: 'BoundsExceeded', 3: 'NetworkIdNotFound', 4: 'DuplicateNetworkId',
        5: 'NetworkNotFound', 6: 'RegulatoryError', 7: 'AuthFailure', 8: 'UnsupportedSecurity',
        9: 'OtherConnectionFailure', 10: 'IPV6Failed', 11: 'IPBindFailed', 12: 'UnknownError',
    };
    static _COMMISSIONING_ERROR = {
        1: 'ValueOutsideRange', 2: 'InvalidAuthentication', 3: 'NoFailSafe', 4: 'BusyWithOtherAdmin',
    };

    get can_choose_network() {
        return true;
    }

    get network_technology() {
        return 'Thread';
    }

    /**
     * The network this server has chosen, or null.
     *
     * ★ ONLY A NETWORK SOMEBODY SELECTED, never our own border router's for want
     * of one: a new device is handed the stored credentials or none. Answering
     * with our own once had the Thread card say "Selected", and take away its
     * Select button, on a server whose next Thread device would have no network.
     *
     * @returns {{network_id: string, network: string|null}|null}
     */
    selectedNetwork() {
        return this._threadSelection;
    }

    /**
     * The Thread network a node is joined to, as the node itself reports it:
     * { network_id, network, own, selected, moving }. THE one answer to "which
     * network is this device on" — a device moved here from another server
     * without a factory reset keeps the network it was on, and pairing never
     * moves it.
     *   own       is that the network our border router runs (null: no walk)
     *   selected  is it the one this server has chosen (null: none chosen)
     *   moving    a move onto the selected network is under way
     * Null for a node not on Thread or that does not say.
     *
     * ★ The id is the connected entry of NetworkCommissioning Networks (49/1):
     * an octet string, so exact. ThreadNetworkDiagnostics ExtendedPanId (53/4)
     * holds the same id as a JSON number, and 64 bits do not survive that.
     *
     * @param {string|number} node_id
     * @returns {{network_id: string, network: string|null, own: boolean|null, selected: boolean|null, moving: boolean}|null}
     */
    networkOf(node_id) {
        const id = Number(node_id);
        const Raw_Node = this._SYNC_CACHE.get(id);
        if (!this._threadInterface(Raw_Node)) return null;

        const Found = this._networkFound(id, Raw_Node);
        if (!Found) return null;

        const own_id      = this.app.DeviceService.getLastMesh(this.protocol)?.network_id ?? null;
        const selected_id = this.selectedNetwork()?.network_id ?? null;
        return {
            network_id: Found.network_id,
            network:    Found.network,
            own:        own_id      ? Found.network_id === own_id      : null,
            selected:   selected_id ? Found.network_id === selected_id : null,
            moving:     this._MOVING.has(id),
        };
    }

    // ★ THE STORED VALUE IS THE LAST RESORT. A device can change network without
    // saying so: an IKEA switch moved to a new network on 2026-11-04 and its stored
    // value still named the old one. So what was seen outranks what was reported:
    // the live read that ended a move, then being in our own mesh walk.
    _networkFound(id, Raw_Node) {
        const Moved = this._MOVED_TO.get(id);
        if (Moved) return Moved;

        // ★ A walk taken while a failed move's fail-safe still ran saw the device
        // on the network it was moving to, which it then left (2026-12-21: the
        // card read "on e7c0" for 15 minutes after a failed move, so Move was
        // not offered). Its own report decides until a later walk.
        const Mesh = this.app.DeviceService.getLastMesh(this.protocol);
        const returns_at = this._MOVE_RETURNS_AT.get(id);
        const mesh_current = !returns_at || Date.parse(Mesh?.captured_at ?? '') >= returns_at;
        if (mesh_current && Mesh?.network_id && this.Fabric) {
            const node_cid = buildId(this.Fabric.fabric_cid, id);
            if (Mesh.devices?.some(D => D.node_cid === node_cid)) {
                return { network_id: Mesh.network_id, network: Mesh.network ?? null };
            }
        }

        const stored = attribute_id => this._getRawAttr(Raw_Node, 0, MatterAdapter.CLUSTER.NETWORK_COMMISSIONING, attribute_id);
        const network_id = this._reportedNetworkId(
            stored(MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.NETWORKS),
            stored(MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.LAST_NETWORKING_STATUS),
            stored(MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.LAST_NETWORK_ID));
        if (!network_id) return null;
        // Named by its id from what border routers announce: the device's own
        // diagnostic name can stay on the network it left, as "connected" can.
        const name = this._BorderRouter?.networkName(network_id) ?? this._getRawAttr(Raw_Node, 0,
            MatterAdapter.CLUSTER.THREAD_DIAGNOSTICS, MatterAdapter.ATTRIBUTE.THREAD_DIAGNOSTICS.NETWORK_NAME);
        return { network_id, network: typeof name === 'string' && name !== '' ? name : null };
    }

    // Which network a device is on, for SHOWING it, from what it reported: the
    // connected entry; else the network its last connect SUCCEEDED on; else the
    // only one it holds.
    //
    // ★ A STORED "connected" CAN STAY FALSE FOR GOOD. Devices report this list
    // once in the middle of a move, while they really are not attached yet, and
    // never again once they are (2026-12-10: two IKEA devices and a sensor, on
    // tst and on dev alike, "connected: false" on the network they were plainly
    // working on). A device holding one network is on that one: it can be on no
    // other, and it answers over it.
    //
    // ★ THE LAST SUCCESSFUL CONNECT OUTRANKS WHAT IS HELD. A night light told to
    // join a new network went straight back to its old one while holding only
    // the new one's entry, for the five minutes of its fail-safe (2026-12-10).
    // LastNetworkID with a Success status said so, and it was right for all four
    // devices moved that night.
    //
    // ⚠ NEVER for deciding a move has ARRIVED (_moveNode's joined): mid-move the
    // list holds only the new network, so this would say "there" before it is.
    _reportedNetworkId(Networks_, last_status, last_id) {
        const joined = this._joinedNetworkId(Networks_);
        if (joined) return joined;
        const last = last_status === MatterAdapter.NETWORKING_SUCCESS ? this._hexOf(last_id) : null;
        if (last) return last;
        const Held_ = Array.isArray(Networks_) ? Networks_ : [];
        return Held_.length === 1 ? this._hexOf(Held_[0]?.[0] ?? Held_[0]?.networkId) : null;
    }

    // The connected network's id in a NetworkCommissioning Networks list, as
    // bare lower-case hex, or null. Strict: what a move waits for.
    _joinedNetworkId(Networks_) {
        const Joined = (Array.isArray(Networks_) ? Networks_ : []).find(N => (N?.[1] ?? N?.connected) === true);
        return this._hexOf(Joined?.[0] ?? Joined?.networkId);
    }

    // A network id as it arrives (hex) to bare lower-case hex, or null.
    _hexOf(raw) {
        return typeof raw === 'string' && raw !== '' ? this._bytesOf(raw).toString('hex') : null;
    }

    // What our own border router runs, or nulls with the reason when this
    // server has none (or it does not answer).
    async _ownBorderRouter() {
        try {
            const hex = await this._BorderRouter.readActiveDataset();
            return {
                hex,
                Network: hex ? ThreadBorderRouter.summarizeDataset(hex) : null,
                error:   null,
            };
        } catch (err) {
            return { hex: null, Network: null, error: err.message };
        }
    }

    /**
     * Every Thread network this server can see, for the Thread card:
     *   selected        { network_id, network } this server has chosen, or null
     *   border_router   { network_id, network } our own runs, or null
     *   border_router_error  why there is none to read, or null
     *   needs_border_router  [{ node_cid }] our devices it cannot leave behind
     *   networks       [{ network_id, network, selected, own, border_routers:
     *                    [{ name, address, here, server }] }] — selected first,
     *                   then ours; `server` the name of the server of ours it
     *                   runs on, when that server has one (serverNames)
     *   elsewhere       [{ node_cid, network_id, network }] our devices not on the
     *                   selected network
     *   can_start_network  our own border router answers and runs no network,
     *                   and no radio change is carrying one onto it
     *   carrying        { network_id, network } a radio change is putting onto
     *                   our border router's new radio now, or null
     *                   (_followRadio)
     *   radio_starting  our border router is starting on a radio just chosen
     *   setup_command   how to install a border router here, when none is
     *                   installed; else null
     *   radio           the radio our own border router drives
     *                   (ThreadBorderRouter.radio), when one is installed here;
     *                   else null
     *   install         installing or updating one here
     *                   (BorderRouterInstall.status), when none is installed,
     *                   one is being installed or updated, or a newer one is
     *                   on offer; else null. `can_install` says whether Install
     *                   is offered, `update` ({ from, to }) whether Update is.
     *
     * Border routers are heard fresh (mDNS, ~2 s), not from the last walk: a
     * router just plugged in is what this list is opened to find.
     */
    async getNetworks() {
        await this._refreshThreadSelection();
        const Selected = this.selectedNetwork();
        const Own      = await this._ownBorderRouter();
        const here_id  = this.app.DeviceService.getLastMesh(this.protocol)?.devices
            ?.find(D => D.role === 'border_router')?.id ?? null;

        const By_Id = new Map();
        const entry = (network_id, network) => {
            if (!By_Id.has(network_id)) {
                By_Id.set(network_id, {
                    network_id, network: network ?? null,
                    selected: network_id === Selected?.network_id,
                    own:      network_id === Own.Network?.network_id,
                    border_routers: [],
                });
            }
            const Entry = By_Id.get(network_id);
            Entry.network ??= network ?? null;
            return Entry;
        };
        if (Selected)    entry(Selected.network_id, Selected.network);
        if (Own.Network) entry(Own.Network.network_id, Own.Network.network);
        const Heard_ = await this._BorderRouter.browseBorderRouters();
        const here = BR => here_id != null && BR.id === here_id;
        const SERVERS = await this._BorderRouter.serverNames(Heard_.filter(BR => !here(BR)).map(BR => BR.address));
        for (const BR of Heard_) {
            entry(BR.network_id, BR.network).border_routers.push({
                name: BR.name, address: BR.address, here: here(BR), server: SERVERS.get(BR.address) ?? null,
            });
        }

        const elsewhere = [];
        for (const Node of Object.values(this.app.DeviceService.getAllNodes() ?? {})) {
            if (Node.protocol !== this.protocol) continue;
            const Network_ = this.networkOf(Node.node_id);
            if (Network_?.selected === false) {
                elsewhere.push({ node_cid: Node.node_cid, network_id: Network_.network_id,
                                 network: Network_.network, moving: Network_.moving });
            }
        }

        const Service = await this._otbrService();
        const rank = N => (N.selected ? 0 : N.own ? 1 : 2);
        return {
            technology:          this.network_technology,
            selected:            Selected,
            border_router:       Own.Network ? { network_id: Own.Network.network_id, network: Own.Network.network } : null,
            border_router_error: Own.error,
            needs_border_router: this._needingBorderRouter(Own, Heard_, here_id).map(node_cid => ({ node_cid })),
            networks:            [...By_Id.values()].sort((a, b) =>
                                     rank(a) - rank(b) || String(a.network).localeCompare(String(b.network))),
            elsewhere,
            can_start_network:   !Own.error && !Own.Network && !this._Carrying,
            carrying:            this._Carrying,
            radio_starting:      this._radio_starting,
            setup_command:       Service === null ? ThreadBorderRouter.SETUP_COMMAND : null,
            radio:               Service !== null && this._BorderRouter.is_local ? this._BorderRouter.radio() : null,
            install:             await this._installState(Service),
        };
    }

    async _installState(Service) {
        const Install = this.app.BorderRouterInstall;
        if (!Install) return null;
        const Offer_ = Service !== null && !Install.running && Install.updateAvailable
            ? await Install.updateOffer() : null;
        if (Service !== null && !Install.running && !Offer_) return null;
        return {
            ...await Install.status(),
            can_install: Service === null && Install.available && !Install.running,
            update:      Offer_ ? { from: Offer_.from, to: Offer_.to, by_hand: !!Offer_.by_hand } : null,
        };
    }

    // Install where none is installed; where one is, Update — one we
    // installed, to a newer version, or one built by hand, switched to ours
    // (BorderRouterInstall.updateOffer, Q14b), which BorderRouterInstall.begin
    // refuses without.
    async installBorderRouter(actor) {
        if (await this._otbrService() === null) return this.app.BorderRouterInstall.begin(actor);
        if (!await this.app.BorderRouterInstall.updateOffer()) {
            throw new Error('A border router is already installed on this server.');
        }
        return this.app.BorderRouterInstall.begin(actor, { mode: 'update' });
    }

    async getRadios() {
        const Services_ = this.app.Dictionaries.threadRadioServices();
        return { current: this._BorderRouter.radio(), ...await this._BorderRouter.listRadios(Services_) };
    }

    // The restart it causes renews the Thread devices' reports like any
    // other (_borderRouterStarted).
    //
    // ★ NONE (D14) SWITCHES OUR BORDER ROUTER OFF, which is our border router
    // leaving its network: refused by the same check as Switch border router
    // (_borderRouterStillNeeded), as an answer naming the devices. A border
    // router running no network (its radio gone, say) is needed by nothing.
    //
    // ★★ A NEW RADIO KEEPS THE NETWORK (spec §3.2). otbr-agent keeps its network
    // in a file named after the RADIO's own EUI-64 (/var/lib/thread/
    // 0_<eui64>.data; OpenThread's posix settingsFileInit, and otbr-agent has no
    // option to name it). The same radio on another link (USB, Wi-Fi, cable)
    // finds its file and comes back on its network by itself; a DIFFERENT radio
    // comes up running none, where Start would begin a new network while every
    // device stayed on the old one. So a change made while our border router was
    // in use carries the network it last ran onto the new radio (_followRadio).
    // One switched off (none) carries nothing: Switch offers the selected network.
    //
    // A change is answered with `network`, the { network_id, network } being
    // carried, or null when there is none to carry.
    async setRadio(choice) {
        const Own     = await this._ownBorderRouter();
        const was_off = this._BorderRouter.radio()?.kind === 'none';
        if (choice?.kind === 'none') {
            const Busy = Own.Network ? await this._borderRouterStillNeeded(Own) : null;
            if (Busy) return { ok: false, ...Busy };
        }
        const before_started = (await this._otbrService())?.started ?? null;
        const Result = await this._BorderRouter.setRadio(choice, this.app.Dictionaries.threadRadioServices());
        const hex = was_off ? null : Own.hex ?? this._BorderRouter.lastActiveDataset();
        if (!Result?.ok || !Result.changed || choice?.kind === 'none') return Result;

        const Target = hex ? ThreadBorderRouter.summarizeDataset(hex) : null;
        if (!Target) {
            log(this.app, 'WARN', 'Matter', `No Thread network to put onto the new radio: ${was_off
                ? 'the border router was switched off' : 'none has been seen on this border router'}`);
        }
        this._followRadio(Target ? hex : null, Target, before_started).catch(err =>
            log(this.app, 'ERROR', 'Matter', 'Following the border router onto its new radio failed', err));
        return { ...Result, network: this._Carrying };
    }

    /**
     * Follow our border router onto its new radio, and put `hex` onto it if it
     * comes up running no network. In the background after setRadio answers,
     * since a network radio may take minutes to answer; Start and Switch are
     * refused while there is one to put on (_carryingRefusal), and the card says
     * what is happening. With nothing to carry (`hex` null) the log still says
     * what it came up on. A newer radio change takes over from an older one.
     *
     * ★ ONLY A PROCESS STARTED AFTER THE CHANGE IS ASKED: the chooser does not
     * wait for the restart, and the old process answers with the old network
     * until it goes.
     *
     * ★ A new radio that comes up on a network of its own (one it once ran on
     * this server) is LEFT ON IT, and the log says so: the card offers Switch,
     * and moving it unasked could take it from devices that need it.
     *
     * @param {string|null} hex        the network our border router ran
     * @param {object|null} Target     that network, summarized
     * @param {number|null} before_started  its process start before the change
     */
    async _followRadio(hex, Target, before_started) {
        const gen = ++this._carry_gen;
        this._Carrying       = Target ? { network_id: Target.network_id, network: Target.network } : null;
        this._radio_starting = true;
        const name    = Target?.network ?? Target?.network_id;
        const current = () => gen === this._carry_gen;
        const until   = Date.now() + MatterAdapter.CARRY_NETWORK_MS;
        try {
            while (current() && Date.now() < until) {
                await new Promise(resolve => setTimeout(resolve, MatterAdapter.CARRY_NETWORK_POLL_MS));
                const Service = await this._otbrService();
                if (!Service?.active || !Service.started || Service.started === before_started) continue;
                const Own = await this._ownBorderRouter();
                if (Own.error || !current()) continue;
                if (!Target) {
                    log(this.app, Own.Network ? 'INFO' : 'WARN', 'Matter', Own.Network
                        ? `Border router's new radio came up on ${Own.Network.network ?? Own.Network.network_id}`
                        : 'Border router\'s new radio came up with no Thread network');
                    return;
                }
                if (Own.Network?.network_id === Target.network_id) {
                    log(this.app, 'INFO', 'Matter', `Border router is back on ${name} with its new radio`);
                    return;
                }
                if (Own.Network) {
                    log(this.app, 'WARN', 'Matter', `Border router's new radio came up on its own Thread network ` +
                        `${Own.Network.network ?? Own.Network.network_id}, not ${name}; left on it`);
                    return;
                }
                try {
                    await this._BorderRouter.switchTo(hex);
                    log(this.app, 'INFO', 'Matter', `Border router's new radio came up with no Thread network: ${name} put onto it`);
                    return;
                } catch (err) {
                    log(this.app, 'DEBUG', 'Matter', `Putting ${name} onto the new Thread radio: ${err.message}; trying again`);
                }
            }
            if (current()) {
                log(this.app, 'WARN', 'Matter', `${Target ? `${name} was not put onto the new Thread radio: the` : 'The'} border router did not ` +
                    `answer on its new radio within ${MatterAdapter.CARRY_NETWORK_MS / 60_000} minutes`);
            }
        } finally {
            if (current()) {
                this._Carrying       = null;
                this._radio_starting = false;
            }
        }
    }

    // Why Start and Switch wait while a radio change carries a network over.
    _carryingRefusal() {
        const name = this._Carrying.network ?? this._Carrying.network_id;
        return `This server's border router is putting ${name} onto its new radio. Wait for it to finish.`;
    }

    /**
     * Our own border router's credentials, for "Copy credentials" — another
     * server pastes them to join this network. Holds the network key.
     *
     * @returns {Promise<string>} hex
     */
    async getNetworkCredentials() {
        const hex = await this._BorderRouter.readActiveDataset();
        if (!hex) throw new Error('This server\'s border router is not running a Thread network');
        return hex;
    }

    /**
     * Make a network this server's: the one new devices are paired onto, and the
     * one a device is moved to. `own` takes our border router's own credentials;
     * else `credentials` is another network's, pasted. Only records the choice.
     *
     * @returns {Promise<{network_id: string, network: string|null}>}
     */
    async chooseNetwork({ credentials = null, own = false } = {}) {
        const Own = own ? await this._ownBorderRouter() : null;
        const hex = own ? Own.hex : String(credentials ?? '').replace(/\s+/g, '').toUpperCase();
        const Target = hex ? ThreadBorderRouter.summarizeDataset(hex) : null;
        if (!Target) {
            throw new Error(own
                ? 'This server\'s border router is not running a Thread network'
                : 'Those are not Thread network credentials — copy them again from the app that runs that border router');
        }
        await this._selectNetwork(hex, Target);
        return { network_id: Target.network_id, network: Target.network };
    }

    /**
     * Put our own border router onto the chosen network: the last step, once the
     * devices have been moved.
     *
     * ★★ IT GOES ALONE, AND ONLY WHEN NOTHING OF OURS NEEDS IT. It stops, takes the
     * new dataset and starts, so no other device is asked to follow. A device left
     * behind with no border router could not be reached to move it, so this refuses
     * while any of ours is on its network, unless another border router for that
     * network is heard. A walk that fails refuses too.
     *
     * ★ ONE RUNNING NO NETWORK IS NEEDED BY NOTHING, so it takes the chosen
     * network at once: how a new radio is put back on the network when no radio
     * change could carry it over (a restart in between, one switched off
     * before). Start is the other way out of that state.
     *
     * @returns {Promise<{network_id: string, network: string|null}>}
     */
    async switchBorderRouter() {
        const hex    = this._Settings.thread_dataset;
        const Target = hex ? ThreadBorderRouter.summarizeDataset(hex) : null;
        if (!Target) throw new Error('Choose a Thread network for this server first');
        if (this._Carrying) throw new Error(this._carryingRefusal());

        const Own = await this._ownBorderRouter();
        if (Own.error) throw new Error(Own.error);

        if (!Own.Network) {
            await this._BorderRouter.switchTo(hex);
            log(this.app, 'INFO', 'Matter', `Border router, running no network, put onto ${Target.network ?? Target.network_id}`);
        } else if (Own.Network.network_id !== Target.network_id) {
            const Busy = await this._borderRouterStillNeeded(Own);
            if (Busy?.reason === 'still_needed') {
                throw new Error(`${Busy.needed.length} of this server's devices still need this border router. Move them to ${Target.network ?? Target.network_id} first.`);
            }
            if (Busy) throw new Error(Busy.detail);

            await this._BorderRouter.switchTo(hex);
            log(this.app, 'INFO', 'Matter', `Border router switched from ${Own.Network.network ?? Own.Network.network_id} to ${Target.network ?? Target.network_id}`);
        }
        return { network_id: Target.network_id, network: Target.network };
    }

    /**
     * Start a network of our own border router's, when it runs none: what a
     * radio set up by setup-otbr.sh is waiting for. Refused on a border router
     * already on a network (ThreadBorderRouter.startNetwork says why). It does
     * not choose the new network: that is "Join this network", one tap later.
     *
     * @param {string|null} name
     * @returns {Promise<{network_id: string, network: string|null}>}
     */
    async startNetwork(name = null) {
        if (this._Carrying) throw new Error(this._carryingRefusal());
        const Started = await this._BorderRouter.startNetwork(name);
        log(this.app, 'INFO', 'Matter', `Border router started a new Thread network: ${Started.network ?? Started.network_id} (channel ${Started.channel ?? 'unknown'})`);
        return { network_id: Started.network_id, network: Started.network };
    }

    /**
     * Whether our border router may leave its network now — switched to
     * another (switchBorderRouter) or switched off (setRadio, none): null when
     * it may, else { reason, detail, needed }. The ONE check before either.
     * ★ Asked of a fresh walk of the mesh, not the last one; a walk that fails
     * refuses, and so does a device in the middle of a Move.
     *
     * @param {object} Own - _ownBorderRouter(), running a network
     */
    async _borderRouterStillNeeded(Own) {
        if (this._MOVING.size > 0) {
            return { reason: 'moving', detail: 'A device is moving: wait for it to finish', needed: [] };
        }
        let Mesh;
        try {
            Mesh = await this.app.DeviceService.walkMesh(this.protocol);
        } catch (err) {
            return { reason: 'mesh_unknown', detail: `Could not tell which devices need this border router: ${err.message}`, needed: [] };
        }
        const here_id = Mesh.devices.find(D => D.role === 'border_router')?.id ?? null;
        const needed  = this._needingBorderRouter(Own, Mesh.border_routers ?? [], here_id);
        return needed.length === 0 ? null
            : { reason: 'still_needed', detail: `${needed.length} of this server's devices still need this border router`, needed };
    }

    // Our devices that could not be reached if our border router left its network:
    // those on that network, unless another border router for it is heard. The one
    // rule for greying the button and for refusing the switch. Not knowing which
    // border router is ours counts as no other one heard.
    _needingBorderRouter(Own, Heard_, here_id) {
        if (!Own.Network) return [];
        const another = here_id != null && Heard_.some(BR =>
            BR.network_id === Own.Network.network_id && BR.id !== here_id);
        if (another) return [];
        return Object.values(this.app.DeviceService.getAllNodes() ?? {})
            .filter(Node => Node.protocol === this.protocol
                && this.networkOf(Node.node_id)?.network_id === Own.Network.network_id)
            .map(Node => Node.node_cid);
    }

    /**
     * Move one device onto the chosen network without a factory reset — the
     * Matter way to change a device's network, as an administrator over its
     * existing session:
     *
     *   ArmFailSafe → RemoveNetwork(old) → AddOrUpdateThreadNetwork(ours) →
     *   ConnectNetwork(ours) → find it again → CommissioningComplete
     *
     * ★ THE FAIL-SAFE IS THE SAFETY NET. Until CommissioningComplete lands, the
     * device restores its old network itself when the fail-safe runs out, so
     * a move that fails anywhere leaves it where it was. The old network is
     * removed first because a device may hold only one (MaxNetworks), and a
     * removal under the fail-safe is undone the same way.
     *
     * ⚠ ConnectNetwork's reply is EXPECTED TO BE LOST: the device leaves the
     * path it would answer on. Only a reply that arrives AND refuses is a
     * failure; silence means carry on and look for it on the new network.
     *
     * ★ Refused when nothing is known to run the target network, since the device
     * would have nothing to join. A lost mDNS reply can refuse wrongly, which costs
     * a retry, where going ahead could only fail after 5 minutes.
     *
     * @param {string|number} node_id
     * @returns {Promise<{network_id: string, network: string|null}>}
     */
    async moveNodeNetwork(node_id) {
        const id = Number(node_id);
        if (this._MOVING.has(id)) throw new Error('This device is already being moved');

        const hex    = this._Settings.thread_dataset;
        const Target = hex ? ThreadBorderRouter.summarizeDataset(hex) : null;
        if (!Target) throw new Error('Choose a Thread network for this server first');

        const Own = await this._ownBorderRouter();
        if (Own.Network?.network_id !== Target.network_id) {
            const Heard_ = await this._BorderRouter.browseBorderRouters();
            if (!Heard_.some(BR => BR.network_id === Target.network_id)) {
                log(this.app, 'WARN', 'Matter', `Not moving node ${id}: no border router heard for ${Target.network ?? Target.network_id}; ` +
                    `heard [${Heard_.map(BR => BR.network ?? BR.network_id).join(', ')}]`);
                throw new Error(`No border router for ${Target.network ?? Target.network_id} could be heard just now, so the device would have nothing to join. Nothing was changed. Try again in a moment.`);
            }
        }

        this._MOVING.add(id);
        try {
            return await this._moveNode(id, hex, Target, Own.Network?.network_id === Target.network_id);
        } catch (err) {
            this._walkAfterReturn(id);
            throw err;
        } finally {
            this._MOVING.delete(id);
            this._MOVE_HEARD.delete(id);
        }
    }

    // After a failed move the device goes back to its old network by itself
    // when the fail-safe runs out (at once, if the move ended it). A mesh walk
    // then places it where it is, rather than at the next routine walk up to 15
    // minutes later. Nothing to do if the move never armed a fail-safe.
    _walkAfterReturn(id) {
        const returns_at = this._MOVE_RETURNS_AT.get(id);
        if (!returns_at) return;
        const wait_ms = Math.max(0, returns_at - Date.now()) + MatterAdapter.NETWORK_RETURN_WALK_MS;
        setTimeout(() => {
            this.app.DeviceService.walkMesh(this.protocol).catch(err =>
                log(this.app, 'WARN', 'Matter', `Mesh walk after node ${id}'s failed move failed: ${err.message}`));
        }, wait_ms).unref?.();
    }

    async _moveNode(id, target_hex, Target, own_runs_target) {
        const label = `node ${id}`;
        const read = (cluster_id, attribute_id) => this._readLive(id, 0, cluster_id, attribute_id, MatterAdapter.NETWORK_READ_MS);
        const invoke = (cluster_id, command_name, payload, timeout_ms = MatterAdapter.TIMEOUT_MS) =>
            this._deviceCommand(id, 0, cluster_id, command_name, payload, timeout_ms);
        const joined = async () => this._joinedNetworkId(await read(MatterAdapter.CLUSTER.NETWORK_COMMISSIONING, MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.NETWORKS));
        const refused = (Reply, what) => {
            const status = Reply?.networkingStatus ?? Reply?.errorCode ?? 0;
            if (status === 0) return;
            const name = (Reply?.networkingStatus != null ? MatterAdapter._NETWORKING_STATUS : MatterAdapter._COMMISSIONING_ERROR)[status] ?? status;
            throw new Error(`The device refused ${what} (${name})`);
        };
        const disarm = () => invoke(MatterAdapter.CLUSTER.GENERAL_COMMISSIONING, 'ArmFailSafe',
            { expiryLengthSeconds: 0, breadcrumb: 0 }).catch(() => {});

        const from = await joined();
        if (!from) throw new Error('The device did not say which Thread network it is on');
        if (from !== Target.network_id) {
            const Info = await read(MatterAdapter.CLUSTER.GENERAL_COMMISSIONING, MatterAdapter.ATTRIBUTE.GENERAL_COMMISSIONING.BASIC_COMMISSIONING_INFO);
            const max_s    = Info?.[1] ?? Info?.maxCumulativeFailsafeSeconds ?? MatterAdapter.NETWORK_MOVE_FAILSAFE_S;
            const expiry_s = Math.min(MatterAdapter.NETWORK_MOVE_FAILSAFE_S, max_s);

            // The device's radio, taken while it can still be asked — what our
            // own border router knows it by, if it joins and cannot be reached.
            const Radio = own_runs_target ? this._threadInterface(this._rawNode(this._requirePeer(id))) : null;

            log(this.app, 'INFO', 'Matter', `Moving ${label} from Thread network ${from} to ${Target.network ?? Target.network_id}`);
            const armed_at = Date.now();
            // Until then the device may still be on the new network even if the
            // move fails — see _networkFound and moveNodeNetwork.
            this._MOVE_RETURNS_AT.set(id, armed_at + expiry_s * 1000);
            refused(await invoke(MatterAdapter.CLUSTER.GENERAL_COMMISSIONING, 'ArmFailSafe',
                { expiryLengthSeconds: expiry_s, breadcrumb: 1 }), 'to start the move');
            try {
                refused(await invoke(MatterAdapter.CLUSTER.NETWORK_COMMISSIONING, 'RemoveNetwork',
                    { networkId: this._hexArgument(from), breadcrumb: 2 }), 'to let go of its old network');
                refused(await invoke(MatterAdapter.CLUSTER.NETWORK_COMMISSIONING, 'AddOrUpdateThreadNetwork',
                    { operationalDataset: this._hexArgument(target_hex), breadcrumb: 3 }), 'the new network');
            } catch (err) {
                await disarm();
                throw err;
            }

            // Heard from here on only: RemoveNetwork already cleared both values,
            // and on the devices measured the connect's own result arrived
            // before its reply.
            this._MOVE_HEARD.set(id, { status: null, id: null });
            let Reply = null;
            try {
                Reply = await invoke(MatterAdapter.CLUSTER.NETWORK_COMMISSIONING, 'ConnectNetwork',
                    { networkId: this._hexArgument(Target.network_id), breadcrumb: 4 }, MatterAdapter.NETWORK_CONNECT_REPLY_MS);
            } catch {
                // Expected — see above.
            }
            if (Reply) {
                try { refused(Reply, 'to join the new network'); }
                catch (err) { await disarm(); throw err; }
            }

            // ★ "NOT YET" IS A REASON TO ASK AGAIN, NOT AN ANSWER. A quick device
            // answers while it is still joining — an empty list, or the new
            // network not yet connected — and stopping at that first answer
            // failed a night light's move in 3.5 seconds (2026-12-10). Asked
            // until it names the new network as connected, or the time is up;
            // `now` keeps the last answer, so a device that was heard on another
            // network still has its fail-safe ended at once below.
            //
            // ★ A DEVICE THAT STAYS WHERE IT WAS IS TOLD AT ONCE. A ThirdReality
            // night light, four times on 2026-12-10, went back to its OLD network
            // within three seconds of being told to connect to the new one, and
            // said so: LastNetworkingStatus Success, LastNetworkID the old network.
            // No wait ends that, so the move stops there and the fail-safe is
            // ended, not run out. Heard in a report, or in two reads running —
            // one read could catch a device that has not cleared the values from
            // before and has not started switching yet.
            //
            // ★ A DEVICE CAN JOIN AND STILL NOT BE FOUND. This server finds a
            // device by the name it registers with a border router and that
            // border router's announcement on the LAN. An IKEA ALPSTUGA, three
            // times on 2026-12-10, joined Tst within seconds — but it does not
            // withdraw its registration from its OLD network's border router
            // before leaving, that one kept announcing its old address for up to
            // two hours, and Tst's border router refused the same name. So
            // matter.js dialled the old address until the fail-safe took the
            // device back. Handing matter.js the new address does not help: it
            // uses an address of ours only while nothing is announced. Where our
            // own border router runs the new network it is asked, once a minute,
            // whether the device is there, so the failure can say what happened.
            const stayedOn = (status, network_id) => status === MatterAdapter.NETWORKING_SUCCESS && network_id === from;
            const deadline = armed_at + expiry_s * 1000 - MatterAdapter.NETWORK_MOVE_MARGIN_MS;
            let now = null;
            let stayed = false;
            let stayed_reads = 0;
            let heard_here = false;
            let heard_checked_at = armed_at;
            while (Date.now() < deadline) {
                let answered = false;
                try {
                    now = await joined();
                    answered = true;
                    if (now === Target.network_id) break;
                } catch { /* not reachable yet */ }

                if (!answered && Radio && !heard_here
                        && Date.now() - heard_checked_at >= MatterAdapter.NETWORK_HEARD_CHECK_MS) {
                    heard_checked_at = Date.now();
                    heard_here = await this._BorderRouter.hasHeard(Radio, armed_at);
                }

                const Heard = this._MOVE_HEARD.get(id);
                if (stayedOn(Heard?.status, Heard?.id)) { stayed = true; break; }
                if (answered) {
                    try {
                        const status = await read(MatterAdapter.CLUSTER.NETWORK_COMMISSIONING, MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.LAST_NETWORKING_STATUS);
                        const last   = this._hexOf(await read(MatterAdapter.CLUSTER.NETWORK_COMMISSIONING, MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.LAST_NETWORK_ID));
                        stayed_reads = stayedOn(status, last) ? stayed_reads + 1 : 0;
                    } catch {
                        stayed_reads = 0;
                    }
                    if (stayed_reads >= 2) { stayed = true; break; }
                } else {
                    stayed_reads = 0;
                }
                await new Promise(resolve => setTimeout(resolve, MatterAdapter.NETWORK_RETRY_MS));
            }
            if (stayed) {
                await disarm();
                log(this.app, 'WARN', 'Matter', `Not moved: ${label} stayed on Thread network ${from} when told to join ${Target.network ?? Target.network_id}`);
                throw new Error(`The device stayed on its old network instead of joining ${Target.network ?? 'the new one'}: it does not seem to change networks when asked. It keeps working where it is. To move it, reset it and pair it again on this server.`);
            }
            const back_in = Math.max(0, Math.ceil((armed_at + expiry_s * 1000 - Date.now()) / 60_000));
            const minutes = `${back_in} minute${back_in === 1 ? '' : 's'}`;
            if (now !== Target.network_id && heard_here) {
                log(this.app, 'WARN', 'Matter', `Not moved: ${label} joined Thread network ${Target.network ?? Target.network_id} but could not be reached there`);
                throw new Error(`The device joined ${Target.network ?? 'the new network'}, but this server could not reach it there: its old network still announces it at its old address. It returns to its old network by itself within ${minutes}, and keeps working there.`);
            }
            if (now !== Target.network_id) {
                if (now) await disarm();
                throw new Error(`The device did not come back on the new network. It returns to its old one by itself within ${minutes}.`);
            }

            refused(await invoke(MatterAdapter.CLUSTER.GENERAL_COMMISSIONING, 'CommissioningComplete', {}), 'to finish the move');
            if (await joined() !== Target.network_id) {
                throw new Error('The device did not stay on the new network');
            }
            log(this.app, 'INFO', 'Matter', `Moved ${label} to Thread network ${Target.network ?? Target.network_id}`);

            // ★★ REPORTS DO NOT SURVIVE A MOVE. Commands work at once, but on
            // 2026-11-04 nothing was reported for 9 and 15 minutes, until the
            // library gave up on the old subscription. So replace it now.
            this._Link.renewSubscription(this._requirePeer(id)).catch(err =>
                log(this.app, 'WARN', 'Matter', `Could not renew reports from ${label} after its move: ${err.message}`));
        }
        this._MOVED_TO.set(id, { network_id: Target.network_id, network: Target.network });
        this._MOVE_RETURNS_AT.delete(id);

        // Refresh the rest of what the device page shows now rather than at the
        // next sync.
        this.app.SyncService.syncNodeById(this, id).catch(err =>
            log(this.app, 'WARN', 'Matter', `Resync after moving ${label} failed: ${err.message}`));
        return { network_id: Target.network_id, network: Target.network };
    }

    // ========================================================================
    // VALUE CONVERSION (protocol-specific numeric encodings)
    // ========================================================================
    // These conversions encode Matter wire-format specifics that have no place
    // in the protocol-agnostic ValueResolver. ValueResolver.resolveNumeric()
    // delegates here for any conversion_type that is Matter-specific.
    //
    // Called by ValueResolver via the ProtocolAdapter interface; never called
    // directly from protocol-agnostic code.

    /**
     * Every cluster carries an AttributeList — the ids of the attributes the
     * Properties page is already listing, one by one. Printed beside them it
     * is a column of numbers that says nothing the page does not.
     */
    listsProperty(cluster_id, attribute_id) {
        return attribute_id !== GLOBAL_ATTRIBUTE.ATTRIBUTE_LIST;
    }

    /**
     * The unit a concentration reading is in, as this device reports it.
     *
     * Which clusters carry one is the catalog's to say, not a list here: a
     * cluster whose attribute 8 is a MeasurementUnitEnum is a Concentration
     * Measurement cluster, and its quantities (measured, min/max, peak, average,
     * uncertainty) are the `single`-typed attributes beside it. The unit is read
     * from the raw node the last sync cached rather than the live index, because
     * a sync resolves MeasuredValue (0) before MeasurementUnit (8) — the index
     * would not have the unit yet for the very first reading. It is fixed for the
     * life of the pairing, so the cache never holds a stale one.
     *
     * @param {string} cluster_cid
     * @param {number} attribute_id
     * @returns {string|null}
     */
    reportedUnit(cluster_cid, attribute_id) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);
        const Attrs_ = this.app.Dictionaries?.ATTRIBUTE_DICT?.[this.protocol]?.[cluster_id];
        if (Attrs_?.[MatterAdapter.MEASUREMENT_UNIT_ATTR]?.type !== 'MeasurementUnitEnum') return null;
        if (Attrs_[attribute_id]?.type !== 'single') return null;

        const raw = this._getRawAttr(this._SYNC_CACHE.get(Number(node_id)),
            endpoint_id, cluster_id, MatterAdapter.MEASUREMENT_UNIT_ATTR);
        return MatterAdapter.MEASUREMENT_UNITS[raw] ?? null;
    }

    /**
     * A concentration's LevelValue is rated from its MeasuredValue, so the
     * reading behind a level is that measured value. Concentration clusters are
     * recognised the way reportedUnit recognises them — by the catalog's
     * MeasurementUnitEnum at attribute 8 — not by a list of cluster ids.
     *
     * @param {number} cluster_id
     * @param {number} attribute_id
     * @returns {number|null}
     */
    readingBehind(cluster_id, attribute_id) {
        if (Number(attribute_id) !== MatterAdapter.LEVEL_VALUE_ATTR) return null;
        const Attrs_ = this.app.Dictionaries?.ATTRIBUTE_DICT?.[this.protocol]?.[cluster_id];
        if (Attrs_?.[MatterAdapter.MEASUREMENT_UNIT_ATTR]?.type !== 'MeasurementUnitEnum') return null;
        return Attrs_[MatterAdapter.MEASURED_VALUE_ATTR] ? MatterAdapter.MEASURED_VALUE_ATTR : null;
    }

    /**
     * Resolve a protocol-specific numeric conversion.
     * Dispatches on Attr_Def.conversion_type.
     *
     * @param {object} Attr_Def  - Row from attribute_dict
     * @param {*}      raw_value - Raw value from the Matter wire
     * @returns {{ new_value: *, display_name: string }}
     */
    resolveConversion(Attr_Def, raw_value) {
        switch (Attr_Def.conversion_type) {
            case 'illuminance': {
                // Matter illuminance: lux = 10^((raw - 1) / 10000)
                const precision = Attr_Def.precision ?? 1;
                const new_value = raw_value === 0
                    ? 0
                    : parseFloat(Math.pow(10, (raw_value - 1) / 10000).toFixed(precision));
                return { new_value, display_name: `${new_value} lux` };
            }

            case 'color_temp': {
                // Matter color temp in mireds → Kelvin: K = 1,000,000 / mireds
                const precision = Attr_Def.precision ?? 0;
                const new_value = raw_value === 0
                    ? 0
                    : parseFloat((MatterCommands.MIRED_SCALE / raw_value).toFixed(precision));
                return { new_value, display_name: `${new_value}K` };
            }

            case 'epoch': {
                // Matter counts from 2000-01-01, not 1970-01-01: 946684800 seconds on.
                // ★ The catalog's type says the unit, and epoch_us (UTCTime, LocalTime,
                // StartTime, AutoCloseTime) is MICROSECONDS. Read as seconds it ran far
                // past what a Date can hold, toISOString threw, and one attribute
                // failed a whole node's sync: prd's Eve Energy once its clock was set.
                // A value that is still not a time is reported, never thrown.
                const MATTER_EPOCH_OFFSET_S = 946684800;
                const per_second = Attr_Def.type === 'epoch_us' ? 1e6 : 1;
                // Number(): a big value arrives as exact decimal text.
                const When = new Date((Number(raw_value) / per_second + MATTER_EPOCH_OFFSET_S) * 1000);
                if (Number.isNaN(When.getTime())) {
                    log(this.app, 'WARN', 'MatterAdapter.resolveConversion',
                        `${Attr_Def.name} = ${raw_value} is not a time it can show (${Attr_Def.type})`);
                    return { new_value: null, display_name: 'Unknown' };
                }
                const new_value = When.toISOString();
                return { new_value, display_name: new_value };
            }

            case 'level': {
                // Level Control — CurrentLevel wire range is 0–254.
                // 255 (0xFF) is the Matter null sentinel — value is unknown.
                const raw = parseInt(raw_value, 10);
                if (isNaN(raw) || raw === 255) return { new_value: null, display_name: 'Unknown' };
                const pct = Math.round((Math.max(0, Math.min(254, raw)) / 254) * 100);
                return { new_value: pct, display_name: `${pct}%` };
            }

            default:
                log(this.app, 'WARN', 'MatterAdapter.resolveConversion',
                    `No conversion for conversion_type="${Attr_Def.conversion_type}" — passing raw`);
                return { new_value: raw_value, display_name: String(raw_value) };
        }
    }

    // ========================================================================
    // PRIVATE HELPERS
    // ========================================================================

    /**
     * Read an attribute from the Basic Information cluster (cluster 40) on
     * endpoint 0, using a numeric attribute ID. Shorthand for device identity.
     */
    _getAttr(Raw_Node, attribute_id) {
        return this._getRawAttr(Raw_Node, 0, MatterAdapter.CLUSTER.BASIC_INFO, attribute_id);
    }

    /**
     * The hardware address of this node's radio, as canonical lower-case hex
     * (`aa:bb:cc:dd:ee:01` for a 6-byte MAC, 8 bytes for a Thread EUI64).
     *
     * Read from GeneralDiagnostics (cluster 51) NetworkInterfaces (attribute 0)
     * on endpoint 0. It is already in the subscription cache every sync walks,
     * so this costs no round-trip.
     *
     * ★ WHY THIS AND NOT THE DISCOVERY LAYER. A node's link-local IPv6 usually
     * embeds the address as a modified EUI-64, and reversing it looks like a
     * free way to get the same answer without reading an attribute. It is not:
     * measured across this server it worked on 10 of 11 nodes and failed on the
     * 11th, a Thread node using an RFC 7217 stable-privacy IID. The failure is
     * the bad kind — it yields a wrong-but-plausible address rather than
     * nothing. The attribute is the only route that cannot quietly lie.
     *
     * ★ WHY NOT THE DAC. The attestation certificate is genuinely per-unit, but
     * its subject carries only VendorID and ProductID.
     *
     * Struct fields are the spec's numeric keys, with named keys accepted too
     * for the same reason _parseEndpointType accepts them: implementations
     * differ and both spellings are cheap to read.
     *
     * @param {object} Raw_Node
     * @returns {string|null} colon-separated lower-case hex, or null
     */
    _getHardwareId(Raw_Node) {
        const Interfaces = this._getRawAttr(Raw_Node, 0,
            MatterAdapter.CLUSTER.GENERAL_DIAGNOSTICS,
            MatterAdapter.ATTRIBUTE.GENERAL_DIAGNOSTICS.NETWORK_INTERFACES
        );
        if (!Array.isArray(Interfaces)) return null;

        const addresses = [];

        for (const Interface of Interfaces) {
            if (!Interface) continue;

            const is_operational = Interface[1] ?? Interface.isOperational;
            if (is_operational === false) continue;

            const raw = Interface[4] ?? Interface.hardwareAddress;
            if (typeof raw !== 'string' || raw === '') continue;

            const bytes = this._bytesOf(raw);
            if (bytes.length !== 6 && bytes.length !== 8) continue;   // not a MAC or an EUI64
            if (bytes.every(b => b === 0)) continue;                  // all-zero is "no address"

            addresses.push([...bytes].map(b => b.toString(16).padStart(2, '0')).join(':'));
        }

        if (addresses.length === 0) return null;

        // A node with two operational radios (Wi-Fi + Ethernet) offers two true
        // answers, and which one is listed first is not guaranteed to be stable
        // across reboots. Sorting picks the same one every time — being STABLE
        // matters here, being the "right" radio does not, because this value is
        // only ever compared against an earlier reading of itself.
        addresses.sort();
        return addresses[0];
    }

    /**
     * Parse the endpoint type (id + revision) from the Descriptor cluster's
     * EndpointTypeList attribute on a given endpoint.
     *
     * Matter's EndpointTypeList is an array of objects. The spec uses numeric
     * keys ('0', '1') but some implementations use named keys. Both are handled.
     *
     * An endpoint may conform to SEVERAL device types, so every entry is parsed
     * and the representative one chosen by class (Dictionaries.pickEndpointType)
     * rather than by position. This used to take type_list[0], which is a coin
     * toss between an endpoint's application type and the utility types riding
     * along with it — and on a root endpoint listing OTARequestor before
     * RootNode it came up utility, turning administrative plumbing into a
     * service beside the real one.
     */
    _parseEndpointType(Raw_Node, endpoint_id) {
        const type_list = this._getRawAttr(
            Raw_Node, endpoint_id,
            MatterAdapter.CLUSTER.DESCRIPTOR,
            MatterAdapter.ATTRIBUTE.DESCRIPTOR.ENDPOINT_TYPE_LIST
        );

        if (!Array.isArray(type_list) || type_list.length === 0) {
            return null;
        }

        // A malformed entry is skipped, not fatal: one unreadable type must not
        // cost the endpoint the types alongside it that parsed cleanly.
        const candidates = [];
        for (const entry of type_list) {
            if (typeof entry !== 'object' || entry === null) {
                log(this.app, 'WARN', 'MatterAdapter._parseEndpointType', `Unexpected EndpointTypeList entry: ${JSON.stringify(entry)}`);
                continue;
            }
            const endpoint_type_id = entry['0'] ?? entry.endpoint_type_id ?? entry.deviceType ?? null;
            const revision         = entry['1'] ?? entry.revision         ?? 1;
            if (endpoint_type_id !== null) candidates.push({ endpoint_type_id, revision });
        }

        if (candidates.length === 0) return null;

        const picked = this.app.Dictionaries?.pickEndpointType(this.protocol, candidates) ?? candidates[0];

        // Multi-type endpoints are where this decision is made, and the whole
        // list is what makes a wrong pick readable after the fact.
        if (candidates.length > 1) {
            log(this.app, 'DEBUG', 'MatterAdapter._parseEndpointType',
                `endpoint=${endpoint_id} declared [${candidates.map(c => c.endpoint_type_id).join(', ')}] ` +
                `→ picked ${picked.endpoint_type_id}`);
        }

        return picked;
    }

    /**
     * Prime the sync cache for a raw node and return a clean node info object.
     * Shared by getNodeList() and getNodeInfo() to eliminate duplicate logic.
     *
     * @param {object} Raw_Node - { node_id, Peer, ... }
     * @returns {object} Clean node info object
     */
    _cacheAndBuildNodeInfo(Raw_Node) {
        this._SYNC_CACHE.set(Raw_Node.node_id, Raw_Node);

        return this.nodeInfo({
            node_id:           Raw_Node.node_id,
            vendor_name:       this._getAttr(Raw_Node, MatterAdapter.ATTRIBUTE.BASIC_INFO.VENDOR_NAME),
            vendor_id:         this._getAttr(Raw_Node, MatterAdapter.ATTRIBUTE.BASIC_INFO.VENDOR_ID),
            product_name:      this._getAttr(Raw_Node, MatterAdapter.ATTRIBUTE.BASIC_INFO.PRODUCT_NAME),
            product_id:        this._getAttr(Raw_Node, MatterAdapter.ATTRIBUTE.BASIC_INFO.PRODUCT_ID),
            part_number:       this._getAttr(Raw_Node, MatterAdapter.ATTRIBUTE.BASIC_INFO.PART_NUMBER),
            serial_number:     this._getAttr(Raw_Node, MatterAdapter.ATTRIBUTE.BASIC_INFO.SERIAL_NUMBER),
            unique_id:         this._getAttr(Raw_Node, MatterAdapter.ATTRIBUTE.BASIC_INFO.UNIQUE_ID),
            hardware_id:       this._getHardwareId(Raw_Node),
            is_bridge:         Raw_Node.is_bridge ? 1 : 0,
            date_commissioned: Raw_Node.date_commissioned || null,
            available:         Raw_Node.available ? 1 : 0,
        });
    }

    /**
     * A bridged child answers from BridgedDeviceBasicInformation on its OWN
     * endpoint — the node's root BasicInformation is the bridge's, so reading it
     * named every sensor behind a Tapo hub "Tapo Smart IoT HUB". Anything else
     * answers from the root. NodeLabel is the reported name in both places; a
     * bridge typically fills it with the name its own app shows for that child.
     *
     * Read from the sync cache, which holds every attribute raw — the cluster
     * index holds only the catalogued ones. No cached node is the transient
     * null the contract asks for (the cache is rebuilt by every full sync).
     */
    hardwareIdentity(cid) {
        const { node_id, endpoint_id } = parseId(cid);
        const Raw_Node = this._SYNC_CACHE.get(Number(node_id));
        if (!Raw_Node) return null;

        const servers = endpoint_id != null
            ? this._getRawAttr(Raw_Node, endpoint_id, MatterAdapter.CLUSTER.DESCRIPTOR, MatterAdapter.ATTRIBUTE.DESCRIPTOR.SERVER_LIST)
            : null;
        const is_bridged = Array.isArray(servers) && servers.includes(MatterAdapter.CLUSTER.BRIDGED_BASIC_INFO);
        const read = is_bridged
            ? (attribute_id) => this._getRawAttr(Raw_Node, endpoint_id, MatterAdapter.CLUSTER.BRIDGED_BASIC_INFO, attribute_id)
            : (attribute_id) => this._getAttr(Raw_Node, attribute_id);

        return {
            reported_name: read(MatterAdapter.ATTRIBUTE.BASIC_INFO.NODE_LABEL)    || null,
            vendor_name:   read(MatterAdapter.ATTRIBUTE.BASIC_INFO.VENDOR_NAME)   || null,
            product_name:  read(MatterAdapter.ATTRIBUTE.BASIC_INFO.PRODUCT_NAME)  || null,
            serial_number: read(MatterAdapter.ATTRIBUTE.BASIC_INFO.SERIAL_NUMBER) || null,
        };
    }

    // ========================================================================
    // CONVENIENCE / STATE
    // ========================================================================

    /**
     * Run one commission per device, however many times it is asked for.
     *
     * ★ A NEWER REQUEST FOR THE SAME DEVICE TAKES OVER. It stops the older
     * attempt's search and runs instead, so a retry — by the same route or
     * another: the device's card, its QR code, a typed code — is never left
     * waiting on an attempt that was stuck (2026-11-26: a Bluetooth pairing at
     * the edge of range ran its full 15 minutes beside a retry by code). The
     * device is recognised by pairingKey, which every route produces alike.
     *
     * ★ ONLY ONE ATTEMPT EVER TALKS TO THE DEVICE. An older attempt that is
     * nearly done cannot be stopped — the library ignores a cancel once the
     * device has completed — so its pairing is the answer and nothing new starts.
     * Overlapping attempts each pairing the device is what this exists to
     * prevent (2026-09-27: four for one lock).
     *
     * ★ Every caller, old and new, gets the answer of the request that ran last.
     *
     * ★ THE LIBRARY'S ANSWER IS THE ANSWER, and it is waited for. The only
     * limit is COMMISSION_TIMEOUT_MS, a safety cap for the one way it can fail to
     * reply at all (see there); reaching it is COMMISSION_UNFINISHED, not a
     * pairing that was refused.
     *
     * @param {object}   Find_  what finds the device (decodeSetupCode's shape)
     * @param {string}   where  log function name
     * @param {string}   what   log message for a new attempt
     * @param {Function} run    (AbortSignal) => Promise — the pairing itself
     * @param {object}   [Hooks_] from App.Pairing: { signal, onSuperseded }
     * @returns {Promise<object>} its result
     */
    _commissionOnce(Find_, where, what, run, Hooks_ = {}) {
        const key = pairingKey(Find_);
        const Earlier = this._COMMISSIONS.get(key);
        const Slot = { Abort: new AbortController(), Next: null, Hooks_ };
        const signal = Hooks_.signal;
        if (signal) {
            if (signal.aborted) Slot.Abort.abort(signal.reason);
            else signal.addEventListener('abort', () => Slot.Abort.abort(signal.reason), { once: true });
        }

        Slot.run = (async () => {
            if (Earlier) {
                Earlier.Next = Slot;
                Earlier.Hooks_.onSuperseded?.();
                log(this.app, 'INFO', where, 'Already pairing this device — stopping that search so this request runs instead');
                const superseded = new Error('A newer request for this device took over');
                superseded.code = _SUPERSEDED;
                Earlier.Abort.abort(superseded);
                // Waited on as the raw pairing, never Earlier.attempt: that is
                // now forwarded to this one, and waiting on it would deadlock.
                const Done = await Earlier.run.then(Result => ({ Result }), () => null);
                if (Done) return Done.Result;
            }
            if (Slot.Abort.signal.aborted) throw Slot.Abort.signal.reason;
            log(this.app, 'INFO', where, what);
            return run(Slot.Abort.signal).catch((error) => {
                if (error?.code !== 'REQUEST_TIMEOUT') throw error;
                const unfinished = new Error(
                    `Pairing did not finish within ${COMMISSION_TIMEOUT_MS / 60000} minutes`);
                unfinished.code = ERRORS.COMMISSION_UNFINISHED;
                throw unfinished;
            });
        })();

        Slot.attempt = Slot.run
            .catch((error) => {
                if (Slot.Next) return Slot.Next.attempt;
                throw error;
            })
            .finally(() => {
                if (this._COMMISSIONS.get(key) === Slot) this._COMMISSIONS.delete(key);
            });
        this._COMMISSIONS.set(key, Slot);
        return Slot.attempt;
    }

    // ========================================================================
    // COMMISSIONABLE DISCOVERY (mDNS browse — Phase 1)
    // ========================================================================

    /**
     * Scan for Matter devices advertising themselves as commissionable and map
     * them to the protocol-agnostic Discovered_Device shape App.Discovery
     * consumes. Raw wire objects never leave this method.
     *
     * Guards return [] (never throw — see ProtocolAdapter.discoverCommissionable):
     *   - not connected: a scan would just block on the command timeout;
     *   - mid-commission: never browse across an active PASE.
     *
     * App.Discovery accumulates across scans to surface multiple waiting
     * devices — this method just reports whatever this scan saw.
     *
     * @returns {Promise<object[]>}
     */
    async discoverCommissionable() {
        if (!this.isConnected() || this._COMMISSIONS.size > 0) return [];

        let Raw_List;
        try {
            Raw_List = await this._scanCommissionable();
        } catch (err) {
            log(this.app, 'DEBUG', 'MatterAdapter.discoverCommissionable', `Scan failed: ${err?.message ?? err}`);
            return [];
        }
        if (!Array.isArray(Raw_List) || Raw_List.length === 0) return [];

        // Suppress stale adverts of devices ALREADY in our fabric. A device we just
        // paired can keep reading as commissionable, so filter any advert whose IP matches a fabric node's IP —
        // it is not "waiting to be added". Sticky dismiss is the backstop for the rare
        // case where the device's IP changed (DHCP) after commissioning. This is
        // Matter-specific (get_node_ip_addresses), so it lives here, not in the
        // protocol-agnostic Discovery manager. Zone suffixes (%wlan0) are stripped so
        // link-local addresses compare too.
        const Fabric_Ips = await this._getFabricNodeIps();
        const Fresh = Raw_List.filter((Raw) => {
            const addrs = Array.isArray(Raw.addresses) ? Raw.addresses : [];
            const known = addrs.some(a => Fabric_Ips.has(String(a).split('%')[0]));
            if (known) log(this.app, 'DEBUG', 'MatterAdapter.discoverCommissionable',
                `Suppressed already-in-fabric device ${Raw.instance_name} (${addrs.join(', ')})`);
            return !known;
        });
        return this._discoveredDevices(Fresh);
    }

    phoneAdvertServices() {
        return this.isConnected() ? [advertService(this._Link.library)] : [];
    }

    async readPhoneAdvert(Advert_) {
        if (!this.isConnected()) return null;
        const Descriptor_ = readPhoneAdvert(this._Link.library, Advert_);
        if (!Descriptor_) return null;
        const Fields_ = advertFields({ ...Descriptor_, DN: productName(Descriptor_.DN) }, this._Link.library);
        const [Device_] = await this._discoveredDevices([Fields_]);
        return { ...Device_, is_named: Fields_.device_name !== '', label_tail: discriminatorLabel(Fields_.long_discriminator) };
    }

    readDeviceCode(protocol_ref, text) {
        return readTypedCode(this._Link.library, text, protocol_ref?.long_discriminator);
    }

    isCodeForDiscovered(protocol_ref, setup_code) {
        if (!Number.isInteger(protocol_ref?.long_discriminator)) return false;
        return isWantedDevice(decodeSetupCode(this._Link.library, setup_code), protocol_ref.long_discriminator);
    }

    typedCodeOf(setup_code) {
        return typedCode(this._Link.library, setup_code);
    }

    /** Advertisements, as the Discovered_Devices App.Discovery holds. */
    async _discoveredDevices(Raw_List) {
        if (Raw_List.length === 0) return [];
        const Vendor_Names = await this._getVendorNames();

        return Raw_List.map((Raw) => {
            // From MatterCommissioning's advertFields:
            //   instance_name, vendor_id, product_id, commissioning_mode,
            //   device_type, device_name, long_discriminator, pairing_hint,
            //   pairing_instruction, addresses (string[]), port.
            const vendor_id   = Number(Raw.vendor_id);
            const product_id  = Number(Raw.product_id);
            const vendor_name = vendor_id > 0 ? (Vendor_Names[String(vendor_id)] ?? null) : null;
            // device_type 0/absent = no type — don't resolve it to a bogus
            // "Unknown (0x0)"; leave type_name null and let the fallback chain run.
            const type_name   = Raw.device_type ? this.app.Dictionaries.getEndpointTypeName('Matter', Raw.device_type) : null;

            const advertised  = typeof Raw.device_name === 'string' ? Raw.device_name.trim() : '';
            const display_name =
                advertised ||
                (vendor_name && type_name ? `${vendor_name} ${type_name}` : null) ||
                type_name || vendor_name || 'Unknown device';

            return {
                discovery_id:        `Matter:${Raw.instance_name}`,
                protocol:            this.protocol,
                display_name,
                vendor_name,
                product_id:          Number.isFinite(product_id) ? product_id : null,
                type_name,
                is_open_window:      Raw.commissioning_mode === 2,
                over_bluetooth:      !!Raw.over_bluetooth,
                pairing_instruction: Raw.pairing_instruction || null,
                pairing_hint:        Number.isInteger(Raw.pairing_hint) && Raw.pairing_hint >= 0 ? Raw.pairing_hint : null,
                // Opaque — only MatterAdapter.js reads this. Carries what a later
                // commission needs and keeps long_discriminator out of the
                // manager, commands, and client. short_discriminator is the top
                // 4 bits of the 12-bit discriminator (not sent separately).
                protocol_ref: {
                    long_discriminator:  Raw.long_discriminator,
                    short_discriminator: Number.isInteger(Raw.long_discriminator) ? shortDiscriminatorOf(Raw.long_discriminator) : null,
                    vendor_id,
                    product_id,
                    addresses:           Array.isArray(Raw.addresses) ? Raw.addresses : [],
                    port:                Raw.port ?? 0,
                },
            };
        });
    }

    isConnected() {
        return this._connected;
    }

    /** A device moving onto the selected Thread network would be left half-moved by a restart. */
    restartBlockers() {
        return this._MOVING.size > 0 ? ['A device is moving to another Thread network.'] : [];
    }

    /** matter.js keeps its own log level; it follows our debug switch. */
    applyDebug() {
        this._Link.applyLogLevel();
    }

    /**
     * Can this server reach its Thread network? { reachable, gaps } for
     * HealthMonitor: reachable null = not configured, false = down, true = up
     * (degraded when gaps are present); gaps show as monitor.gap_<code>.
     *
     * With our own border router, that is its service. Without one, a server
     * that has chosen a network reaches it through another machine's border
     * router, and depends on two things:
     *
     *   heard   a border router for that network answers on the LAN
     *   route   this host took the route that border router advertises
     *
     * ★ A STORED CREDENTIAL ALONE IS NEVER "UP". It says which network was
     * chosen, and stays true after the only border router has gone.
     *
     * ★ A ROUTE MISSING IS A GAP, NOT AN OUTAGE. It is a setting on this host
     * (deploy/_lib.sh ensure_thread_routes), absent for a few minutes on any new
     * setup until the next advertisement, and devices it cuts off raise their
     * own offline notices. A border router that does not announce its route
     * cannot be tested, so hearing it has to do.
     *
     * ★ RUNNING IS NOT ON A NETWORK. A new radio can bring our border router up
     * running none, and its process alone read as "Border Router Restored"
     * (tst, 2026-12-27). So once a network is selected here, running none is a
     * gap, and no recovery is announced over it. It is not an outage: another
     * border router may be serving the devices.
     *
     * The answer: { reachable, gaps, message?, detail?, hold_recovery? }.
     * `message` is the cause in one sentence, for the "unreachable" notice;
     * `detail` is what the gap's words need ({ radio }); `hold_recovery` says
     * it is up but "restored" would not be true yet.
     */
    async borderRouterHealth() {
        // Half-installed is neither up nor down: OTBR's own setup starts and
        // stops it on the way. Said as what it is, and no notice either way.
        if (this.app.BorderRouterInstall?.running) return { reachable: true, gaps: ['border_router_installing'], hold_recovery: true };
        const Own = await this._otbrService();
        if (Own?.in_use) {
            // ★ ACTIVE IS NOT RUNNING. otbr-agent exits when its radio stops
            // answering, and Restart=always brings it back: a crash loop that
            // reads `active` for ~8 s of every ~11 s cycle. Asked only for
            // ActiveState, the health check caught it up now and then and
            // announced "Border Router Restored" ~6 times an hour for a radio
            // that never came back (pi3, 2026-11-27, 8 h).
            //
            // ★★ SO IT IS JUDGED BY HOW LONG THE CURRENT PROCESS HAS RUN: up
            // once it has lasted BORDER_ROUTER_SETTLE_MS, which a crash loop's
            // never does. The test used to be NRestarts climbing since the last
            // pass, and that read a border router that had ALREADY come back as
            // down: two restarts 4 s apart straddled two passes, and "Border
            // Router Unreachable" went out 24 s after it had recovered (pi3,
            // 2026-12-07, a network radio's dead session). That pair, a stall
            // then one refused reconnect, is the usual shape of a network
            // radio's stall.
            const up = Own.active && Own.running_ms >= MatterAdapter.BORDER_ROUTER_SETTLE_MS;
            if (up) {
                // Read on every pass, so the network it runs is on record
                // before its radio dies (ThreadBorderRouter.lastActiveDataset).
                const Running = await this._ownBorderRouter();
                this._borderRouterStarted(Own.started);
                // One that does not say which network it runs is not accused.
                if (Running.error || Running.Network || !this.selectedNetwork()) return { reachable: true, gaps: [] };
                return { reachable: true, gaps: ['border_router_no_network'], hold_recovery: true };
            }
            // Down: the cause, when its radio can say (spec §6). The verdict
            // above is systemd's whatever the cause says.
            const Trouble = this._BorderRouter.radioTrouble(Own.state);
            if (!Trouble) return { reachable: false, gaps: [] };
            return { reachable: false, gaps: [Trouble.gap], message: Trouble.message,
                     detail: Trouble.radio ? { radio: Trouble.radio } : null };
        }

        const Selected = this.selectedNetwork();
        if (!Selected) return { reachable: null, gaps: [] };

        const Routers_ = await this._heardRouters(Selected.network_id);
        if (Routers_.length === 0) {
            return { reachable: false, gaps: ['no_thread_router'],
                     message: 'No border router for the Thread network in use can be heard.' };
        }

        const Offered_ = Routers_.map(BR => BR.Omr).filter(Boolean);
        if (Offered_.length === 0) return { reachable: true, gaps: [] };

        const Routes_ = await Promise.all(Offered_.map(Omr => hasIpv6Route(Omr.prefix, Omr.length)));
        return { reachable: true, gaps: Routes_.every(has => has === false) ? ['no_thread_route'] : [] };
    }

    /**
     * Our own border router reads up, and `started` is when its process began.
     * A different start from the last one seen up means it went away and came
     * back, by a crash, a radio stall or a person's restart, and every Thread
     * device's reports are renewed.
     *
     * ★★ A SLEEPY DEVICE IS DEAF AFTER AN OUTAGE UNTIL ITS SUBSCRIPTION TIMES
     * OUT. Its reports during the gap went nowhere, so it dropped the
     * subscription; the library cannot know until a report is a whole interval
     * late. On pi3 (2026-12-07) an IKEA occupancy sensor was attached again
     * within two minutes, yet reported nothing for half an hour, with its card
     * online and its state stale: motion turned nothing on. A new subscription
     * starts with every value, so a change missed in the gap is caught too.
     *
     * ★ EVERY RESTART, HOWEVER SHORT: a report lost in a 4-second stall does the
     * same harm as one lost in a long outage. A crash loop renews nothing, since
     * its process never lasts long enough to read up; the pass that reads it up
     * again renews
     * once. The first look after our own start renews nothing, as nothing was
     * subscribed before it.
     */
    _borderRouterStarted(started) {
        const before = this._otbr_started;
        this._otbr_started = started;
        if (!started || started === before || before === null) return;
        this._renewThreadReports().catch(err =>
            log(this.app, 'ERROR', 'MatterAdapter', 'Renewing reports after the border router restarted failed', err));
    }

    // Every Thread device's subscription, one at a time, so a border router
    // that has just come back is not handed them all at once. A restart while
    // this runs makes it go round again once it ends: the devices already done
    // went deaf again.
    async _renewThreadReports() {
        if (this._renewing) { this._renew_again = true; return; }
        this._renewing = true;
        try {
            do {
                this._renew_again = false;
                const Peers_ = this._Link.peers().filter(Peer => this._threadInterface(this._rawNode(Peer)) !== null);
                if (Peers_.length === 0) return;
                log(this.app, 'INFO', 'MatterAdapter', `This server's border router restarted: renewing reports from ` +
                    `${Peers_.length} Thread device${Peers_.length === 1 ? '' : 's'}`);
                for (const Peer of Peers_) {
                    await this._Link.renewSubscription(Peer).catch(err =>
                        log(this.app, 'WARN', 'MatterAdapter', `Could not renew reports from node ${this._Link.nodeIdOf(Peer)} ` +
                            `after the border router restarted: ${err.message}`));
                }
            } while (this._renew_again);
        } finally {
            this._renewing = false;
        }
    }

    // The border routers heard for a network. Hearing one is believed for
    // BORDER_ROUTER_HEARD_MS, since a browse listens for ~2 s and the health
    // check runs far more often than that. Hearing none is never believed: it is
    // asked again on every pass, so one lost reply cannot reach the alert
    // threshold on its own.
    async _heardRouters(network_id) {
        const Heard = this._Heard_Routers;
        if (Heard?.network_id === network_id && Date.now() - Heard.at < MatterAdapter.BORDER_ROUTER_HEARD_MS) {
            return Heard.Routers_;
        }
        const Routers_ = (await this._BorderRouter.browseBorderRouters()).filter(BR => BR.network_id === network_id);
        this._Heard_Routers = Routers_.length > 0 ? { network_id, at: Date.now(), Routers_ } : null;
        return Routers_;
    }

    /**
     * Thread border-router reachability, via the OTBR systemd service state.
     * The server runs unprivileged, so `ot-ctl` isn't available; `systemctl`
     * works without sudo and reflects the failure we care about (radio unplug →
     * otbr-agent can't run).
     *
     * ⚠ ASK LoadState FIRST, NOT `is-active`. A unit that was never installed
     * and a unit that is installed-but-stopped BOTH answer `is-active` with
     * "inactive" — so a fresh install, where OTBR is a documented-manual step,
     * reported the border router DOWN and fired an outage notification for a
     * Thread radio the user had deliberately not set up. Not installed is not a
     * fault; it is the same "does not apply here" every other subsystem uses.
     *
     * LoadState separates them for free, in the same call that reads the state.
     *
     * ★★ OFF IS DISABLED. A border router installed but DISABLED and not
     * running is not in use here: no radio yet, a deliberate "none" (D14, the
     * radio chooser disables it), or a setup that could not reach its radio. It
     * is read the way no border router is, never as down. A stopped one that is
     * still enabled IS down: it starts at the next boot, and something stopped
     * it. Masked, which an older setup-otbr.sh used for the same purpose, still
     * reads as not in use.
     *
     * @returns {Promise<{in_use: false}|{in_use: true, active: boolean, state: string, started: number, running_ms: number}|null>}
     *   null = no border router of our own installed (no systemctl, or OTBR was
     *   never installed). in_use false = installed and off. Otherwise active is
     *   false for inactive | failed | activating, and state is that word;
     *   started is when the running
     *   process began (monotonic µs, 0 when none runs), which changes with
     *   EVERY restart, a person's included (_borderRouterStarted); running_ms
     *   is how long ago that was (0 when none runs).
     */
    async _otbrService() {
        let load, file, active, started;
        try {
            const { stdout } = await execAsync(
                `systemctl show ${MatterAdapter.OTBR_SERVICE} -p LoadState -p UnitFileState -p ActiveState -p ExecMainStartTimestampMonotonic`,
                { timeout: 4000 });
            load    = stdout.match(/^LoadState=(.*)$/m)?.[1].trim();
            file    = stdout.match(/^UnitFileState=(.*)$/m)?.[1].trim();
            active  = stdout.match(/^ActiveState=(.*)$/m)?.[1].trim();
            started = Number(stdout.match(/^ExecMainStartTimestampMonotonic=(\d+)$/m)?.[1] ?? 0);
        } catch {
            return null;   // no systemctl at all — a non-systemd host
        }

        if (!load || load === 'not-found' || !active) return null;
        if (load === 'masked') return { in_use: false };
        if (file === 'disabled' && (active === 'inactive' || active === 'failed')) return { in_use: false };

        // systemd's monotonic clock is CLOCK_MONOTONIC, which hrtime reads too.
        const now_us     = Number(process.hrtime.bigint() / 1000n);
        const running_ms = started > 0 ? Math.max(0, (now_us - started) / 1000) : 0;
        return { in_use: true, active: active === 'active', state: active, started, running_ms };
    }

    // ========================================================================
    // CONNECTION
    // ========================================================================

    async connect() {
        this._disconnecting = 0;
        this._synced = 0;
        this._cancelReconnect();

        const network_interface = await defaultRouteInterface();
        if (!network_interface) {
            log(this.app, 'WARN', 'MatterAdapter.connect', 'No default route, so Matter will use every network interface');
        }

        const Known_Fabrics_ = await this._knownFabricIds();
        await this._Link.open({ network_interface, may_create: Known_Fabrics_.length === 0 });
        const fabric_id = this._Link.compressed_id;
        if (Known_Fabrics_.length > 0 && !Known_Fabrics_.includes(fabric_id)) {
            await this._Link.close();
            throw new Error(`The Matter store holds fabric ${fabric_id}, but this server's devices are on ${Known_Fabrics_.join(', ')}. Matter stays off rather than duplicate them.`);
        }
        await this._Link.peersSettled(_PEER_SETTLE_MS);

        this.Fabric = new Fabric({
            fabric_cid: buildId(this.protocol, fabric_id),
            protocol:   this.protocol,
            fabric_id,
        });
        log(this.app, 'INFO', 'MatterAdapter.connect', `Fabric CID: ${this.Fabric.fabric_cid}`);

        this._connected = 1;

        await this._Commands.load();
        await this._refreshThreadSelection();
        if (this._onConnected) await this._onConnected();

        this._synced = 1;
        for (const node_id of this._CHANGED_DURING_SYNC) this._onNodeEvent('node_updated', node_id);
        this._CHANGED_DURING_SYNC.clear();
        this._Time.start();

        return this.Fabric.fabric_cid;
    }

    /**
     * The fabrics the database has devices on.
     *
     * ★ THE STORE AND THE DATABASE MUST AGREE, or every device comes back as a new
     * one: the exact fabric id once duplicated all 21 rows here (2026-11-03). A
     * store missing altogether would make a new, empty fabric and leave every device
     * unreachable. So Matter refuses both. Only a server with no Matter devices may
     * start a fabric, which is what a fresh install is.
     *
     * @returns {Promise<string[]>}
     */
    async _knownFabricIds() {
        const Rows_ = await this.app.Database.all('SELECT DISTINCT fabric_id FROM node WHERE protocol = ?', [this.protocol]);
        return Rows_.map(Row => String(Row.fabric_id));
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
     * Hold the store still for a bootable backup: the library is closed while it
     * is copied, then opened again and everything re-read.
     */
    async backupSettle() {
        return {
            paths:   [this._Link.storage_path],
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

    /**
     * @param {object} Find_
     * @param {AbortSignal} abort
     * @param {?object} Relay - a phone lending its Bluetooth (App.BluetoothRelay);
     *        while it is lent it is the only Bluetooth the pairing uses
     */
    async _pair(Find_, abort, Relay = null, onStage = null) {
        if (!Relay) return this._pairWith(Find_, abort, null, onStage);
        // A phone that goes away or cannot look before it has reached a device
        // leaves nothing to wait for: the search would run on to its limit.
        // Once it has reached one the library decides — the device may be on
        // the network already, where the phone is not needed.
        const Lost = new AbortController();
        Relay.startSearch();
        const offClose = Relay.onClose(reason => { if (!Relay.reached) Lost.abort(reason); });
        let giveBack = null;
        try {
            giveBack = this._Link.lendPhone(Relay, phoneAdvert(Find_), {
                onUnusable: error => Lost.abort(error),
                isWanted:   discriminator => isWantedDevice(Find_, discriminator),
            });
            return await this._pairWith(Find_, AbortSignal.any([abort, Lost.signal]), Relay, onStage);
        } finally {
            offClose();
            await giveBack?.().catch(error =>
                log(this.app, 'WARN', 'MatterAdapter._pair', `Could not take the phone's Bluetooth back: ${error.message}`));
        }
    }

    async _pairWith(Find_, abort, Relay = null, onStage = null) {
        const node_id = await this._claimNodeId();
        const Lib_ = this._Link.library;
        const Options_ = pairingOptions(Lib_, Find_, {
            node_id,
            use_ble:        !!Relay || this._Link.ble_enabled,
            wifi_ssid:      this._Settings.wifi_ssid,
            wifi_password:  this._Settings.wifi_password,
            thread_dataset: this._Settings.thread_dataset,
            timeout_ms:     COMMISSION_TIMEOUT_MS,
            abort,
            onStage,
            beforeNetwork: Collected_ => this._refuseUnreachableThread(connectedThreadNetworks(Collected_)),
            onRefusal: refusal => log(this.app, 'WARN', 'MatterAdapter._pair', refusal),
        });
        const Peer = await this._Link.commission(Options_).catch(error => {
            // log() prints only an error's own message, so the library's text
            // is kept here before the person's sentence replaces it.
            const Failure = pairingFailure(Lib_, error, {
                through_phone: !!Relay,
                Heard_:        Relay?.can(RELAY_OPS.SCAN) ? Relay.Heard_ : null,
            });
            if (Failure !== error) log(this.app, 'WARN', 'MatterAdapter._pair', `Pairing failed: ${error.message}`);
            throw Failure;
        });
        return { node_id: this._Link.nodeIdOf(Peer) };
    }

    /**
     * Stop a pairing whose device is already on a Thread network that no border
     * router heard here serves: a device still set up in another app, not reset.
     * It answers "connected", so the library gives it none of ours and then looks
     * for it on the network it is on, for minutes, before failing.
     *
     * ★ Heard, not ours: a device shared from another app is on that app's
     * network, and is reached through its border router, so it carries on. A lost
     * mDNS reply can refuse wrongly, which costs a retry, where going ahead could
     * only fail after minutes (moveNodeNetwork's rule).
     *
     * @param {string[]} network_ids - from connectedThreadNetworks
     */
    async _refuseUnreachableThread(network_ids) {
        if (network_ids.length === 0) return;
        const Heard_ = await this._BorderRouter.browseBorderRouters();
        const Reaches = Heard_.find(BR => network_ids.includes(BR.network_id));
        if (Reaches) {
            log(this.app, 'INFO', 'MatterAdapter._pair',
                `The device is already on Thread network ${Reaches.network ?? Reaches.network_id}, whose border router is heard, so the pairing goes on`);
            return;
        }
        const Refusal = new UnreachableThreadNetworkError(network_ids);
        log(this.app, 'WARN', 'MatterAdapter._pair',
            `${Refusal.message}; heard [${Heard_.map(BR => `${BR.network ?? '?'} ${BR.network_id}`).join(', ')}]`);
        throw Refusal;
    }

    acceptsSetupCode(setup_code) {
        return isSetupCode(setup_code);
    }

    get can_pair_with_code() {
        return true;
    }

    // The code itself is never logged: it proves ownership of the device.
    // Hooks_ comes from App.Pairing (see _commissionOnce); Hooks_.relay is a
    // phone lending its Bluetooth, with the name its list showed.
    async commissionWithCode(setup_code, Hooks_ = {}) {
        const Find_ = decodeSetupCode(this._Link.library, setup_code);
        const Relay = Hooks_.relay ?? null;
        if (Relay) this._checkPhonePick(Find_, Relay);
        return this._commissionOnce(Find_, 'MatterAdapter.commissionWithCode',
            Relay ? "Commissioning with a setup code, through the phone's Bluetooth" : 'Commissioning with a setup code',
            abort => this._pair(Find_, abort, Relay, Hooks_.onStage), Hooks_);
    }

    /**
     * Refuse a pick that is plainly another device (D6), and say what was
     * picked: a device named after its product is listed under that name, and
     * the log is where a mismatch is explained. A helper app picks nothing: it
     * listens, and the library matches what it hears. The discriminator is broadcast
     * by the device itself; the passcode is never logged.
     */
    _checkPhonePick(Find_, Relay) {
        const discriminator = Find_.longDiscriminator ?? `${Find_.shortDiscriminator ?? '?'} (short)`;
        if (Relay.can(RELAY_OPS.SCAN)) {
            log(this.app, 'INFO', 'MatterAdapter.pairThroughPhone', `The phone looks for discriminator ${discriminator}`);
            return;
        }
        log(this.app, 'INFO', 'MatterAdapter.pairThroughPhone',
            `The phone picked "${Relay.name ?? '(no name)'}" for discriminator ${discriminator}`);
        const refusal = pickedDeviceRefusal(Find_, Relay.name);
        if (refusal) throw new Error(refusal);
    }

    bluetoothPickerFor(setup_code) {
        if (!this.isConnected() || !isSetupCode(setup_code)) return null;
        const Lib_ = this._Link.library;
        try {
            return bluetoothPicker(Lib_, decodeSetupCode(Lib_, setup_code));
        } catch {
            return null;   // the right form, but not a code: pairing says so, in Matter's words
        }
    }

    /**
     * Pair the device on a card, with its PIN or its typed setup code.
     *
     * ★ The card supplies the exact discriminator, so a typed code cannot pair a
     * different unit of the same model. A code whose short discriminator disagrees
     * with the card is for some other device, and is refused.
     */
    async commissionDiscovered(protocol_ref, { passcode, setup_code }, Hooks_ = {}) {
        const long_discriminator = protocol_ref?.long_discriminator;
        const has_long = Number.isInteger(long_discriminator);
        let pin = passcode;
        if (setup_code) {
            const Code = decodeSetupCode(this._Link.library, setup_code);
            const { longDiscriminator: code_long, shortDiscriminator: code_short } = Code;
            const differs = has_long && (code_long !== undefined
                ? code_long !== long_discriminator
                : code_short !== undefined && code_short !== shortDiscriminatorOf(long_discriminator));
            if (differs) throw new Error('That code is for a different device');
            pin = Code.passcode;
        }
        const Find_ = has_long ? { passcode: pin, longDiscriminator: long_discriminator } : { passcode: pin };
        const Relay = Hooks_.relay ?? null;
        if (Relay) {
            if (!has_long) throw new Error("This device cannot be paired through the phone's Bluetooth");
            this._checkPhonePick(Find_, Relay);
        }
        return this._commissionOnce(Find_,
            'MatterAdapter.commissionDiscovered',
            `Commissioning discovered device (D=${long_discriminator ?? '?'})${Relay ? ", through the phone's Bluetooth" : ''}`,
            abort => this._pair(Find_, abort, Relay, Hooks_.onStage), Hooks_);
    }

    bluetoothPickerForDiscovered(protocol_ref) {
        const long_discriminator = protocol_ref?.long_discriminator;
        if (!this.isConnected() || !Number.isInteger(long_discriminator)) return null;
        return bluetoothPicker(this._Link.library, { longDiscriminator: long_discriminator });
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

    // A Wi-Fi Matter device is handed the house's network as it pairs.
    get can_onboard_wifi() {
        return true;
    }

    wifiCredentials() {
        return {
            wifi_credentials_set: !!(this._Settings.wifi_ssid && this._Settings.wifi_password),
            wifi_ssid:            this._Settings.wifi_ssid ?? null,
        };
    }

    async setWifiCredentials(ssid, password) {
        await this._saveState({ wifi_ssid: ssid, wifi_password: password });
    }

    // Read from the stored settings, which are what pairing hands a device, so
    // it is right before the link is up.
    get onboarding_networks() {
        return [
            { kind: 'wifi', technology: 'Wi-Fi', subsystem: 'matter', ready: this.wifiCredentials().wifi_credentials_set },
            { kind: 'mesh', technology: this.network_technology, subsystem: 'border_router', ready: !!this._Settings.thread_dataset },
        ];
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

    // Pinned exactly in package.json, so this is the version in use.
    libraryVersion() {
        const Package_ = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
        return Package_.dependencies['@matter/main'] ?? null;
    }

    // ========================================================================
    // BLUETOOTH: inside this process, so nothing to ask of a unit
    // ========================================================================

    // Commissioning finds and proves a new device over the host's radio.
    get pairs_over_bluetooth() {
        return true;
    }

    async getCommissionFacts() {
        const ble_enabled = this._Link.ble_enabled;
        return {
            can_scan:           await canOpenRawBluetooth(),
            adapter_chosen:     ble_enabled,
            adapter_present:    ble_enabled ? true : null,
            ble_enabled,
            wifi_credentials:   this.wifiCredentials().wifi_credentials_set,
            thread_credentials: !!this._Settings.thread_dataset,
        };
    }

    /**
     * Matter's row on the System Monitor (ProtocolAdapter.health): reachable
     * only while it could commission, degraded with the reason named when it
     * cannot — see MatterReadiness.js.
     *
     * Missing credentials come back reachable on purpose — the link IS up and
     * every commissioned device still works, so nothing may fire an outage
     * alert; the gaps render it degraded, the honest word for "working, but it
     * cannot do one of its jobs".
     */
    async health() {
        // ⚠ SAY WHY IT FAILED. This catch used to be bare, and it swallowed a
        // TypeError in getCommissionFacts for every cycle of its life: the facts
        // silently became {}, Bluetooth went red, and there was not one line
        // anywhere to say so. Degrading to "unknown" is right, degrading in
        // silence is what made it undebuggable.
        const Facts = await this.getCommissionFacts().catch(err => {
            log(this.app, 'ERROR', 'MatterAdapter', 'Commission facts unreadable', err);
            return {};
        });
        const { state, gaps } = matterReadiness({ ...Facts, link_up: !!this.isConnected() });
        return {
            reachable:  state === 'not_configured' ? null : state !== 'down',
            gaps,
            ble_in_use: Facts.ble_enabled === true,
        };
    }

    async bluetoothAdapterInUse() {
        return this._Link.bluetooth_hci;
    }

    async prepareBluetoothAdapter(hci_id) {
        if (this._Link.bluetooth_hci === hci_id) return false;
        await this._saveState({ bluetooth_hci: hci_id });
        this._Link.bluetooth_hci = hci_id;
        return true;
    }

    // The Thread radio chooser (host/ThreadBorderRouter.setRadio).
    sudoCommands() {
        return [ThreadBorderRouter.RADIO_CHOOSER];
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

    _onNodeEvent(event, node_id, Details_ = {}) {
        if (!this._synced) {
            this._CHANGED_DURING_SYNC.add(node_id);
            return;
        }
        this.dispatchEvent({ event, node_id, ...Details_ });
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
            log(this.app, 'INFO', 'MatterAdapter.getNodeInfo', `Node ${node_id} no longer present`);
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
            log(this.app, 'WARN', 'MatterAdapter.getClusterList', `Node ${node_id} not in sync cache`);
            return [];
        }

        const server_list = this._getRawAttr(Raw_Node, endpoint_id,
            MatterAdapter.CLUSTER.DESCRIPTOR, MatterAdapter.ATTRIBUTE.DESCRIPTOR.SERVER_LIST);
        if (!Array.isArray(server_list)) {
            log(this.app, 'WARN', 'MatterAdapter.getClusterList', `No ServerList for node ${node_id} endpoint ${endpoint_id}`);
            return [];
        }

        const cluster_list = [];
        for (const cluster_id of server_list) {
            if (cluster_id === MatterAdapter.OBSOLETE_SCENES_CLUSTER) continue;
            const attributes = this._Link.clusterAttributes(Raw_Node.Peer, endpoint_id, cluster_id);
            cluster_list.push({
                cluster_id,
                revision:  attributes.get(GLOBAL_ATTRIBUTE.CLUSTER_REVISION) ?? null,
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
    // SHARING
    // ========================================================================

    async getSharing(node_id) {
        return this._Sharing.describe(this._requirePeer(node_id), this._Link.vendorNames());
    }

    async shareNode(node_id) {
        return this._Sharing.open(this._requirePeer(node_id));
    }

    async stopSharing(node_id) {
        return this._Sharing.stop(this._requirePeer(node_id));
    }

    async removeNodeFromApp(node_id, app_id) {
        return this._Sharing.removeApp(this._requirePeer(node_id), app_id, this._Link.vendorNames());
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
            log(this.app, Node && !Node.isAvailable() ? 'DEBUG' : 'ERROR', 'MatterAdapter.readAttribute',
                `Failed to read ${node_id}/${endpoint_id}/${cluster_id}/${attribute_id}: ${error.message}`);
            return null;
        }
    }
}