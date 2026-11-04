// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER PROTOCOL ADAPTER
// ============================================================================
// All Matter-specific logic lives here.
// Extends ProtocolAdapter -- implements the standard adapter interface so
// SyncService can drive the sync hierarchy without knowing anything about
// Matter's wire format.
//
// Responsibilities:
// - Connection lifecycle with matterjs-server (WebSocket)
// - Inbound event normalization (raw wire -> clean typed objects)
// - Outbound command translation (generic attribute -> Matter cluster command)
// - ProtocolAdapter sync interface:
//     getNodeList()                   fetches nodes, primes _syncCache
//     getEndpointList(node_id)        reads from _syncCache
//     getClusterList(node_id, ep_id)  reads from _syncCache
// - ProtocolAdapter runtime interface:
//     readEndpointState()             reads live attribute values
//     sendAttributeCommand()          generic attribute -> Matter command
//     sendAttributeCommandEntry()     pre-resolved command -> Matter command
//
// Sync cache (_syncCache):
//   getNodeList() fetches raw nodes from matterjs-server and stores them
//   by node_id. Subsequent getEndpointList() and getClusterList() read from
//   this cache -- no extra server round-trips during a sync cycle.
//   Raw node objects from matterjs-server never leave this file.
//
// Protocol constants (static CLUSTER / ATTRIBUTE):
//   Well-known Matter spec IDs used during discovery, namespaced by cluster
//   to avoid ambiguity. Attribute ID 3 means PartsList in Descriptor but
//   ProductName in Basic Information.
//
// This is the ONLY file that knows about Matter's data structures.
// ============================================================================

import WebSocket from 'ws';
import { exec }                   from 'child_process';
import { promisify }             from 'util';
import { promises as fsp }        from 'fs';
import path                       from 'path';
import { ProtocolAdapter }        from '../ProtocolAdapter.js';
import { log }                     from '../../../../shared/Utils.js';
import { COMMISSION_TIMEOUT_MS, ERRORS } from '../../../../shared/Shared.js';
import { buildId, parseId }        from '../../../../shared/cid.js';
import { listAdapters, resolveAdapterChoice } from '../../host/Bluetooth.js';
import { unitProperty, parseEnvironmentFiles, parseMainPid, parseExecArg } from '../../host/Systemd.js';
import { hasIpv6Route }           from '../../host/Network.js';
import { Fabric }                 from '../../domain/Fabric.js';
import { ThreadBorderRouter }     from '../../host/ThreadBorderRouter.js';

const execAsync = promisify(exec);

// matterjs-server deployment paths. The middleware reads BLUETOOTH_ADAPTER from
// this env file at startup, so applying a host BLE-adapter choice means writing
// the file and restarting the unit — matterjs-server specifics that live here,
// never leaking into the host/system layer.
const _MATTERJS_UNIT     = 'matterjs-server.service';
const _MATTERJS_SERVICE  = `/etc/systemd/system/${_MATTERJS_UNIT}`;
const _MATTERJS_RESTART  = '/usr/bin/systemctl restart matterjs-server';
// A bootable backup holds matterjs-server still while it copies matter_data.
const _MATTERJS_STOP     = '/usr/bin/systemctl stop matterjs-server';
const _MATTERJS_START    = '/usr/bin/systemctl start matterjs-server';
// systemd already bounds these (TimeoutStopSec), and cutting one off would report
// a failure about a unit that is still going down.
const _MATTERJS_NO_TIME_LIMIT = 0;

// CAP_NET_RAW, from <linux/capability.h>. matter.js opens raw HCI sockets, and
// this is the bit the kernel checks before letting an unprivileged process do it.
const _CAP_NET_RAW = 13;

export class MatterAdapter extends ProtocolAdapter {
    // The switch on the Matter settings page. ON unless switched off — an
    // install from before the switch existed has no `matter` block at all.
    static PROTOCOL       = 'Matter';
    static OBSOLETE_SCENES_CLUSTER = 5;
    static CONFIG_SECTION = 'matter';
    static isSwitchedOn(config) {
        return config?.matter?.enabled !== false;
    }

    static TIMEOUT_MS         = 60000;   // ordinary command round-trip

    // ★ Commissioning is not an ordinary command. It is a multi-stage
    // conversation — BLE discovery, PASE, network onboarding, then operational
    // discovery over the new link — and a minute is not enough: a real pairing
    // was abandoned at 60s while matterjs-server was still working on it, and
    // every abandoned attempt still burns a node id (observed 3 -> 4 -> 5).
    //
    // ⚠ Giving up EARLY is worse than waiting. The request is abandoned on our
    // side only; the middleware carries on, so a device can finish pairing after
    // the UI has already called it a failure — which is how a user learns to
    // retry something that was working, and each retry fights the last.
    //
    // So we wait for matterjs-server's reply rather than guess (an ULTRALOQ
    // Bolt, a sleepy Thread lock, took ~6.5 minutes on 2026-09-27). The cap
    // exists because that reply is not guaranteed: matter.js's commissionNode
    // awaits the new node's `initialized` event, and a node that cannot be
    // reached after the handshake cycles Reconnecting / WaitingForDeviceDiscovery
    // with no final failure — so the reply can simply never come. That is how
    // 2026-09-19's lock sat stored-but-unread until a reboot restarted the
    // middleware. See shared COMMISSION_TIMEOUT_MS.
    static COMMISSION_TIMEOUT_MS = COMMISSION_TIMEOUT_MS;
    // Firmware lookups leave the house. Every other command here is a local
    // round-trip to matterjs-server on this Pi, but a firmware check resolves
    // against the Distributed Compliance Ledger over the internet, so it is
    // subject to a link the rest of the protocol never touches. Given its own
    // budget rather than sharing the ordinary one — and generously, because
    // giving up early on a check that is still running teaches a user to retry.
    static FIRMWARE_TIMEOUT_MS = 120000;

    static FABRIC_IPS_TTL_MS  = 5 * 60 * 1000;  // rebuild the fabric-node IP set at most every 5 min
    static CONNECT_TIMEOUT_MS = 10000;   // WS handshake to a local matterjs-server — must fail
                                         // fast so a hung server doesn't stall each reconnect
                                         // (or boot) for a full command-timeout cycle.
    // RECONNECT_DELAY_MS and the reconnect loop itself are inherited from
    // ProtocolAdapter — every protocol retries a missing server the same way.

    // OTBR (Thread border router) systemd service — a Matter/Thread transport
    // detail, so reachability checks for it live in this adapter.
    static OTBR_SERVICE = 'otbr-agent';
    // How long hearing another machine's border router is believed. See
    // borderRouterHealth.
    static BORDER_ROUTER_HEARD_MS = 5 * 60 * 1000;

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
            NETWORKS: 1,  // list of { networkID, connected } — see networkOf
        },
        GENERAL_COMMISSIONING: {
            BASIC_COMMISSIONING_INFO: 1,  // { failSafeExpiryLengthSeconds, maxCumulativeFailsafeSeconds }
        },
        THREAD_DIAGNOSTICS: {
            NETWORK_NAME: 2,  // string
        },
        OTA_REQUESTOR: {
            UPDATE_STATE:          2,  // OtaUpdateStateEnum — see _FIRMWARE_STATE
            UPDATE_STATE_PROGRESS: 3,  // uint8 0–100, nullable while not downloading
        },
        DOOR_LOCK: {
            TOTAL_USERS:    17,  // uint16 — how many user slots exist at all
            MAX_PIN_LENGTH: 23,  // uint8 — longest PIN this lock will accept
            MIN_PIN_LENGTH: 24,  // uint8 — shortest PIN this lock will accept
        },
        SWITCH: {
            NUMBER_OF_POSITIONS: 0,  // uint8, fixed — 2 for a plain button
            MULTI_PRESS_MAX:     2,  // uint8, fixed — most presses one multi-press counts
        },
        UNIVERSAL: {
            CLUSTER_REVISION: 65533,  // present on every cluster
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

    // Commands that must BOTH be accepted before a service is treated as holding
    // credentials. Named rather than inferred from the cluster id: a device that
    // implements DoorLock without the USR feature answers neither, and the
    // AcceptedCommandList half catches a lock whose FeatureMap over-promises.
    static CREDENTIAL_COMMAND = {
        LIST: 'GetUser',
        SET:  'SetUser',
    };

    // Mireds are reciprocal megakelvin: K = MIRED_SCALE / mireds, and the same
    // expression inverts. Named once because both directions of one conversion
    // live in this file — resolveConversion reads it, _applyColorTemperature
    // writes it — and a scale that differed between them would be a bulb that
    // reports one temperature and lands on another.
    static MIRED_SCALE = 1000000;

    // The Concentration Measurement clusters (CO₂, PM2.5, TVOC …) let the DEVICE
    // pick the unit, and say which in MeasurementUnit — the same attribute id in
    // every one of them. Indexed by MeasurementUnitEnum, spelled for printing.
    static MEASUREMENT_UNIT_ATTR = 8;
    // …and rate it in LevelValue, decided from the MeasuredValue beside it.
    static MEASURED_VALUE_ATTR = 0;
    static LEVEL_VALUE_ATTR    = 10;
    static MEASUREMENT_UNITS = ['ppm', 'ppb', 'ppt', 'mg/m³', 'µg/m³', 'ng/m³', 'particles/m³', 'Bq/m³'];

    // ColorControl carries hue and saturation as BYTES — 0-254 across a full
    // turn of the color wheel, and 0-254 from grey to full strength. Nothing
    // outside this file says color that way: the app says degrees and percent,
    // which is what a color picker produces and what a swatch is painted from.
    // The scaling is Matter's own encoding, so it lives here with the rest of
    // the wire, beside the mired scale for the same reason.
    static HUE_MAX = 254;
    static SAT_MAX = 254;

    // ── The Options bits, in words ───────────────────────────────────────────
    // LevelControl and ColorControl both carry an Options bitmap, and both spell
    // it on the wire as a MASK and an OVERRIDE: the bit takes effect only when
    // it is set in both, and the mask alone decides whether the device consults
    // its own stored Options attribute instead. That is a sound wire encoding
    // and an unusable form — see reviseArgList, which turns each bit into one
    // checkbox and composes the pair on the way out.
    //
    // Only the WORDS are here. Which bits a cluster has, and which commands
    // carry the pair, are read from the dictionary at startup (_loadCommandMaps)
    // rather than repeated here, so a bit cannot exist in one place and not the
    // other. A bit with no entry below still works; it just gets its spaced name.
    static OPTION_BIT_TEXT = {
        ExecuteIfOff: {
            label: 'Apply even when off',
            hint:  'Normally a device that is off ignores this command. Tick to change the ' +
                   'setting anyway, without switching it on — it comes on this way next time.',
        },
        CoupleColorTempToLevel: {
            label: 'Dimming shifts color temperature',
            hint:  'Let a change in brightness also warm the light, on devices that support it.',
        },
    };

    constructor(app, config = {}) {
        super();
        this.app = app;
        this._url = config.url || 'ws://localhost:5580/ws';

        // WebSocket connection state
        this._Ws              = null;
        this._connected       = 0;
        this._messageId       = 0;
        this._pendingRequests = new Map();
        this._reconnectTimer  = null;
        this._disconnecting  = 0;  // set by disconnect() to suppress reconnect

        // Protocol identity
        this.protocol = MatterAdapter.PROTOCOL;

        // Fabric domain object -- populated by connect()
        this.Fabric = null;

        // cluster_cid → Map(slot → name) for access codes. Filled by
        // listCredentials, invalidated by the lock's own LockUserChange events,
        // and read when a timeline row needs to say WHO opened the door rather
        // than paying a device round-trip per row.
        this._credentialNames = new Map();

        // Last-known server_info, cached so getServerInfo() never has to make a
        // blocking round-trip. Seeded at connect() and refreshed by the
        // server_info_updated event. A status/config read must never hang on
        // matterjs-server being unresponsive — that's exactly the condition
        // those reads exist to reveal.
        this._serverInfo = null;

        // Called after every successful connect (initial and reconnect).
        // Assigned by the orchestrator (Server.js) so Matter doesn't need to
        // know about SyncService or any other app-level component.
        this._onConnected = config.onConnected || null;

        // Sync cache -- populated by getNodeList(), read by getEndpointList()
        // and getClusterList(). Cleared at the start of each sync cycle.
        // Raw matterjs-server node objects never leave this class.
        this._SYNC_CACHE = new Map();  // node_id (number) -> Raw_Node
        // node_id (number) -> ms of the last OTA Requestor report. What
        // getFirmware's `reported_at` answers from — see _stampFirmwareHeard.
        this._FIRMWARE_HEARD = new Map();
        // node_id (number) -> { phase, attempt }: the last UpdateState phase and
        // how many downloads have begun since the update was started. See
        // _countFirmwareAttempt.
        this._FIRMWARE_ATTEMPTS = new Map();

        // Commissions in flight, keyed by what identifies the device being paired
        // (its setup code, or discriminator + PIN) -> the promise every caller for
        // that device shares. See _commissionOnce. Discovery scans short-circuit
        // while it is non-empty: a commissionable browse must not run across an
        // active PASE handshake (harmless over mDNS today, but the guard is the
        // real safeguard once BLE discovery shares the one radio). A single 0/1
        // flag used to do this, and the first of two overlapping attempts to
        // finish cleared it while the other was still pairing.
        this._COMMISSIONS = new Map();

        // Lazy per-run cache of get_vendor_names ({ vendorId: name }). Vendor ids
        // are static, so this is fetched at most once and reused for every scan.
        this._vendorNames = null;

        // Cached IP set of nodes already in our fabric, used to suppress stale
        // commissionable adverts of devices we already have (see
        // discoverCommissionable / _getFabricNodeIps). Rebuilt on a TTL.
        this._fabricIps   = null;   // Set<string> | null
        this._fabricIpsAt = 0;      // ms of last successful build

        // The Thread border router, for mapping the mesh under Matter-over-Thread.
        // Thread knows radios, not nodes; this adapter joins the two.
        this._BorderRouter = new ThreadBorderRouter(app, { url: config.otbrUrl });

        // The Thread network this server has chosen: matterjs-server's stored
        // credential, read back without its key — { network_id, network } or
        // null. Cached because networkOf answers synchronously; refreshed on
        // connect and whenever the credential changes. See selectedNetwork.
        this._threadSelection = null;
        // Nodes being moved onto it right now (moveNodeNetwork), by node id.
        this._MOVING = new Set();
        // Our devices moving onto a network before our border router switches,
        // or the report of the attempt that stopped. See chooseNetwork. Memory
        // only: a restart ends the attempt, which leaves everything safe.
        this._Joining = null;
        // The last time another machine's border router was heard, for the
        // network in use: { network_id, at, Routers_ }. See borderRouterHealth.
        this._Heard_Routers = null;
    }

    // ========================================================================
    // CONNECTION MANAGEMENT
    // ========================================================================

    async connect() {
        this._disconnecting = 0;

        return new Promise((resolve, reject) => {
            log(this.app, 'INFO', 'MatterAdapter.connect', `Connecting to ${this._url}...`);

            this._Ws = new WebSocket(this._url);

            const connectionTimeout = setTimeout(() => {
                this._Ws.close();
                reject(new Error('Connection timeout'));
            }, this.constructor.CONNECT_TIMEOUT_MS);

            this._Ws.on('open', async () => {
                clearTimeout(connectionTimeout);
                log(this.app, 'INFO', 'MatterAdapter.connect', 'Connected successfully');
                this._connected = 1;

                this._cancelReconnect();

                try {
                    const Server_Info = await this.sendCommand('server_info');
                    this._serverInfo  = Server_Info;
                    const fabric_id   = String(Server_Info.compressed_fabric_id);
                    const fabric_cid = buildId(this.protocol, fabric_id);

                    this.Fabric = new Fabric({
                        fabric_cid,
                        protocol:  this.protocol,
                        fabric_id
                    });

                    log(this.app, 'INFO', 'MatterAdapter.connect', `Fabric CID: ${this.Fabric.fabric_cid}`);

                    await this.sendCommand('start_listening');
                    log(this.app, 'INFO', 'MatterAdapter.connect', 'Started listening for events');

                    // Shaped once, here, because the send path may not query a
                    // dictionary and a command must not wait on one.
                    await this._loadCommandMaps();
                    await this._refreshThreadSelection();

                    if (this._onConnected) await this._onConnected();

                    resolve(this.Fabric.fabric_cid);
                } catch (error) {
                    log(this.app, 'ERROR', 'MatterAdapter.connect', 'Post-connection setup failed', error);
                    reject(error);
                }
            });

            this._Ws.on('message', (data) => this._handleMessage(data));

            this._Ws.on('error', (error) => {
                clearTimeout(connectionTimeout);
                // Transient/self-healing: the reconnect loop retries and
                // One line per retry attempt while matterjs-server is down.
                // HealthMonitor owns telling anyone: it debounces the link and
                // fires once on a confirmed transition, not once per retry.
                log(this.app, 'ERROR', 'MatterAdapter.connect', 'Connection error', error);
                reject(error);
            });

            this._Ws.on('close', () => {
                log(this.app, 'WARN', 'MatterAdapter.connect', 'Disconnected');
                this._connected = 0;
                // A reply can only come over this socket, so nothing still
                // waiting on it will ever be answered. Only disconnect() used to
                // settle these; an unexpected drop (the middleware crashing or
                // restarting) left each to its own timeout — for a commission,
                // up to COMMISSION_TIMEOUT_MS of waiting on a pairing the restart
                // had already ended.
                for (const request of this._pendingRequests.values()) {
                    request.reject(new Error('Lost the connection to matterjs-server'));
                }
                this._pendingRequests.clear();
                this._scheduleReconnect('connection closed');
            });
        });
    }

    async disconnect() {
        this._disconnecting = 1;
        this._cancelReconnect();

        this._pendingRequests.forEach((request) => {
            request.reject(new Error('Connection closing'));
        });
        this._pendingRequests.clear();

        // An already-CLOSED socket (e.g. a failed connect attempt whose
        // reconnect was pending) never emits another 'close' — waiting on
        // it would hang shutdown forever.
        if (this._Ws && this._Ws.readyState !== WebSocket.CLOSED) {
            await new Promise((resolve) => {
                this._Ws.once('close', resolve);
                this._Ws.close();
            });
        }
        this._Ws = null;

        this._connected = 0;
    }

    // ========================================================================
    // MESSAGE HANDLING (matterjs-server wire protocol)
    // ========================================================================

    async _handleMessage(data) {
        let message;
        try {
            message = JSON.parse(data.toString());
        } catch (error) {
            log(this.app, 'ERROR', 'MatterAdapter.handleMessage', 'Failed to parse message', error);
            return;
        }

        // if it's a response
        if (message.message_id && this._pendingRequests.has(message.message_id)) {
            this._handleResponse(message);

        // If it's an event
        } else if (message.event !== undefined) {
            // _normalizeMessage() is the single point of contact with the wire
            // format. All shape ambiguity is resolved here. If it returns
            // null the message is malformed and silently dropped.
            const normalized_message = this._normalizeMessage(message);
            if (normalized_message) this.dispatchEvent(normalized_message);

        // If it's server info
        } else if (message.fabric_id !== undefined) {
            log(this.app, 'DEBUG', 'MatterAdapter.handleMessage', 'Received server info', message);

        // otherwise it's a message type we don't yet handle
        } else {
            log(this.app, 'DEBUG', 'MatterAdapter.handleMessage', 'Unhandled message type', message);
        }
    }

    /**
     * Normalize a raw matterjs-server message into a clean typed object.
     *
     * This is the single point of contact with the wire format. All shape
     * ambiguity and defensive access is handled here.
     *
     * matterjs-server wire shapes:
     *   attribute_updated: [node_id, "endpoint/cluster/attribute", value]
     *   node_added/removed/updated: plain integer OR {node_id: integer}
     *
     * Returns null on malformed input, causing _handleMessage() to drop the
     * message after logging the warning.
     *
     * @param {object} message - Raw parsed message from matterjs-server
     * @returns {object|null}  Clean typed event object, or null if malformed
     */
    _normalizeMessage(message) {
        const raw = message.data;

        switch (message.event) {
            case 'attribute_updated': {
                // Wire format: [node_id, "endpoint/cluster/attribute", value]
                if (!Array.isArray(raw) || raw.length < 3) {
                    log(this.app, 'WARN', 'MatterAdapter.normalizeMessage', 'Malformed attribute_updated event', raw);
                    return null;
                }
                const parts = String(raw[1]).split('/');
                if (parts.length !== 3) {
                    log(this.app, 'WARN', 'MatterAdapter.normalizeMessage', 'Invalid attribute path in attribute_updated', raw[1]);
                    return null;
                }

                const node_id      = raw[0];
                const endpoint_id  = parseInt(parts[0]);
                const cluster_id   = parseInt(parts[1]);
                const attribute_id = parseInt(parts[2]);
                const raw_value    = raw[2];

                if (!this._inspectReport(node_id, endpoint_id, cluster_id, attribute_id, raw_value)) return null;

                log(this.app, 'DEBUG', 'MatterAdapter.normalizeMessage',
                    `event=${message.event}: node_id=${node_id}: endpoint_id=${endpoint_id}: ` +
                    `cluster_id=${cluster_id}: attribute_id=${attribute_id}: value=${raw_value}`
                );

                const event_cid = buildId(
                    this.Fabric.fabric_cid, node_id, endpoint_id, cluster_id, attribute_id, raw_value
                );

                return {
                    event: message.event,
                    event_cid,
                };
            }

            case 'node_added':
            case 'node_removed':
            case 'node_updated': {
                // Wire format: plain integer OR {node_id: integer}
                // Both forms are observed in the wild -- handle both explicitly.
                const node_id = (raw !== null && typeof raw === 'object')
                    ? raw.node_id
                    : raw;
                if (node_id === undefined || node_id === null) {
                    log(this.app, 'WARN', 'MatterAdapter.normalizeEvent', `Malformed ${message.event} event`, raw);
                    return null;
                }
                return { event: message.event, node_id };
            }

            case 'endpoint_added':
            case 'endpoint_removed': {
                // Bridges and multi-endpoint devices emit one of these per child
                // endpoint when their endpoint set changes. We don't track endpoints
                // independently — a full node re-sync picks up the new shape, so
                // route this through the existing node_updated path.
                const node_id = raw?.node_id;
                if (node_id === undefined || node_id === null) {
                    log(this.app, 'WARN', 'MatterAdapter.normalizeEvent', `Malformed ${message.event} event`, raw);
                    return null;
                }
                return { event: 'node_updated', node_id };
            }

            case 'node_event': {
                log(this.app, 'DEBUG', 'MatterAdapter.normalizeEvent', 'node_event raw payload', JSON.stringify(raw));
                return this._clusterEvent(raw?.node_id, raw?.endpoint_id, raw?.cluster_id, raw?.event_id, raw?.data ?? {}, raw?.event_number);
            }

            case 'server_info_updated':
                // Keep the getServerInfo() cache fresh so status/config reads
                // reflect credential/bluetooth changes without a round-trip.
                this._serverInfo = { ...(this._serverInfo || {}), ...raw };
                this._refreshThreadSelection();
                return {
                    event:                 'server_info_updated',
                    wifi_credentials_set:  !!raw?.wifi_credentials_set,
                    thread_credentials_set: !!raw?.thread_credentials_set,
                    bluetooth_enabled:     !!raw?.bluetooth_enabled,
                };

            default:
                log(this.app, 'WARN', 'MatterAdapter.normalizeEvent', `Unknown event: ${message.event}`, raw);
                return { event: message.event, raw };
        }
    }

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

        // Which Thread network a node is on (networkOf) is read from the
        // sync cache, which only a sync refreshes — and a border router
        // switching networks moves every device on it at once, with no
        // sync. Kept current from the reports instead, or each of them
        // would read as left behind until its next sync.
        if (endpoint_id === 0
         && ((cluster_id === MatterAdapter.CLUSTER.NETWORK_COMMISSIONING
              && attribute_id === MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.NETWORKS)
          || (cluster_id === MatterAdapter.CLUSTER.THREAD_DIAGNOSTICS
              && attribute_id === MatterAdapter.ATTRIBUTE.THREAD_DIAGNOSTICS.NETWORK_NAME))) {
            const Cached = this._SYNC_CACHE.get(Number(node_id));
            if (Cached?.attributes) Cached.attributes[`${endpoint_id}/${cluster_id}/${attribute_id}`] = raw_value;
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
            this._credentialNames.delete(buildId(this.Fabric.fabric_cid, node_id, endpoint_id, cluster_id));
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

    _handleResponse(message) {
        const request = this._pendingRequests.get(message.message_id);
        if (!request) return;

        this._pendingRequests.delete(message.message_id);

        if (message.error_code !== undefined) {
            // DEBUG, always. `details` — the only human-readable part — is what
            // gets thrown below, so it reaches the layer that knows WHICH DEVICE
            // this was about and gets reported properly there. What is left here
            // is message_id and error_code: wire correlation detail, useful when
            // tracing the protocol and noise at any other time.
            log(this.app, 'DEBUG', 'MatterAdapter.handleResponse', 'Error response', message);
            const errorMsg = message.details || message.error || message.message || 'Unknown error';
            request.reject(new Error(errorMsg));
            return;
        }

        request.resolve(message.result);
    }

    // ========================================================================
    // COMMAND SENDING (to matterjs-server)
    // ========================================================================

    async sendCommand(command, args = {}, options = {}) {
        if (!this._connected) {
            throw new Error('Not connected to matterjs-server');
        }

        const messageId = String(++this._messageId);
        const message   = { message_id: messageId, command };

        if (args && Object.keys(args).length > 0) {
            message.args = args;
        }

        const timeout_ms = options.timeout_ms ?? this.constructor.TIMEOUT_MS;

        const promise = new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this._pendingRequests.delete(messageId);
                const error = new Error(`Request timeout: ${command}`);
                error.code  = 'REQUEST_TIMEOUT';
                reject(error);
            }, timeout_ms);

            this._pendingRequests.set(messageId, {
                resolve: (result) => { clearTimeout(timer); resolve(result); },
                reject:  (error)  => { clearTimeout(timer); reject(error); },
            });
        });

        this._Ws.send(JSON.stringify(message));
        return promise;
    }

    // ========================================================================
    // ENDPOINT COMMANDS (outbound translation boundary)
    // ========================================================================

    /**
     * Convert PascalCase object keys to camelCase.
     * python-matter-server expects command payload fields in camelCase
     * (matching Python dataclass field names), but the Matter XML spec and
     * our database store arg names in PascalCase.
     */
    _toCamelCaseKeys(obj) {
        const result = {};
        for (const [key, val] of Object.entries(obj)) {
            result[this._camelKey(key)] = val;
        }
        return result;
    }

    /**
     * Send a protocol command from a pre-resolved cluster_command_dict entry.
     * Used by Routine.executeEndpointCommand() for routine actions.
     *
     * @param {string}  cluster_cid  - Composite cluster ID
     * @param {string}  command_name - Command name
     * @param {*|null}  value        - Params value, or null for no-payload commands
     */
    /**
     * matterjs-server addresses nodes by NUMERIC id. In the protocol-agnostic
     * cid contract (parseId) node_id is an opaque string, so coerce to a number
     * here at the wire — "node ids are numbers" is a Matter detail and stays in
     * MatterAdapter.js. Every outbound matterjs-server call routes node_id through this.
     */
    _wireNodeId(node_id) {
        return Number(node_id);
    }

    /**
     * Shape the command vocabulary for the send path: every command's argument
     * names, and which Options bits each cluster defines. Built from the
     * dictionaries App.Dictionaries loaded at start-up (no table is queried
     * here), because the send path may not wait on one.
     *
     * Read rather than declared because the same two tables already state it —
     * one of them is what builds the checkboxes — and a second copy here would
     * be free to disagree. A bit or an argument the dictionary gains is honoured
     * with no edit to this file.
     */
    async _loadCommandMaps() {
        try {
            const Dict = this.app.Dictionaries;
            const Bits = {};
            for (const [cluster_id, Types_] of Object.entries(Dict.CLUSTER_TYPE_VALUE_DICT?.[this.protocol] ?? {})) {
                for (const Row of Object.values(Types_?.OptionsBitmap ?? {})) {
                    (Bits[cluster_id] ??= {})[Row.name] = Row.item_id;
                }
            }

            // Keyed per COMMAND, not per cluster: MoveToClosestFrequency sits on
            // LevelControl and takes no Options, and a device rejects a payload
            // carrying a field its command never declared.
            //
            // Stored camelCased — the form a payload key actually arrives in,
            // so the check is a lookup rather than a conversion per send. The
            // value is what the argument OBLIGES a caller to do: a Map, not a
            // Set, because knowing an argument exists is only half of what the
            // send path has to check.
            //
            // The shape of the ANSWER, for the commands that have one, is the
            // same read in the opposite direction: a reply's fields are argument
            // rows on the reply command, reached through the pairing the catalog
            // states (migration 2067) rather than by matching command ids —
            // DoorLock pairs GetWeekDaySchedule 12 with reply 12 but GetUser 27
            // with reply 28, so no id rule is right twice.
            const Args = {};
            const Replies = {};
            for (const [cluster_id, Commands_] of Object.entries(Dict.CLUSTER_COMMAND_DICT?.[this.protocol] ?? {})) {
                for (const Cmd of Object.values(Commands_)) {
                    const key = `${cluster_id}.${Cmd.name}`;
                    for (const Arg of Dict.commandArgs(this.protocol, cluster_id, Cmd.command_id)) {
                        (Args[key] ??= new Map()).set(this._camelKey(Arg.name), {
                            is_optional: !!Arg.is_optional,
                            is_nullable: !!Arg.is_nullable,
                            is_secret:   !!Arg.is_secret,
                            type:        Arg.type ?? null,
                        });
                    }
                    if (Cmd.response_command_id == null) continue;
                    const Reply = Dict.CLUSTER_REPLY_DICT?.[this.protocol]?.[cluster_id]?.[Cmd.response_command_id];
                    if (!Reply) continue;
                    Replies[key] = {
                        name:   Reply.name,
                        fields: Dict.commandArgs(this.protocol, cluster_id, Reply.command_id, 'server')
                            .map(Arg => ({
                                argument_id: Arg.argument_id,
                                name:        Arg.name,
                                key:         this._camelKey(Arg.name),
                                type:        Arg.type ?? null,
                            })),
                    };
                }
            }

            this.OPTION_BITS     = Bits;
            this.COMMAND_ARGS    = Args;
            this.COMMAND_REPLIES = Replies;

            log(this.app, 'INFO', 'MatterAdapter._loadCommandMaps',
                `Loaded ${Object.keys(Args).length} command signatures, ` +
                `${Object.keys(Replies).length} reply shapes, ` +
                `Options bits for ${Object.keys(Bits).length} cluster(s)`);

        } catch (error) {
            // Leaving both unset is the honest failure: reviseArgList shows the
            // raw pair again, _applyOptionBits stops composing so commands still
            // carry the fields they must, and the unknown-key check goes quiet
            // rather than warning about everything. Worse form, working commands.
            this.OPTION_BITS     = null;
            this.COMMAND_ARGS    = null;
            this.COMMAND_REPLIES = null;
            log(this.app, 'ERROR', 'MatterAdapter._loadCommandMaps', 'Failed to load command maps', error);
        }
    }

    /**
     * Name the fields of a command's REPLY, and name their enum values.
     *
     * The mirror of ProtocolAdapter._resolveEventPayload, deliberately: an event payload and a
     * command reply are the same problem — a bag of values whose meaning lives
     * in the catalog — and they resolve through the same type dictionary. What
     * differs is only where the field list comes from, so that is the only part
     * written twice.
     *
     * ★ THE REPLY IS FOUND BY WHAT THE COMMAND DECLARES, never by its id.
     * `response_command_id` (migration 2067) carries the spec's own pairing:
     * DoorLock answers GetWeekDaySchedule (12) with command 12 and GetUser (27)
     * with command 28, and Thermostat answers GetWeeklySchedule (2) with
     * command 0. An id rule would be right on one and wrong on the next.
     *
     * ⚠ THE VALUES ARRIVE ALREADY NAMED. matterjs-server hands back camelCased
     * keys, so this does not have to reconstruct the payload — it says which of
     * those keys the reply DECLARES, in declared order, and what each one
     * means. A key the catalog does not declare is passed through untouched
     * under `extra` rather than dropped: a device that answers with more than
     * the spec promises is reporting something, and silently discarding it is
     * how the last class of bug in this file stayed invisible.
     *
     * @returns {{reply_name: string|null, fields: object[], extra: object}}
     *   fields: [{ argument_id, name, type, value, display }] in declared order.
     */
    _resolveCommandReply(cluster_id, command_name, data) {
        const Reply_ = this.COMMAND_REPLIES?.[`${cluster_id}.${command_name}`];
        if (!Reply_) return { reply_name: null, fields: [], extra: { ...(data ?? {}) } };

        const Values = this.app.Dictionaries?.CLUSTER_TYPE_VALUE_DICT?.[this.protocol]?.[cluster_id] ?? {};
        const payload = data ?? {};
        const claimed = new Set();
        const fields  = [];

        for (const Field_ of Reply_.fields) {
            claimed.add(Field_.key);
            if (!(Field_.key in payload)) continue;   // optional field the device omitted

            const value = payload[Field_.key];
            // ⚠ ONLY A SCALAR GETS A NAME — the same rule as the event path, for
            // the same reason: a dictionary lookup coerces its key to a string,
            // so a LIST would resolve as though it were its first element, and a
            // STRUCT has no enum row at all. Both keep their raw value.
            const scalar  = typeof value === 'number' || typeof value === 'string';
            const display = scalar ? (Values?.[Field_.type]?.[value]?.name ?? null) : null;
            fields.push({
                argument_id: Field_.argument_id,
                name:        Field_.name,
                type:        Field_.type,
                value,
                display,
            });
        }

        const extra = {};
        for (const [key, value] of Object.entries(payload)) {
            if (!claimed.has(key)) extra[key] = value;
        }

        return { reply_name: Reply_.name, fields, extra };
    }

    /**
     * Compare a composed payload against the command's declared signature, both
     * ways: keys the command never declared, and mandatory arguments nobody
     * supplied.
     *
     * ⚠ NEITHER MISTAKE IS REJECTED. Nothing between here and the device
     * compares a payload against a signature, so both travel the whole way and
     * simply do not happen — the command still acks, and the part the caller
     * asked for is silently absent.
     *
     * ★ THE TWO HALVES FAIL DIFFERENTLY AND BOTH ARE SILENT.
     *  · A WRONG KEY is ignored. That is how `transition_time` (for
     *    `transitionTime`) sat in the dimmer slider unnoticed: it was always
     *    null, so nothing visibly broke.
     *  · A MISSING MANDATORY ARGUMENT is the one that bites, and it bites
     *    unevenly, which is why it needs a detector rather than a habit.
     *    LevelControl's TransitionTime is NULLABLE, so MoveToLevel has always
     *    worked without it and taught everyone that leaving it out is fine.
     *    ColorControl's is NOT — MoveToColorTemperature and
     *    MoveToHueAndSaturation both require a real number. The same omission
     *    is harmless on one cluster and fatal on the next.
     *
     * A nullable argument never reaches here missing — _applyMandatoryNulls has
     * already written the null that says "not specified", because the wire does
     * NOT read an absent field as one. That is the distinction separating the
     * two clusters above: one has a null to fall back on, the other does not.
     *
     * ★ WARNS, NEVER DROPS AND NEVER FILLS IN. The dictionary is not complete —
     * three ColorControl commands were missing their Options pair until
     * migration 2048 — so an unrecognised key is not proof the DEVICE would have
     * refused it, and inventing a value for a missing one would send a command
     * nobody wrote. Say what is wrong; send what was asked.
     */
    _warnPayloadMismatch(cluster_id, command_name, payload) {
        if (!this.COMMAND_ARGS) return;

        const Declared = this.COMMAND_ARGS[`${cluster_id}.${command_name}`];
        if (!Declared) return;

        const unknown = Object.keys(payload).filter(key => !Declared.has(key));
        const missing = [...Declared.entries()]
            .filter(([name, Arg]) =>
                !Arg.is_optional && !Arg.is_nullable && payload[name] === undefined)
            .map(([name]) => name);

        if (unknown.length === 0 && missing.length === 0) return;

        const parts = [];
        if (missing.length) {
            parts.push(`mandatory argument(s) NOT SENT — the device will reject or ignore ` +
                       `the command: ${missing.join(', ')}`);
        }
        if (unknown.length) {
            parts.push(`payload key(s) the command does not declare — sent anyway, and the ` +
                       `device will ignore them: ${unknown.join(', ')}`);
        }

        log(this.app, 'WARN', 'MatterAdapter.sendClusterCommand',
            `${cluster_id}.${command_name}: ${parts.join('; ')}. ` +
            `Declared: ${[...Declared.keys()].join(', ') || '(none)'}`);
    }

    /**
     * Replace the Options mask/override pair with one checkbox per bit.
     *
     * ⚠ THE OBVIOUS ACTION ON THE RAW PAIR IS A NO-OP. Two identically labelled
     * checkbox groups, where ticking ExecuteIfOff under Override and not under
     * Mask means "consult the device's own setting" — i.e. nothing. The routine
     * saves, runs, reports success, and the option it names never applied.
     *
     * The bit's own name is kept as the argument name, so a routine's stored
     * params still read against the form that produced them; only the wire
     * fields go, and _applyOptionBits puts those back.
     */
    reviseArgList(cluster_id, args) {
        return this._offerTransitionTime(
            this._collapseHueSaturation(this._collapseOptionBits(cluster_id, args)));
    }

    /**
     * Offer Matter's TransitionTime as the ramp duration the SYSTEM speaks.
     *
     * ★ transition_ms IS NOT A NEW IDEA HERE — it is the one this codebase has
     * been using all along, and this is the last caller to reach it. A curve
     * fades a lamp with `transition_ms: 5000` (DeviceService._levelCurveValue)
     * and every interactive slider sends `AT_ONCE` ({ transition_ms: 0 }); both
     * arrive as milliseconds and _applyTransitionTime renders them to the
     * tenths-of-a-second the wire wants. Only the routine editor was still
     * reading the raw dictionary argument, which is why a step could not say
     * "fade over two seconds" while a curve could.
     *
     * ⚠ THE TENTHS STAY IN THIS FILE, and that is the whole reason the swap
     * happens here rather than in the editor. 1/10 of a second is a Matter unit;
     * a routine step that stored 20 to mean two seconds would be a protocol
     * detail written into the database, waiting for the first adapter that
     * counts in something else. Milliseconds are what every other duration in
     * the system is in.
     *
     * OPTIONAL, WHERE THE WIRE FIELD IS MANDATORY. Nobody should have to answer
     * "how long" to set a color, so the form does not ask — the routine editor
     * stores 0 when the field is untouched, exactly as it has always sent 0 for
     * the hidden argument this replaces. ColorControl's TransitionTime is
     * mandatory and NOT nullable, so something must always supply it; the
     * difference is that now it can be a number the user chose.
     */
    _offerTransitionTime(args) {
        const Transition = args.find(Arg => Arg.name === 'TransitionTime');
        if (!Transition) return args;

        const revised = args.filter(Arg => Arg !== Transition);
        revised.push({
            argument_id:  Transition.argument_id,
            name:         'transition_ms',
            input_type:   'duration_ms',
            label:        'Transition',
            unit:         null,     // derived from the input type — see argUnit
            is_optional:  true,
            is_nullable:  false,
            hint:         'How long the change takes. Blank or 0 happens at once.',
            applies_when: null,
            default:      0,
            min:          0,
            // The wire field is a 16-bit count of tenths, so 6553.5 seconds is
            // the ceiling however the value is spelled above it.
            max:          65535 * 100,
        });
        return revised.sort((a, b) => a.argument_id - b.argument_id);
    }

    /** @see reviseArgList — the Options half of it. */
    _collapseOptionBits(cluster_id, args) {
        const Bits = this.OPTION_BITS?.[cluster_id];
        if (!Bits) return args;

        const Pair = args.filter(Arg => Arg.name === 'OptionsMask' || Arg.name === 'OptionsOverride');
        if (Pair.length === 0) return args;

        // The vacated ids, so the checkboxes land where the pair stood rather
        // than after arguments the user fills in first.
        const spare_ids = Pair.map(Arg => Arg.argument_id).sort((a, b) => a - b);
        const revised   = args.filter(Arg => !Pair.includes(Arg));

        Object.entries(Bits)
            .sort((a, b) => a[1] - b[1])
            .forEach(([bit_name, bit_value], index) => {
                const Text = this.constructor.OPTION_BIT_TEXT[bit_name] ?? {};
                revised.push({
                    argument_id:  spare_ids[index] ?? (spare_ids[spare_ids.length - 1] + index),
                    name:         bit_name,
                    input_type:   'boolean',
                    label:        Text.label ?? null,
                    unit:         null,
                    // Unticked is a complete answer — see _applyOptionBits for
                    // why it is a real "no" rather than an absence.
                    is_optional:  true,
                    is_nullable:  false,
                    hint:         Text.hint ?? null,
                    applies_when: null,
                });
            });

        return revised.sort((a, b) => a.argument_id - b.argument_id);
    }

    /**
     * Replace Hue and Saturation with the one thing they mean: a color.
     *
     * ⚠ NEITHER HALF MEANS ANYTHING ALONE. Hue 85 is not a color; it is a
     * direction round a wheel, and the color it names depends entirely on the
     * saturation beside it. Offered as two boxes of 0-254 the pair is not an
     * argument a person can answer — which is the same complaint the raw
     * Options pair answers, and this is the same fix: one control for one
     * decision, and the wire fields composed back on the way out.
     *
     * ★ IDENTIFIED BY THE PAIR, NOT BY THE COMMAND. reviseArgList is handed one
     * command's arguments and not its name, and it does not need it: only
     * MoveToHueAndSaturation declares both, so MoveToHue and MoveToSaturation —
     * which set one axis on purpose — are left exactly as they are.
     *
     * The composed argument travels in DEGREES and PERCENT, so nothing above
     * this file has to know that Matter counts color in bytes.
     * _applyHueSaturation is the half that puts the bytes back.
     */
    _collapseHueSaturation(args) {
        const Hue = args.find(Arg => Arg.name === 'Hue');
        const Sat = args.find(Arg => Arg.name === 'Saturation');
        if (!Hue || !Sat) return args;

        const revised = args.filter(Arg => Arg !== Hue && Arg !== Sat);
        revised.push({
            // The earlier of the two ids, so the color lands where the pair
            // stood rather than after the arguments filled in around it.
            argument_id:  Math.min(Hue.argument_id, Sat.argument_id),
            name:         'Color',
            input_type:   'color_hs',
            label:        null,
            unit:         null,
            // Both halves are mandatory on the wire and the composed argument
            // inherits that: there is no color with the hue left out.
            is_optional:  false,
            is_nullable:  false,
            hint:         null,
            applies_when: null,
        });
        return revised.sort((a, b) => a.argument_id - b.argument_id);
    }

    /**
     * Compose the color the picker chose back into the hue/saturation pair the
     * command actually takes — the other half of _collapseHueSaturation.
     *
     * Keyed on what the DICTIONARY says the command declares, so a caller that
     * already speaks hue and saturation is never second-guessed and a command
     * that takes neither is left alone.
     */
    _applyHueSaturation(cluster_id, command_name, payload) {
        if (payload.color == null || typeof payload.color !== 'object') return payload;

        const out = { ...payload };
        const { hue_deg, sat_pct } = out.color;
        delete out.color;

        // ⚠ A LOADED MAP WITH NO ENTRY IS PROOF OF ABSENCE; a map that never
        // loaded is not. Without the first half a stray `color` would compose
        // hue and saturation onto a command that takes neither; without the
        // second, a failed load would silently drop the color the user asked
        // for. The two cases need different answers, so both are tested.
        const Loaded   = this.COMMAND_ARGS;
        const Declared = Loaded?.[`${cluster_id}.${command_name}`];
        if (Loaded && !(Declared?.has('hue') && Declared?.has('saturation'))) return payload;
        if (!Number.isFinite(Number(hue_deg)) || !Number.isFinite(Number(sat_pct))) return out;

        const { HUE_MAX, SAT_MAX } = this.constructor;
        // Hue wraps: 360° and 0° are the same red, and the wire has one byte for
        // it. Modulo rather than clamp, so a picker that lands on the far edge
        // does not stick at the last byte short of the turn.
        out.hue        = Math.round(((Number(hue_deg) % 360) / 360) * HUE_MAX);
        out.saturation = Math.round(Math.max(0, Math.min(100, Number(sat_pct))) / 100 * SAT_MAX);
        return out;
    }

    /**
     * Compose the checkboxes reviseArgList offered back into the mask/override
     * pair the command actually takes.
     *
     * ★ ALWAYS SENT, EVEN WHEN NOTHING WAS TICKED. The fields are mandatory, and
     * this is the half that makes hiding them safe — the reason an earlier
     * attempt to simply suppress them broke every MoveToLevel.
     *
     * ★ EVERY OFFERED BIT IS MASKED, so an unticked box is a decision and not a
     * shrug. The wire encoding also allows "defer to whatever the device has
     * stored", which would make a routine's behaviour depend on a vendor default
     * this system never reads or writes — the same routine doing different
     * things on two bulbs, with nothing on screen to say so. The checkbox is the
     * truth: ticked does it, unticked does not.
     */
    _applyOptionBits(cluster_id, command_name, payload) {
        if (!this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`]?.has('optionsMask')) return payload;

        const Bits = this.OPTION_BITS?.[cluster_id] ?? {};
        const out  = { ...payload };
        let mask = 0, override = 0;

        for (const [bit_name, bit_value] of Object.entries(Bits)) {
            mask |= bit_value;
            // Keys arrive camelCased (_toCamelCaseKeys); the stored param is the
            // bit's own PascalCase name.
            const key = this._camelKey(bit_name);
            if (out[key] === true || out[key] === 1 || out[key] === 'true') override |= bit_value;
            delete out[key];
        }

        out.optionsMask     = mask;
        out.optionsOverride = override;
        return out;
    }

    /**
     * Render a protocol-neutral ramp duration (transition_ms) onto Matter's
     * TransitionTime, whose unit is 1/10 of a second — the tenths conversion is
     * a Matter detail and stays here. Also supplies the mandatory Options fields
     * when the caller left them out. Routine actions carry an explicit
     * TransitionTime from the arg dict and never set transition_ms, so they pass
     * through untouched.
     *
     * Not a LevelControl idea, despite arriving as one from the curve path:
     * ColorControl times its fades the same way, and its TransitionTime is
     * MANDATORY and NOT NULLABLE where LevelControl's may be omitted. A caller
     * that wants a color to land at once says so with transition_ms 0 rather
     * than by saying nothing.
     */
    _applyTransitionTime(payload) {
        if (payload.transition_ms == null) return payload;
        const out = { ...payload };
        out.transitionTime   = Math.round(out.transition_ms / 100);
        out.optionsMask    ??= 0;
        out.optionsOverride ??= 0;
        delete out.transition_ms;
        return out;
    }

    /**
     * Render a color temperature the system speaks — Kelvin — onto the mireds
     * argument the command actually declares.
     *
     * ★ THE UNIT INVERTS, AND ONLY THIS FILE SHOULD KNOW IT. Every reader in
     * the system has been handed Kelvin, because attribute_dict marks
     * ColorTemperatureMireds and both physical limits conversion_type
     * 'color_temp' and resolveConversion turns them at the door. The write side
     * had no such door: ColorTemperatureMireds is is_writable=0, so the only
     * way to set it is MoveToColorTemperature, whose argument is raw mireds. A
     * caller that sent its Kelvin straight through would ask a 2700 K bulb for
     * 2700 mireds — 370 K, off the bottom of every physical range there is.
     *
     * Keyed on the argument the DICTIONARY says the command takes, so a command
     * that does not declare it is left alone and a caller that already speaks
     * mireds is never second-guessed.
     */
    _applyColorTemperature(cluster_id, command_name, payload) {
        if (payload.kelvin == null) return payload;

        const out = { ...payload };
        const kelvin = Number(out.kelvin);
        delete out.kelvin;

        const Declared = this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`];
        // No loaded signature is not proof of absence — the maps may have
        // failed to load — so fall back to naming the argument outright rather
        // than silently dropping the temperature the user asked for.
        if (Declared && !Declared.has('colorTemperatureMireds')) return payload;
        if (!Number.isFinite(kelvin) || kelvin <= 0) return out;

        out.colorTemperatureMireds = Math.round(this.constructor.MIRED_SCALE / kelvin);
        return out;
    }

    /**
     * Supply an explicit null for every argument the command declares as
     * MANDATORY and NULLABLE that the caller left out.
     *
     * ★ ABSENT AND NULL ARE NOT THE SAME ANSWER ON THE WIRE, and believing they
     * were is what silently broke the brightness slider. matterjs-server checks
     * PRESENCE before it checks type: a mandatory field that is missing is
     * refused outright (ValidationMandatoryFieldMissingError), while the same
     * field sent as null is accepted and means what its absence was meant to
     * mean — a MoveToLevel with a null TransitionTime rides the lamp's own
     * default ramp. Every field the slider named was correct; the one it did not
     * name is the one that failed it.
     *
     * Writing a null is not inventing a value — null IS the encoding of "not
     * specified", which is precisely what the caller said. A mandatory argument
     * that is NOT nullable has no such encoding, so it is still only warned
     * about below: any number chosen for it would be a command nobody wrote.
     */
    _applyMandatoryNulls(cluster_id, command_name, payload) {
        const Declared = this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`];
        if (!Declared) return payload;

        const out = { ...payload };
        for (const [name, Arg] of Declared) {
            if (!Arg.is_optional && Arg.is_nullable && out[name] === undefined) {
                out[name] = null;
            }
        }
        return out;
    }

    async sendClusterCommand(cluster_cid, command_name, value = null) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);

        let payload = value === null          ? {}
                   : typeof value === 'object' ? this._toCamelCaseKeys(value)
                   : { value };
        // Options first: it SETS the pair, and the transition defaults below
        // only fill them in when nobody has.
        payload = this._applyOptionBits(cluster_id, command_name, payload);
        payload = this._applyTransitionTime(payload);
        payload = this._applyColorTemperature(cluster_id, command_name, payload);
        payload = this._applyHueSaturation(cluster_id, command_name, payload);
        // Last of the transforms: it fills only what nothing above supplied, so a
        // caller's own transition or color survives and only the genuinely
        // unspoken arguments become an explicit null.
        payload = this._applyOctetStrings(cluster_id, command_name, payload);
        payload = this._applyMandatoryNulls(cluster_id, command_name, payload);
        // Checked AFTER every transform, so what is verified is what is sent —
        // including the fields this adapter composed itself.
        this._warnPayloadMismatch(cluster_id, command_name, payload);

        // ⚠ THE LOG LINE IS A RECORDER LIKE ANY OTHER. DEBUG is on in normal
        // operation and system_log is readable, so a PIN printed here would be
        // a stored PIN. Redacted by the catalog's own marker, which covers any
        // secret argument added later without touching this line.
        const logged     = this._redactSecrets(cluster_id, command_name, payload);
        const payloadStr = Object.keys(payload).length > 0
            ? JSON.stringify(logged)
            : '(none)';
        log(this.app, 'DEBUG', 'MatterAdapter.sendClusterCommand', `Sending command: ${cluster_cid} command=${command_name} payload=${payloadStr}`);

        return await this._deviceCommand(node_id, endpoint_id, cluster_id, command_name, payload);
    }

    /** The one way a command reaches a device. */
    async _deviceCommand(node_id, endpoint_id, cluster_id, command_name, payload, timeout_ms = null) {
        return await this.sendCommand('device_command', {
            node_id: this._wireNodeId(node_id),
            endpoint_id,
            cluster_id,
            command_name,
            payload,
        }, timeout_ms ? { timeout_ms } : {});
    }

    /** Read one attribute from the device itself. Throws when it cannot be read. */
    async _readLive(node_id, endpoint_id, cluster_id, attribute_id, timeout_ms) {
        const Result = await this.sendCommand('read_attribute', {
            node_id: this._wireNodeId(node_id),
            attribute_path: `${endpoint_id}/${cluster_id}/${attribute_id}`,
        }, { timeout_ms });
        return Object.values(Result ?? {})[0] ?? null;
    }

    // A hex string as a command's bytes argument: base64 on this wire.
    _hexArgument(hex) {
        return Buffer.from(hex, 'hex').toString('base64');
    }

    /** The one way an attribute write reaches a device. */
    async _writeAttribute(node_id, endpoint_id, cluster_id, attribute_id, value) {
        return await this.sendCommand('write_attribute', {
            node_id: this._wireNodeId(node_id),
            attribute_path: `${endpoint_id}/${cluster_id}/${attribute_id}`,
            value,
        });
    }

    // An octet string argument goes base64 on this wire.
    _octetArgument(value) {
        return Buffer.from(value, 'utf8').toString('base64');
    }

    /**
     * Replace every argument the catalog marks `is_secret` with a placeholder.
     *
     * The catalog decides, not this function: a door PIN is a secret because
     * cluster_command_arg_dict says CredentialData is one (migration 2059), so
     * an argument marked later is covered here with no code change. The keys
     * stay — an audit line saying which command ran on which slot is worth
     * having; only the value that would open the door goes.
     *
     * @param {number} cluster_id
     * @param {string} command_name
     * @param {*}      payload      - Command arguments, or any non-object value
     * @returns {*} the payload with secret values replaced
     */
    _redactSecrets(cluster_id, command_name, payload) {
        if (!payload || typeof payload !== 'object') return payload;

        const Declared = this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`];
        if (!Declared) return payload;

        let redacted = null;
        for (const key of Object.keys(payload)) {
            if (!Declared.get(key)?.is_secret) continue;
            redacted ??= { ...payload };
            redacted[key] = '[redacted]';
        }
        return redacted ?? payload;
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
        return this._redactSecrets(cluster_id, command_name, value);
    }

    // ========================================================================
    // ACCESS CREDENTIALS
    // ========================================================================

    /**
     * Whether this cluster holds credentials we can read and write.
     *
     * Asks eligibleCommands, which already filters by the FeatureMap AND the
     * AcceptedCommandList — the same two declarations that decide whether a
     * command would work at all. Nothing here knows a lock's model or vendor,
     * so a lock that declares users gets the surface and one that does not
     * never shows it.
     */
    supportsCredentials(cluster_cid) {
        const accepted = new Set(
            this.app.DeviceService.eligibleCommands(cluster_cid).map(c => c.name)
        );
        return accepted.has(MatterAdapter.CREDENTIAL_COMMAND.LIST)
            && accepted.has(MatterAdapter.CREDENTIAL_COMMAND.SET);
    }

    /**
     * Read every occupied user slot on a lock.
     *
     * ★ SEQUENTIAL, NEVER PARALLEL. Ten concurrent GetUsers to a Thread lock
     * had the last two answer "Operation aborted" — the device services these
     * one at a time, and firing them together simply loses the tail.
     *
     * ★ The walk follows NextUserIndex when the lock offers one (O(occupied)
     * rather than O(capacity), which matters on a 250-slot lock) and steps by
     * one when it does not. Measured: an EMPTY lock answers null, so a walk
     * that trusted NextUserIndex alone would stop at slot 1 and report an empty
     * lock as empty — right by accident. A lock that names a NextUserIndex at
     * or behind the current slot is not trusted either; that would loop.
     *
     * A PIN never appears here. Matter returns credential INDICES, not their
     * data, so the list can say a slot holds two credentials and can never say
     * what they are — which is the correct behaviour anyway.
     */
    async listCredentials(cluster_cid, include_codes = true) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);
        const A = MatterAdapter.ATTRIBUTE.DOOR_LOCK;

        const [capacity, max_length, min_length] = await Promise.all([
            this.readAttribute(node_id, endpoint_id, cluster_id, A.TOTAL_USERS),
            this.readAttribute(node_id, endpoint_id, cluster_id, A.MAX_PIN_LENGTH),
            this.readAttribute(node_id, endpoint_id, cluster_id, A.MIN_PIN_LENGTH),
        ]);

        const slots  = Number(capacity) || 0;
        const limits = {
            capacity:   slots,
            min_length: min_length == null ? null : Number(min_length),
            max_length: max_length == null ? null : Number(max_length),
        };
        if (!include_codes) return limits;

        const codes = [];

        // Bounded by the slot count however the walk moves, so a lock that
        // misreports NextUserIndex costs one wasted pass and not a hang.
        for (let index = 1, visited = 0; index <= slots && visited < slots; visited++) {
            const User_ = await this._getUserSlot(node_id, endpoint_id, cluster_id, index);
            if (User_?.occupied) codes.push(User_.code);

            const next = Number(User_?.next_index);
            if (Number.isInteger(next) && next > index) { index = next; continue; }

            // ★ A NULL NextUserIndex MEANS TWO DIFFERENT THINGS, and which one
            // is told apart by the slot it came from. From an OCCUPIED slot it
            // is the spec's "no more occupied users" — stop, because walking the
            // remaining slots is a second of lock traffic each to be told what
            // the lock already said. From an EMPTY slot it is ambiguous: an
            // empty lock answers exactly this at slot 1 (measured), and so does
            // a lock that does not implement the chain at all. Keep stepping
            // there, because a code that is not listed is a code nobody can
            // revoke, and that is the worse failure of the two.
            if (User_?.occupied) break;
            index += 1;
        }

        // Warm the name cache from the same read. A timeline that says who
        // opened the door needs slot → name, and this is the one place that
        // pairing is already in hand.
        this._credentialNames.set(cluster_cid, new Map(codes.map(c => [c.index, c.name])));

        return { ...limits, used: codes.length, codes };
    }

    /**
     * Slot → name for a service's credentials, from cache unless refreshed.
     *
     * ★ The cache is not a guess about staleness: the lock REPORTS every add
     * and clear as a LockUserChange event, and that is what invalidates it (see
     * normalizeEvent). So a name is wrong only between a change made on the
     * lock's own keypad — which this protocol cannot see at all — and the next
     * explicit read.
     */
    async credentialNames(cluster_cid, refresh = false) {
        if (!refresh && this._credentialNames.has(cluster_cid)) {
            return this._credentialNames.get(cluster_cid);
        }
        if (!this.supportsCredentials(cluster_cid)) return new Map();

        await this.listCredentials(cluster_cid);          // fills the cache
        return this._credentialNames.get(cluster_cid) ?? new Map();
    }

    /**
     * Turn a lock event into the two strings a timeline row is made of.
     *
     * ★ WHO, NOT JUST HOW. A `UserIndex` on the event is the slot whose code was
     * used, and the cache turns that into the name it was issued under — so the
     * row reads "Cynthia" rather than "Keypad".
     *
     * ⚠ THE ACTOR IS A PERSON OR IT IS NOTHING. It used to fall back to the
     * OperationSource, so an unattributable unlock read "Biometric" — but the
     * method now travels in its own field and the timeline draws it as a glyph,
     * so the word only said a second time what the picture already said. An
     * event that names nobody names nobody, and the reader still sees how.
     *
     * ⚠ Only credentials issued OVER MATTER carry a UserIndex. A code living in
     * the lock vendor's own store reports `Button` with no index and can never
     * be attributed — see the events project note. The silence is not a bug.
     */
    describeClusterEvent(cluster_cid, event_name, fields) {
        const by    = Object.fromEntries((fields ?? []).map(f => [f.name, f]));
        const index = by.UserIndex?.value;
        const name  = index == null ? null : this._credentialNames.get(cluster_cid)?.get(Number(index));
        const who   = name || (index == null ? null : `Slot ${index}`);

        // The door was operated. Named only if the credential was issued through
        // us — a code kept in the lock vendor's own store arrives with no index
        // and nothing here can turn it into a person.
        if (by.LockOperationType?.display) {
            return {
                label:  by.LockOperationType.display,
                actor:  who,
                // ★ THE OPERATION AND THE STATE ARE ONE HAPPENING. The lock
                // reports an unlock TWICE — once as this event, once as
                // LockState going Locked → Unlocked milliseconds either side of
                // it — and a timeline that prints both says the door opened
                // twice. Saying which attribute this event EXPLAINS, and what it
                // moved that attribute TO, lets the reader fold the pair into the
                // single line it always was. Which attribute a lock operation
                // moves is DoorLock's vocabulary, so the answer belongs here and
                // nowhere else.
                //
                // ⚠ THE VALUE IS WHAT KEEPS THE PAIRING HONEST. An unlock of an
                // ALREADY-unlocked door moves nothing, so it has no partner, and
                // proximity alone would let it claim the next real change — the
                // timeline would then name the wrong person for locking the
                // door. A `value` we cannot name (an operation type this map
                // does not cover) pairs on proximity alone, as before.
                annotates: {
                    attribute: 'LockState',
                    value:     { Lock: 'Locked', Unlock: 'Unlocked', Unlatch: 'Unlatched' }
                                   [by.LockOperationType.display] ?? null,
                },
                // ★ THE METHOD TRAVELS SEPARATELY FROM THE ACTOR. Once a slot
                // resolves to a person the actor says "Cynthia", and HOW she
                // opened the door would be lost — but that is exactly what a
                // reader wants to see beside the name. A neutral token, not an
                // icon name: which picture means "keypad" is the client's
                // business, and this file has no opinion about artwork.
                method: (by.OperationSource?.display ?? '').toLowerCase() || null,
            };
        }

        // The codes themselves changed. Two rows arrive per add — one for the
        // slot, one for the code in it — so the label says WHICH, rather than
        // printing the same sentence twice a second apart.
        const op = { Add: 'added', Clear: 'removed', Modify: 'changed' }[by.DataOperationType?.display];
        if (op) {
            const subject = by.LockDataType?.display === 'PIN' ? 'Access code' : 'Access code slot';
            return { label: `${subject} ${op}`, actor: who };
        }

        return null;
    }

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
     */
    eventFieldChoices(cluster_cid, event_id, field_name) {
        if (Number(parseId(cluster_cid).cluster_id) !== MatterAdapter.CLUSTER.SWITCH) return null;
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
     * Read one user slot and name what it holds.
     *
     * An unoccupied slot answers with every field null rather than with a
     * status of Available, so emptiness is read from the status being absent OR
     * naming Available — locks do both.
     */
    async _getUserSlot(node_id, endpoint_id, cluster_id, index) {
        let raw;
        try {
            raw = await this._deviceCommand(node_id, endpoint_id, cluster_id,
                MatterAdapter.CREDENTIAL_COMMAND.LIST, { userIndex: index });
        } catch (error) {
            // One unreadable slot must not lose the slots after it: a sleepy
            // lock can abort a single request under load. Reported, skipped.
            log(this.app, 'WARN', 'MatterAdapter.listCredentials',
                `Slot ${index} on ${node_id}/${endpoint_id}/${cluster_id} unreadable: ${error.message}`);
            return null;
        }

        // The catalog knows this reply's shape and that UserStatus is a
        // UserStatusEnum — it used to be named here by hand, which was a second
        // copy of what _resolveCommandReply now reads off the dictionary.
        const { fields } = this._resolveCommandReply(cluster_id, MatterAdapter.CREDENTIAL_COMMAND.LIST, raw);
        const Field_ = new Map(fields.map(f => [f.name, f]));
        const valueOf   = (name) => Field_.get(name)?.value ?? null;
        const displayOf = (name) => Field_.get(name)?.display ?? null;

        const status      = valueOf('UserStatus');
        const credentials = Array.isArray(raw?.credentials) ? raw.credentials : [];
        // `Credentials` is a CredentialStruct list, so the resolver hands it
        // back unnamed and by value — the scalar rule. Read from the payload for
        // exactly that reason.
        const occupied    = status != null && displayOf('UserStatus') !== 'Available';

        return {
            occupied,
            next_index: valueOf('NextUserIndex'),
            // The credential list itself, for callers that must address one
            // (changing a PIN). The listing below deliberately carries only its
            // COUNT — see the method contract.
            credentials,
            code: {
                index,
                // A slot created outside our UI can carry no name at all; the
                // client decides what to call a nameless slot, not this adapter.
                name:             valueOf('UserName'),
                status:           displayOf('UserStatus') ?? status,
                type:             displayOf('UserType') ?? valueOf('UserType'),
                // Count only. See the method contract: never the credential data.
                credential_count: credentials.length,
            },
        };
    }

    /**
     * Base64-encode any argument the catalog declares as an octet string.
     *
     * ★ THE MIDDLEWARE DECODES, SO THE SENDER MUST ENCODE. matterjs-server runs
     * every command argument through convertCommandDataToMatter, and a STRING
     * for a bytes-typed field is read as base64 (Converters.ts). So a PIN sent
     * as "1234" does not reach the lock as those four characters — it reaches
     * it as the three bytes "1234" base64-DECODES to, and the lock rejects the
     * result as InvalidField. Measured 2026-08-23 against a real lock.
     *
     * ⚠ THIS IS A WHOLE CLASS, NOT ONE FIELD. The catalog declares 90-odd octet
     * string arguments — Thread datasets, certificates, network credentials, and
     * DoorLock's OWN PINCode on LockDoor/UnlockDoor/UnboltDoor, which would have
     * hit exactly this the day RequirePINforRemoteOperation was turned on.
     * Keying on the declared TYPE rather than on argument names means none of
     * them has to be discovered the hard way.
     *
     * Callers pass the value as it is meant to arrive at the device; encoding is
     * this boundary's job. Only plain strings are touched — a caller that
     * already built bytes is left alone.
     *
     * ⚠ TOP-LEVEL ARGUMENTS ONLY. An octet string nested inside a struct
     * argument is not reached; no command we send has one, and guessing at the
     * shape of a struct the catalog does not describe field-by-field would be
     * inventing a conversion nobody asked for.
     */
    _applyOctetStrings(cluster_id, command_name, payload) {
        const Declared = this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`];
        if (!Declared || !payload || typeof payload !== 'object') return payload;

        let encoded = null;
        for (const [key, value] of Object.entries(payload)) {
            if (typeof value !== 'string') continue;
            if (!/octet/i.test(Declared.get(key)?.type ?? '')) continue;
            encoded ??= { ...payload };
            encoded[key] = this._octetArgument(value);
        }
        return encoded ?? payload;
    }

    /**
     * Look a catalog enum value up BY NAME.
     *
     * The reverse of what _resolveEventPayload does with the same dictionary.
     * Sending needs the number, and writing `1` for PIN in this file would be a
     * spec constant nobody could grep for — the catalog already names them all.
     */
    _enumValue(cluster_id, type, name) {
        const Values = this.app.Dictionaries?.CLUSTER_TYPE_VALUE_DICT?.[this.protocol]?.[cluster_id]?.[type] ?? {};
        for (const [item_id, Row] of Object.entries(Values)) {
            if (Row?.name === name) return Number(item_id);
        }
        throw new Error(`Matter catalog has no ${type} named "${name}" on cluster ${cluster_id}`);
    }

    /**
     * Add a PIN credential, in the two steps the protocol actually requires.
     *
     * ★ SetUser THEN SetCredential, not SetCredential alone. SetCredential can
     * create its own user by passing a null UserIndex, which is one round-trip
     * fewer and leaves the slot with NO NAME — and a list of nameless codes is
     * exactly what this feature exists to avoid. The name is the reason for the
     * extra call.
     *
     * ★ IF THE SECOND STEP FAILS THE FIRST IS UNDONE. Otherwise a failed add
     * leaves an occupied, named, credential-less slot that looks like a working
     * code in every listing and opens nothing.
     *
     * The lock is the authority on whether the code is acceptable — a duplicate
     * PIN or an exhausted slot comes back as a status, and is reported as what
     * it is rather than retried or smoothed over.
     */
    async addCredential(cluster_cid, code) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);

        // The PIN feature is what makes a PIN credential meaningful; a lock
        // holding users without it takes RFID or nothing.
        const Cluster = this.app.DeviceService.getCluster(cluster_cid);
        if (!(Cluster?.active_features ?? []).includes('PIN')) {
            throw new Error('This lock does not accept PIN codes');
        }

        const { codes, capacity } = await this.listCredentials(cluster_cid);
        const taken = new Set(codes.map(c => c.index));

        // A named slot is checked and used; an unnamed one means "anywhere", and
        // the lowest free slot is the answer that keeps a lock's numbering
        // readable. Free is checked against what the WALK found — a code living
        // in the lock vendor's own store is invisible to it, so the lock itself
        // remains the last word and its refusal is reported as it comes.
        let index = Number(code.index) || 0;
        if (index) {
            if (index < 1 || index > capacity) {
                throw new Error(`This lock has slots 1 to ${capacity}`);
            }
            if (taken.has(index)) throw new Error(`Slot ${index} already holds a code`);
        } else {
            for (let i = 1; i <= capacity; i++) {
                if (!taken.has(i)) { index = i; break; }
            }
            if (!index) throw new Error('This lock has no free slots');
        }

        const ADD = this._enumValue(cluster_id, 'DataOperationTypeEnum', 'Add');

        await this._userCommand(node_id, endpoint_id, cluster_id, 'SetUser', {
            operationType:  ADD,
            userIndex:      index,
            userName:       code.name || null,
            userUniqueId:   null,
            userStatus:     this._enumValue(cluster_id, 'UserStatusEnum', 'OccupiedEnabled'),
            userType:       this._enumValue(cluster_id, 'UserTypeEnum',   'UnrestrictedUser'),
            credentialRule: this._enumValue(cluster_id, 'CredentialRuleEnum', 'Single'),
        });

        try {
            const result = await this._userCommand(node_id, endpoint_id, cluster_id, 'SetCredential', {
                operationType: ADD,
                credential: {
                    credentialType:  this._enumValue(cluster_id, 'CredentialTypeEnum', 'PIN'),
                    credentialIndex: index,
                },
                credentialData: code.pin,
                userIndex:      index,
                // Null for BOTH on purpose: the spec reads these as "set the
                // user's status/type" and the user was just created with the
                // ones we want. Sending them again re-states a decision already
                // made, and a lock is entitled to refuse the restatement.
                userStatus: null,
                userType:   null,
            });

            this._assertCredentialAccepted(result, cluster_id);
        } catch (error) {
            // Best-effort: if the undo fails too, the original failure is still
            // the one worth reporting.
            try {
                await this.removeCredential(cluster_cid, index);
            } catch (undoError) {
                log(this.app, 'ERROR', 'MatterAdapter.addCredential',
                    `Slot ${index} on ${cluster_cid} was created but neither filled nor removed: ${undoError.message}`);
            }
            throw error;
        }

        return { index, name: code.name || null };
    }

    /**
     * Replace the PIN on a slot that already exists, keeping its name.
     *
     * ★ MODIFY, NOT CLEAR-THEN-ADD. Removing and re-adding would free the slot
     * between the two calls — a failure in the middle leaves the person with no
     * code at all, and even a success would renumber nothing but would report
     * itself to the lock's own log as a removal followed by an addition. Modify
     * is one operation and reads as one.
     *
     * ★ THE CREDENTIAL INDEX IS READ, NOT ASSUMED. It usually matches the user
     * slot because that is how addCredential assigns it, but a code added by
     * another controller need not follow that, and writing to the wrong
     * credential index would silently change someone else's code.
     */
    async changeCredentialPin(cluster_cid, index, pin) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);

        const User_ = await this._getUserSlot(node_id, endpoint_id, cluster_id, Number(index));
        if (!User_?.occupied) throw new Error('There is no code in that slot');

        const PIN_TYPE   = this._enumValue(cluster_id, 'CredentialTypeEnum', 'PIN');
        const credential = (User_.credentials ?? []).find(c => Number(c?.credentialType) === PIN_TYPE);
        if (!credential) throw new Error('That code has no PIN to change');

        const result = await this._userCommand(node_id, endpoint_id, cluster_id, 'SetCredential', {
            operationType: this._enumValue(cluster_id, 'DataOperationTypeEnum', 'Modify'),
            credential: {
                credentialType:  PIN_TYPE,
                credentialIndex: Number(credential.credentialIndex),
            },
            credentialData: pin,
            userIndex:      Number(index),
            // Null for both: this changes the CODE, and re-stating the slot's
            // status and type would be asking for a decision nobody made here.
            userStatus: null,
            userType:   null,
        });

        this._assertCredentialAccepted(result, cluster_id);
    }

    /**
     * Turn a SetCredential reply into a thrown refusal, or nothing.
     *
     * ★ THE LOCK'S OWN WORD FOR WHY, not one we would invent. DlStatus 0 is
     * Success; anything else is the device declining, and the catalog already
     * carries the name for each code — "DuplicateCode" tells a person what to do
     * next in a way "status 2" never will. An unknown code still reports its
     * number rather than being swallowed.
     *
     * Shared by the add and the change paths, which is the point: the two are
     * the only writers that can be refused, they were checking it identically,
     * and a refusal reported by one and ignored by the other would read as a
     * code that saved and then did not work.
     */
    _assertCredentialAccepted(result, cluster_id) {
        const status = Number(result?.status ?? 0);
        if (status === 0) return;

        const named = this.app.Dictionaries?.CLUSTER_TYPE_VALUE_DICT?.[this.protocol]?.[cluster_id]
            ?.DlStatus?.[status]?.name ?? `status ${status}`;
        throw new Error(`The lock refused the code (${named})`);
    }

    /**
     * Clear a user slot and everything in it.
     *
     * ClearUser rather than ClearCredential: a slot whose only credential is
     * gone still reads as occupied in every listing, so clearing the credential
     * alone would look like a code that cannot be used and cannot be removed.
     */
    async removeCredential(cluster_cid, index) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);
        await this._userCommand(node_id, endpoint_id, cluster_id, 'ClearUser', {
            userIndex: Number(index),
        });
    }

    /**
     * Send one user-management command and hand back its response.
     *
     * Separate from sendClusterCommand because these are the only commands we
     * send whose ANSWER is the point — SetCredential's status is how a duplicate
     * PIN is discovered. Nothing here reaches the echo-verification or
     * origin-stamp machinery: a user slot is not a device state, and there is no
     * attribute for it to land on.
     */
    async _userCommand(node_id, endpoint_id, cluster_id, command_name, payload) {
        payload = this._applyOctetStrings(cluster_id, command_name, payload);

        log(this.app, 'DEBUG', 'MatterAdapter._userCommand',
            `Sending ${command_name} to ${node_id}/${endpoint_id}/${cluster_id} ` +
            `payload=${JSON.stringify(this._redactSecrets(cluster_id, command_name, payload))}`);

        return await this._deviceCommand(node_id, endpoint_id, cluster_id, command_name, payload);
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
     * Verify that a node is reachable by reading a single lightweight attribute.
     * Uses DataModelRevision (cluster 40, attribute 0) on endpoint 0 — present
     * on every Matter node and readable without any device-specific knowledge.
     *
     * Returns true if the node responds, false on any error or timeout.
     *
     * @param {number} node_id
     * @returns {Promise<boolean>}
     */
    async pingNode(node_id) {
        try {
            // A ping to an OFFLINE node is expected to fail — that is the whole
            // point of the probe.
            await this.sendCommand('read_attribute', {
                node_id: this._wireNodeId(node_id),
                attribute_path: `0/${MatterAdapter.CLUSTER.BASIC_INFO}/0`
            });
            return true;
        } catch {
            // Deliberately silent — see the pingNode contract in
            // ProtocolAdapter: only the caller knows whether a failure is news.
            return false;
        }
    }

    /**
     * Read a single attribute value from a live Matter endpoint.
     */
    async readAttribute(node_id, endpoint_id, cluster_id, attribute_id) {
        try {
            const result = await this.sendCommand('read_attribute', {
                node_id: this._wireNodeId(node_id),
                attribute_path: `${endpoint_id}/${cluster_id}/${attribute_id}`
            });
            // matterjs-server answers keyed by the attribute PATH
            // ({"1/257/17": 10}), not as {value}. Reading only `value` returned
            // null for every attribute, and every caller treats null as "not
            // available" and moves on — so the failure was completely silent.
            // Both shapes are accepted: the path-keyed one is what this server
            // sends, `value` keeps an adapter answering the older shape working.
            if (result && typeof result === 'object' && !('value' in result)) {
                const first = Object.values(result)[0];
                return first === undefined ? null : first;
            }
            return result?.value ?? null;
        } catch (error) {
            // ⚠ AN UNREACHABLE DEVICE IS NOT A FAULT. A read aimed at a node
            // already known to be offline fails by definition — matterjs-server
            // answers "Operation aborted" — so logging it at ERROR reports the
            // outage a second time in the language of a code defect.
            //
            // Graded here rather than by a caller-supplied flag: "was this
            // failure news?" has ONE answer — whether the node was up — and a
            // flag would make every caller restate it. DEBUG follows the closest
            // precedent, DeviceService.processAttributeChange, which demotes the
            // same way for the same reason. A read that fails while the node
            // still reads ONLINE is the real fault and keeps its ERROR.
            const Node = this.Fabric
                ? this.app.DeviceService.getNode(buildId(this.Fabric.fabric_cid, node_id))
                : null;
            log(this.app, Node && !Node.isAvailable() ? 'DEBUG' : 'ERROR', 'MatterAdapter.readAttribute',
                `Failed to read ${node_id}/${endpoint_id}/${cluster_id}/${attribute_id}: ${error.message}`
            );
            return null;
        }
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
     * Fetch all nodes from matterjs-server and return clean node info objects.
     * Also primes _syncCache so getEndpointList() / getClusterList() need no
     * additional server round-trips during the sync walk.
     *
     * @returns {Promise<object[]>} Clean node info objects (see ProtocolAdapter)
     */
    async getNodeList() {
        // Clear stale cache from any previous sync cycle
        this._SYNC_CACHE.clear();

        const Raw_Nodes = await this.sendCommand('get_nodes');

        return Raw_Nodes.map(Raw_Node => this._cacheAndBuildNodeInfo(Raw_Node));
    }

    /**
     * Fetch a single node from matterjs-server and return a clean node info object.
     * Also primes _syncCache for that node so getEndpointList() / getClusterList()
     * need no additional server round-trips during the sync walk.
     *
     * Used by SyncService.syncNode() for incremental single-node sync.
     *
     * @param {number} node_id
     * @returns {Promise<object|null>} Clean node info object, or null if not found.
     */
    async getNodeInfo(node_id) {
        let Raw_Node;
        try {
            // A node removal emits node_updated immediately before node_removed.
            // The node_updated lands us here, but by the time the request
            // reaches matterjs-server the node is already gone and it replies
            // "does not exist". That's the documented not-found case, not a
            // fault — swallow it and return null.
            Raw_Node = await this.sendCommand('get_node', { node_id: this._wireNodeId(node_id) });
        } catch (error) {
            log(this.app, 'INFO', 'MatterAdapter.getNodeInfo',
                `Node ${node_id} no longer present: ${error.message}`);
            return null;
        }

        if (!Raw_Node) return null;

        return this._cacheAndBuildNodeInfo(Raw_Node);
    }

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

    /**
     * Get all server clusters and their attributes for one endpoint.
     * Reads from _syncCache -- must call getNodeList() first.
     *
     * @param {number} node_id
     * @param {number} endpoint_id
     * @returns {Promise<object[]>} Clean cluster info objects (see ProtocolAdapter)
     */
    async getClusterList(node_id, endpoint_id) {
        const Raw_Node = this._SYNC_CACHE.get(node_id);

        if (!Raw_Node) {
            log(this.app, 'WARN', 'MatterAdapter.getClusterList', `Node ${node_id} not in sync cache`);
            return [];
        }

        // ServerList (Descriptor cluster, attr 1) lists cluster IDs implemented
        // as servers on this endpoint.
        const server_list = this._getRawAttr(Raw_Node, endpoint_id,
            MatterAdapter.CLUSTER.DESCRIPTOR,
            MatterAdapter.ATTRIBUTE.DESCRIPTOR.SERVER_LIST
        );

        if (!Array.isArray(server_list)) {
            log(this.app, 'WARN', 'MatterAdapter.getClusterList', `No ServerList for node ${node_id} endpoint ${endpoint_id}`);
            return [];
        }

        const cluster_list = [];
        for (const cluster_id of server_list) {
            // Cluster 5 (Scenes) is obsolete — dropped from the spec and absent
            // from our cluster definitions, but some devices still advertise it.
            if (cluster_id === MatterAdapter.OBSOLETE_SCENES_CLUSTER) continue;

            // ClusterRevision is attribute 65533 on every cluster
            const revision = this._getRawAttr(Raw_Node, endpoint_id, cluster_id,
                MatterAdapter.ATTRIBUTE.UNIVERSAL.CLUSTER_REVISION
            ) ?? null;

            // Collect all raw attribute values for this cluster into a Map.
            // Keys are integer attribute IDs; values are the unmodified wire
            // values from matterjs-server. SyncService.syncClusters() will
            // pass each one through ValueResolver — keeping resolution in the
            // protocol-agnostic layer where it belongs.
            const attributes = new Map();
            const prefix = `${endpoint_id}/${cluster_id}/`;
            if (Raw_Node.attributes) {
                for (const [key, raw_value] of Object.entries(Raw_Node.attributes)) {
                    if (!key.startsWith(prefix)) continue;
                    const attr_id = parseInt(key.split('/')[2]);
                    attributes.set(attr_id, raw_value);
                }
            }

            cluster_list.push({
                cluster_id,
                revision,
                is_server: 1,
                attributes
            });
        }

        return cluster_list;
    }

    // ========================================================================
    // PROTOCOL ADAPTER - RUNTIME INTERFACE
    // ========================================================================

    /**
     * Read current attribute values from a live endpoint.
     * Used by EndpointManager.loadEndpoints() to populate initial state.
     *
     * @param {number}   node_id
     * @param {number}   endpoint_id
     * @param {object[]} Attribute_Mappings  [{ cluster_id, attribute_id, name }, ...]
     * @returns {Promise<object>} attribute name -> current value
     */
    async readEndpointState(node_id, endpoint_id, Attribute_Mappings) {
        const state = {};

        for (const Mapping of Attribute_Mappings) {
            const value = await this.readAttribute(
                node_id, endpoint_id, Mapping.cluster_id, Mapping.attribute_id
            );
            if (value !== null) {
                state[Mapping.name] = value;
            }
        }

        return state;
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

    /**
     * Remove a node from matterjs-server.
     */
    async removeNode(node_id) {
        return await this.sendCommand('remove_node', { node_id });
    }

    // ========================================================================
    // FIRMWARE (Matter OTA)
    // ========================================================================
    // Matter splits OTA across two device types and we sit on both sides of the
    // wire without implementing either ourselves:
    //   · OTA Requestor (type 18, cluster 42) — the DEVICE. It reports progress
    //     through the two attributes read below.
    //   · OTA Provider  (type 20, cluster 41) — serves the images. matterjs-server
    //     hosts one, announces it to every node on the fabric, resolves images
    //     against the Distributed Compliance Ledger and transfers them over BDX.
    //
    // ★ So there is no image hosting, signature checking or BDX in this file, and
    // there must never be: all of it lives in the middleware, which exposes the
    // whole feature as the two commands used below. OTA is ON by default there
    // (`--disable-ota` is the opt-out, which our unit does not pass); if someone
    // does disable it, `check_node_update` answers "OTA is disabled" and that
    // error is shown rather than being turned into a false "up to date".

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
     * matterjs-server hosts the OTA Provider, so firmware genuinely can be
     * updated from here.
     */
    get can_update_firmware() {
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
     * ★ A device that dies partway through is re-announced by matterjs-server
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

    /**
     * Ask the middleware whether a newer image exists for this device.
     *
     * A null RESULT means "nothing newer" and is returned as null. A failure to
     * ask throws — matterjs-server raises for a disabled OTA subsystem, and the
     * request itself can time out. Collapsing those into "up to date" would let
     * a broken lookup read as a patched device.
     */
    async checkFirmwareUpdate(node_id) {
        const Result = await this.sendCommand('check_node_update', {
            node_id: this._wireNodeId(node_id),
        }, { timeout_ms: MatterAdapter.FIRMWARE_TIMEOUT_MS });

        if (!Result || typeof Result.software_version !== 'number') return null;

        return {
            version:           Result.software_version,
            version_string:    Result.software_version_string ?? null,
            release_notes_url: Result.release_notes_url ?? null,
            source:            Result.update_source ?? null,
        };
    }

    /**
     * Start the update. Returns once matterjs-server has ACCEPTED it, which is
     * when the image has been queued and the device told to come and get it —
     * the transfer itself then runs for minutes and ends in a reboot.
     *
     * The middleware refuses here, not silently, when the device is offline or
     * already updating; those errors carry text worth showing and travel up.
     */
    async applyFirmwareUpdate(node_id, version) {
        await this.sendCommand('update_node', {
            node_id:          this._wireNodeId(node_id),
            software_version: version,
        }, { timeout_ms: MatterAdapter.FIRMWARE_TIMEOUT_MS });
        this._stampFirmwareHeard(node_id);
        this._FIRMWARE_ATTEMPTS.delete(Number(node_id));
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
     *   Thread    the last mesh walk, re-keyed onto our devices: every link
     *             with its link quality, and our border router attached to
     *             the server when it runs on it, else under the LAN. A radio that is not one of our devices stays on the
     *             map, named when it is another border router announcing
     *             itself. A Thread device the walk did not place hangs off the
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
        const borderRouterName = BR => [BR.name, BR.network, BR.address].filter(Boolean).join(' · ');

        const id_of = new Map();   // extended address -> map id
        let border_router = null;
        for (const Radio of Mesh?.devices ?? []) {
            const device_cid = Radio.node_cid ? device_of.get(Radio.node_cid) : null;
            const id = device_cid ?? `${this.protocol}.thread.${Radio.id}`;
            id_of.set(Radio.id, id);
            const Announced = Announced_.find(BR => BR.id === Radio.id);
            if (device_cid) devices[device_cid] = { role: Radio.role, sleepy: Radio.sleepy };
            // Our border router is equipment; any other radio is a device on
            // the mesh that is not ours, filtered with Thread like ours are —
            // another hub's border router named as it announces itself.
            else if (Radio.role === 'border_router') nodes.push({ id, role: Radio.role, online: Radio.answered, detail: Mesh.network });
            else if (Announced) nodes.push({ id, role: 'border_router', name: borderRouterName(Announced), online: Radio.answered, infra: false, connection: 'thread' });
            else nodes.push({ id, role: Radio.role, sleepy: Radio.sleepy, online: Radio.answered, infra: false, connection: 'thread' });
            if (Radio.role === 'border_router') border_router = id;
        }
        for (const Link of Mesh?.links ?? []) {
            links.push({
                ...Link,
                from:     id_of.get(Link.from),
                to:       id_of.get(Link.to),
                radio:    'Thread',
                measured: Link.rssi != null,
                readings: (Link.readings ?? []).map(R => ({ ...R, heard_by: id_of.get(R.heard_by) ?? R.heard_by })),
            });
        }

        // No walk yet: the Thread devices still need somewhere to hang.
        const thread_parent = () => {
            if (border_router) return border_router;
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
                    ? { id, role: 'border_router', name: borderRouterName(Announced), online: true }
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

        // Our border router runs on this machine (the radio plugged into it)
        // or is another box reached over the LAN.
        if (border_router) {
            links.push(this._BorderRouter.is_local
                ? { from: 'server', to: border_router, kind: 'attached' }
                : { from: 'lan',    to: border_router, kind: 'ip' });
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

    // Every node as it is now, not as of the last sync.
    async _freshRawNodes() {
        return this.sendCommand('get_nodes');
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
    // ★ THE SELECTED NETWORK IS matterjs-server's STORED CREDENTIAL. It is what
    // a device paired over Bluetooth is put on, so it is the house's network
    // by definition, and `get_all_credentials` reads it back by name and id
    // without the key. No second copy is kept here.
    //
    // ★ OUR BORDER ROUTER FOLLOWS THE SELECTION (chooseNetwork). Left on the old
    // network it would go on running a mesh the app now calls another one.
    //
    // ★ "OWN" AND "SELECTED" ARE DIFFERENT QUESTIONS, both answered by networkOf.
    // The map draws where a device physically is — under our border router or
    // another one — so it asks `own`. The badge asks whether it is where it
    // belongs, `selected`. They differ only while our border router is
    // switching, or when this server runs no border router at all.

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
    // A network switch waits twice the longest child timeout (a child may
    // check in that late, once), and never less than this.
    static NETWORK_SWITCH_MIN_MS    = 5 * 60_000;
    // ...or this, when anything is left to follow by itself: a device of some
    // other controller's, or one of ours that could not go first. Measured
    // 2026-11-02: at 8 minutes the one router followed and both sleepy devices
    // did not, so a generous wait is a better chance rather than a promise.
    static NETWORK_SWITCH_SHARED_MS = 60 * 60_000;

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

    async _refreshThreadSelection() {
        try {
            const Credentials = await this.sendCommand('get_all_credentials');
            const Default = (Credentials?.thread ?? []).find(C => C.id === 'default');
            this._threadSelection = Default?.extPanId
                ? { network_id: Default.extPanId.toLowerCase(), network: Default.networkName ?? null }
                : null;
        } catch (err) {
            log(this.app, 'WARN', 'Matter', `Could not read the stored Thread network: ${err.message}`);
        }
    }

    /**
     * The network this server has chosen, else the one its own border router
     * runs (a fresh install that never chose), else null.
     *
     * @returns {{network_id: string, network: string|null}|null}
     */
    selectedNetwork() {
        if (this._threadSelection) return this._threadSelection;
        const Mesh = this.app.DeviceService.getLastMesh(this.protocol);
        return Mesh?.network_id ? { network_id: Mesh.network_id, network: Mesh.network ?? null } : null;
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
        const Raw_Node = this._SYNC_CACHE.get(Number(node_id));
        if (!this._threadInterface(Raw_Node)) return null;

        const network_id = this._joinedNetworkId(this._getRawAttr(Raw_Node, 0,
            MatterAdapter.CLUSTER.NETWORK_COMMISSIONING, MatterAdapter.ATTRIBUTE.NETWORK_COMMISSIONING.NETWORKS));
        if (!network_id) return null;

        const name = this._getRawAttr(Raw_Node, 0,
            MatterAdapter.CLUSTER.THREAD_DIAGNOSTICS, MatterAdapter.ATTRIBUTE.THREAD_DIAGNOSTICS.NETWORK_NAME);
        const own_id      = this.app.DeviceService.getLastMesh(this.protocol)?.network_id ?? null;
        const selected_id = this.selectedNetwork()?.network_id ?? null;
        return {
            network_id,
            network:  typeof name === 'string' && name !== '' ? name : null,
            own:      own_id      ? network_id === own_id      : null,
            selected: selected_id ? network_id === selected_id : null,
            moving:   this._MOVING.has(Number(node_id)) || !!this._Joining?.Node_Ids.has(Number(node_id)),
        };
    }

    // The connected network's id in a NetworkCommissioning Networks list, as
    // bare lower-case hex, or null.
    _joinedNetworkId(Networks_) {
        const Joined = (Array.isArray(Networks_) ? Networks_ : []).find(N => (N?.[1] ?? N?.connected) === true);
        const raw = Joined?.[0] ?? Joined?.networkId;
        return typeof raw === 'string' && raw !== '' ? this._bytesOf(raw).toString('hex') : null;
    }

    // What our own border router runs and is switching to, or nulls with the
    // reason when this server has none (or it does not answer).
    async _ownBorderRouter() {
        try {
            const hex = await this._BorderRouter.readActiveDataset();
            return {
                hex,
                Network:   hex ? ThreadBorderRouter.summarizeDataset(hex) : null,
                switching: await this._BorderRouter.pendingSwitch(),
                error:     null,
            };
        } catch (err) {
            return { hex: null, Network: null, switching: null, error: err.message };
        }
    }

    /**
     * Every Thread network this server can see, for the Thread card:
     *   selected        { network_id, network } this server has chosen, or null
     *   border_router   { network_id, network } our own runs, or null
     *   border_router_error  why there is none to read, or null
     *   switching       { network_id, network, at } our border router is about to move to
     *   joining         the move in progress or stopped (chooseNetwork), or null:
     *                   { network, status: 'moving'|'failed', total, done,
     *                     current_cid, failed_cid, error }
     *   networks       [{ network_id, network, selected, own, border_routers:
     *                    [{ name, address, here }] }] — selected first, then ours
     *   elsewhere       [{ node_cid, network_id, network }] our devices not on the
     *                   selected network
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
        for (const BR of await this._BorderRouter.browseBorderRouters()) {
            entry(BR.network_id, BR.network).border_routers.push({
                name: BR.name, address: BR.address, here: here_id != null && BR.id === here_id,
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

        const rank = N => (N.selected ? 0 : N.own ? 1 : 2);
        return {
            technology:          'Thread',
            selected:            Selected,
            border_router:       Own.Network ? { network_id: Own.Network.network_id, network: Own.Network.network } : null,
            border_router_error: Own.error,
            switching:           Own.switching,
            joining:             this._Joining ? {
                network:     this._Joining.network ?? this._Joining.network_id,
                status:      this._Joining.status,
                total:       this._Joining.total,
                done:        this._Joining.done,
                current_cid: this._Joining.current_cid,
                failed_cid:  this._Joining.failed_cid,
                error:       this._Joining.error,
            } : null,
            networks:            [...By_Id.values()].sort((a, b) =>
                                     rank(a) - rank(b) || String(a.network).localeCompare(String(b.network))),
            elsewhere,
        };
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
     * Make a network this server's: the one new devices are paired onto, and
     * the one our own border router runs. `own` takes our border router's own
     * credentials; else `credentials` is another network's, pasted.
     *
     * When our border router runs a different network, it has to switch.
     *
     * ★★ OUR DEVICES GO FIRST, AND THE BORDER ROUTER GOES LAST. A Pending
     * Dataset asks every device on the network to follow by itself, and one that
     * does not is stranded: the new network has a different key, so it can never
     * rejoin. On 2026-11-02 the router followed and both sleepy devices did not,
     * while the same device moved by moveNodeNetwork landed 2 times out of 2. So
     * each of our devices is moved the tested way, one at a time, and checked.
     *
     * ★ A DEVICE THAT CANNOT MOVE STOPS IT THERE. The fail-safe puts that device
     * back, the border router and the selection stay as they were, and anything
     * already moved keeps working through the target's border router. Joining
     * again carries on, since a device already there is no longer in the plan. A
     * restart leaves the same state, which is why nothing about this is stored.
     *
     * The Pending Dataset then matters only for what could not go first: other
     * controllers' devices, ours that are offline, and all of ours when no border
     * router for the target is heard, since a device moved there would find
     * nothing to attach to. The confirm names them as at risk.
     *
     * Moves take about 2 minutes each, so the work runs on after this returns:
     * getNetworks reports `joining`. A walk that fails refuses the switch, since
     * the plan and the delay both rest on it. `dry_run` answers the same question
     * without acting, for the confirm dialog.
     *
     * @returns {Promise<{network_id: string, network: string|null,
     *   moving: {first: string[], left_behind: string[], others: number,
     *            target_heard: boolean, delay_ms: number}|null}>}
     *   first and left_behind are node_cids
     */
    async chooseNetwork({ credentials = null, own = false, dry_run = false } = {}) {
        this._refuseWhileJoining();
        const Own = await this._ownBorderRouter();
        const hex = own ? Own.hex : String(credentials ?? '').replace(/\s+/g, '').toUpperCase();
        const Target = hex ? ThreadBorderRouter.summarizeDataset(hex) : null;
        if (!Target) {
            throw new Error(own
                ? 'This server\'s border router is not running a Thread network'
                : 'Those are not Thread network credentials — copy them again from the app that runs that border router');
        }

        let Plan = null;
        if (Own.Network && Own.Network.network_id !== Target.network_id) {
            if (Own.switching) {
                throw new Error(`This border router is already switching to ${Own.switching.network ?? 'another network'} — wait for it to finish`);
            }
            Plan = await this._planSwitch(Own, Target);
        }

        if (!dry_run) {
            this._refuseWhileJoining();
            this._Joining = null;
            if (Plan) {
                this._join(hex, Target, Plan);
            } else {
                await this._selectNetwork(hex, Target);
            }
        }
        return {
            network_id: Target.network_id,
            network:    Target.network,
            moving:     Plan && {
                first:        Plan.First_.map(Device => Device.node_cid),
                left_behind:  Plan.Left_Behind_,
                others:       Plan.others,
                target_heard: Plan.target_heard,
                delay_ms:     Plan.delay_ms,
            },
        };
    }

    _refuseWhileJoining() {
        if (this._Joining?.status === 'moving') {
            throw new Error(`Devices are moving to ${this._Joining.network ?? 'another network'} — wait for that to finish`);
        }
    }

    async _selectNetwork(hex, Target) {
        await this.sendCommand('set_thread_dataset', { dataset: hex });
        await this._refreshThreadSelection();
        log(this.app, 'INFO', 'Matter', `Thread network chosen: ${Target.network ?? Target.network_id}`);
    }

    // What switching our border router onto Target would do. A device of ours
    // goes first if it is available and a router for the target is heard. Sleepy
    // devices and other end devices go before routers, so the old network keeps
    // its paths for as long as anything still needs them.
    async _planSwitch(Own, Target) {
        const Mesh = await this.app.DeviceService.walkMesh(this.protocol);
        const Radios = new Map(Mesh.devices.filter(D => D.node_cid).map(D => [D.node_cid, D]));
        const target_heard = (Mesh.border_routers ?? []).some(BR => BR.network_id === Target.network_id);

        const First_ = [], Left_Behind_ = [];
        for (const Node of Object.values(this.app.DeviceService.getAllNodes() ?? {})) {
            if (Node.protocol !== this.protocol) continue;
            const Radio = Radios.get(Node.node_cid);
            // The walk is live, but a sleepy child can be missing from it for a
            // moment, so the network the node itself reported counts too.
            if (!Radio && this.networkOf(Node.node_id)?.network_id !== Own.Network.network_id) continue;

            if (target_heard && Node.isAvailable()) {
                First_.push({ id: Number(Node.node_id), node_cid: Node.node_cid, router: Radio?.role === 'router' });
            } else {
                Left_Behind_.push(Node.node_cid);
            }
        }
        First_.sort((a, b) => a.router - b.router);

        return {
            First_, Left_Behind_, target_heard,
            others:   Mesh.devices.filter(D => D.role !== 'border_router' && !D.node_cid).length,
            delay_ms: this._switchDelay(Mesh, First_, Left_Behind_),
        };
    }

    // How long the border router waits to switch, given who has gone first. A
    // moved child can linger in its old parent's table until it times out, so
    // the devices that went first never count as still following.
    _switchDelay(Mesh, First_, Left_Behind_) {
        const Moved = new Set(First_.map(Device => Device.node_cid));
        const Following_ = Mesh.devices.filter(D => D.role !== 'border_router' && !Moved.has(D.node_cid));
        const longest_s = Math.max(0, ...Following_.map(D => D.timeout_s ?? 0));
        const floor_ms  = Following_.length > 0 || Left_Behind_.length > 0
            ? MatterAdapter.NETWORK_SWITCH_SHARED_MS
            : MatterAdapter.NETWORK_SWITCH_MIN_MS;
        return Math.max(floor_ms, longest_s * 2000);
    }

    // Runs on after chooseNetwork has returned, so it reports through _Joining
    // and never rejects. Set before the first await, so a second request is
    // refused from here on.
    async _join(hex, Target, Plan) {
        const Job = this._Joining = {
            network_id: Target.network_id,
            network:    Target.network,
            status:     'moving',
            total:      Plan.First_.length,
            done:       0,
            current_cid: null,
            failed_cid:  null,
            error:       null,
            Node_Ids:    new Set(Plan.First_.map(Device => Device.id)),
        };
        try {
            for (const Device of Plan.First_) {
                Job.current_cid = Device.node_cid;
                this._MOVING.add(Device.id);
                try {
                    await this._moveNode(Device.id, hex, Target);
                } finally {
                    this._MOVING.delete(Device.id);
                }
                Job.done++;
            }
            Job.current_cid = null;

            // Fresh: who is left is what the wait is for.
            const Mesh = await this.app.DeviceService.walkMesh(this.protocol);
            const delay_ms = this._switchDelay(Mesh, Plan.First_, Plan.Left_Behind_);
            await this._BorderRouter.schedulePending(hex, delay_ms);
            await this._selectNetwork(hex, Target);
            log(this.app, 'INFO', 'Matter', `Moved ${Job.done} device(s) to ${Target.network ?? Target.network_id}; ` +
                `border router switching in ${Math.round(delay_ms / 60_000)} minutes`);
            this._Joining = null;
        } catch (err) {
            Job.status     = 'failed';
            Job.failed_cid = Job.current_cid;
            Job.current_cid = null;
            Job.error      = err.message;
            Job.Node_Ids   = new Set();
            log(this.app, 'WARN', 'Matter', `Joining Thread network ${Target.network ?? Target.network_id} stopped ` +
                `after ${Job.done} of ${Job.total} device(s), border router not switched: ${err.message}`);
        }
    }

    /**
     * Move one device onto the selected network without a factory reset — the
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
     * Only onto the network our own border router runs: that is the one whose
     * credentials this server holds (matterjs-server returns its stored copy
     * without the key), and the one a moved device is reached through.
     *
     * @param {string|number} node_id
     * @returns {Promise<{network_id: string, network: string|null}>}
     */
    async moveNodeNetwork(node_id) {
        const id = Number(node_id);
        if (this._MOVING.has(id)) throw new Error('This device is already being moved');
        this._refuseWhileJoining();

        const Selected = this.selectedNetwork();
        const Own      = await this._ownBorderRouter();
        if (!Own.Network || Own.Network.network_id !== Selected?.network_id) {
            throw new Error('A device can be moved only onto the Thread network this server\'s own border router runs');
        }
        if (Own.switching) {
            throw new Error('The border router is switching networks — wait for it to finish, then move devices left behind');
        }

        // Moving one back is how a stopped join is undone, so its report ends here.
        this._Joining = null;
        this._MOVING.add(id);
        try {
            return await this._moveNode(id, Own.hex, Own.Network);
        } finally {
            this._MOVING.delete(id);
        }
    }

    async _moveNode(id, target_hex, Target) {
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

            log(this.app, 'INFO', 'Matter', `Moving ${label} from Thread network ${from} to ${Target.network ?? Target.network_id}`);
            const armed_at = Date.now();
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

            const deadline = armed_at + expiry_s * 1000 - MatterAdapter.NETWORK_MOVE_MARGIN_MS;
            let now = null;
            while (Date.now() < deadline) {
                try { now = await joined(); break; }
                catch { await new Promise(resolve => setTimeout(resolve, MatterAdapter.NETWORK_RETRY_MS)); }
            }
            const back_in = Math.max(0, Math.ceil((armed_at + expiry_s * 1000 - Date.now()) / 60_000));
            if (now !== Target.network_id) {
                if (now) await disarm();
                throw new Error(`The device did not come back on the new network. It returns to its old one by itself within ${back_in} minute${back_in === 1 ? '' : 's'}.`);
            }

            refused(await invoke(MatterAdapter.CLUSTER.GENERAL_COMMISSIONING, 'CommissioningComplete', {}), 'to finish the move');
            if (await joined() !== Target.network_id) {
                throw new Error('The device did not stay on the new network');
            }
            log(this.app, 'INFO', 'Matter', `Moved ${label} to Thread network ${Target.network ?? Target.network_id}`);
        }

        // The sync cache carries the network the badge reads; refresh it now
        // rather than at the next sync.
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
                    : parseFloat((this.constructor.MIRED_SCALE / raw_value).toFixed(precision));
                return { new_value, display_name: `${new_value}K` };
            }

            case 'epoch': {
                // Matter epoch is seconds since 2000-01-01, not Unix epoch (1970-01-01).
                // Offset between the two: 946684800 seconds.
                const MATTER_EPOCH_OFFSET_S = 946684800;
                const unix_ms = (raw_value + MATTER_EPOCH_OFFSET_S) * 1000;
                const new_value = new Date(unix_ms).toISOString();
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
     * Read an attribute from a raw node's flat attribute map using
     * numeric cluster and attribute IDs.
     * Constructs the "endpoint/cluster/attribute" path internally.
     */
    _getRawAttr(Raw_Node, endpoint_id, cluster_id, attribute_id) {
        return Raw_Node?.attributes?.[`${endpoint_id}/${cluster_id}/${attribute_id}`] ?? null;
    }

    // Octet strings arrive base64 on this wire, never as hex.
    _bytesOf(raw) {
        return Buffer.from(raw, 'base64');
    }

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
     * measured across this house it worked on 10 of 11 nodes and failed on the
     * 11th, a Thread node using an RFC 7217 stable-privacy IID. The failure is
     * the bad kind — it yields a wrong-but-plausible address rather than
     * nothing. The attribute is the only route that cannot quietly lie.
     *
     * ★ WHY NOT THE DAC. The attestation certificate is genuinely per-unit, but
     * its subject carries only VendorID and ProductID, and matterjs-server does
     * not surface it after commissioning — reaching it would mean patching a
     * dependency we deliberately peg to a tested version.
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
     * @param {object} Raw_Node - Raw node object from matterjs-server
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

    // Returns the cached server_info — seeded at connect() and kept fresh by the
    // server_info_updated event. Never makes a round-trip, so status/config reads
    // can't hang when matterjs-server is unresponsive. null until first connect.
    getServerInfo() {
        return this._serverInfo;
    }

    async setWifiCredentials(ssid, password) {
        return await this.sendCommand('set_wifi_credentials', {
            ssid,
            credentials: password
        });
    }

    // The matterjs-server deployment paths a client needs to render one-time BLE
    // setup instructions (env transport carries only code+message, so the paths
    // travel with the info read, not the error).
    async getBluetoothSetupInfo() {
        return { envFile: await this._envFilePath(), service: _MATTERJS_SERVICE };
    }

    /**
     * Where matterjs-server actually reads BLUETOOTH_ADAPTER from — ASKED OF THE
     * UNIT, never computed from this file's location.
     *
     * ★★ This is the bug that broke BLE commissioning on every released install.
     * The path was `path.resolve(__dirname, '../../..', 'matter_data', ...)`,
     * i.e. the repo root — which on a release install is `<prefix>/current`, a
     * symlink into `releases/<version>/`. The unit declares
     * `EnvironmentFile=-<prefix>/matter_data/matterjs.env`. Different
     * directories, so the picker wrote a file nothing would ever read, the `-`
     * prefix made systemd tolerate the missing one in silence, and the
     * middleware started with no adapter forever.
     *
     * It was invisible in development because there the repo root IS the prefix.
     * A path derived from source layout can only be right when the source layout
     * happens to match the deployment layout — so ask the thing that reads it.
     *
     * ⚠ `systemctl show` and not a grep of the unit file: it is systemd's own
     * parse, so drop-ins and overrides are already folded in. Values come back
     * as `/path/to/file (ignore_errors=yes)`.
     *
     * Returns null when no unit declares one — which is exactly `env_wired:
     * false`, the NOT_WIRED gap, and a SETUP_REQUIRED from the picker. Guessing
     * a fallback path here would resurrect the original bug in a new place.
     */
    async _envFilePath() {
        return parseEnvironmentFiles(await unitProperty(_MATTERJS_UNIT, 'EnvironmentFiles'));
    }

    /**
     * The commissioning facts only this adapter can see, for HealthMonitor to
     * resolve through shared/CommissionReadiness.js. Every field is
     * true | false | null, and null means "could not determine" — never "bad".
     *
     * ★ `can_scan` is the one that matters and the one nothing else reports.
     * matter.js opens RAW HCI SOCKETS, which the kernel gates behind
     * CAP_NET_RAW. matterjs-server runs unprivileged, so without the capability
     * the scan returns EMPTY — no error, no log line — and commissioning fails
     * with "No commissionable device was discovered", which reads like a device
     * fault. `bluetooth_enabled: true` from the middleware does not contradict
     * this: it only means an adapter id was accepted, not that it can be used.
     *
     * ⚠ Capabilities live on the REAL file, so the ExecStart binary is resolved
     * before it is read — getcap on a symlink reports nothing and would look
     * exactly like a missing capability.
     *
     * Lives here, not in HealthMonitor, because every one of these is a
     * matterjs-server DEPLOYMENT detail (its unit, its env file, its node
     * binary) and those must not leak out of the Matter adapter. Same reason
     * border_router delegates here for the OTBR service.
     */
    async getCommissionFacts() {
        const Facts = {
            can_scan:           null,
            env_wired:          null,
            adapter_chosen:     null,
            adapter_present:    null,
            middleware_ble:     null,
            wifi_credentials:   null,
            thread_credentials: null,
        };

        // What the middleware actually ended up with — the observed end state of
        // the whole configuration chain, and the only fact that proves BLE runs.
        // The same read carries the network credentials a commissioned device is
        // handed: BLE gets us to the device, these are what it joins afterwards,
        // and with neither stored the pairing dies at that step.
        // ⚠ getServerInfo() is a SYNCHRONOUS cached read, not a round-trip. It
        // was called here as a promise (`.catch(() => null)`), which threw
        // TypeError on every cycle — the whole method rejected before it read a
        // single fact, and HealthMonitor's catch turned that into "no facts at
        // all". Bluetooth then went red with NOTHING to explain it, on a box
        // where commissioning worked fine.
        const Info = this.getServerInfo();
        if (Info) {
            Facts.middleware_ble     = !!Info.bluetooth_enabled;
            Facts.wifi_credentials   = !!Info.wifi_credentials_set;
            Facts.thread_credentials = !!Info.thread_credentials_set;
        }

        // Does the unit pull in the env file the picker writes? Without this the
        // in-app adapter choice has nowhere to land.
        const env_file  = await this._envFilePath();
        Facts.env_wired = env_file !== null;

        // Has an adapter ever been chosen? The file only exists once one has.
        // ⚠ Probed at the UNIT'S path. Probing a source-relative path is what
        // made this read `true` on a box where nothing had ever been applied:
        // it found the file the picker had just written somewhere harmless, so
        // NO_ADAPTER never fired and the fault fell through to the catch-all
        // MIDDLEWARE_OFF — a gap with no fix attached.
        Facts.adapter_chosen = env_file !== null
            && await fsp.access(env_file).then(() => true).catch(() => false);

        // Can the middleware's node actually open a raw HCI socket?
        Facts.can_scan = await this._nodeCanScanBle();

        // ★ Is the radio we told it to use the one that was CHOSEN, and still
        // on this host? A USB dongle chosen and later unplugged leaves the env
        // file naming a radio that no longer exists, and the middleware goes on
        // reporting BLE enabled about it — the false green this whole area
        // exists to prevent. The env file says what the middleware was started
        // with; the choice (an address, config.json) says which radio that
        // number has to be. A number that now belongs to the OTHER radio is
        // false too — BluetoothChoice re-points it on the next health check.
        const in_use_id = await this._configuredAdapterId(env_file);
        const adapters  = await listAdapters();
        const { Adapter_ } = resolveAdapterChoice(this.app.config?.bluetooth_adapter ?? null, in_use_id, adapters);
        Facts.adapter_present = adapters === null || in_use_id === null
            ? null
            : Adapter_?.hci_id === in_use_id;

        return Facts;
    }

    /**
     * The hci id the middleware was actually started with, read back out of the
     * env file, or null if there isn't one.
     *
     * ⚠ Read from the ENV FILE, not config.json. config.json records what the
     * user picked; the env file is what the unit hands the process. When those
     * two disagree — which is precisely the bug that broke every released
     * install — the env file is the one describing reality.
     */
    async _configuredAdapterId(env_file) {
        if (!env_file) return null;
        try {
            const content = await fsp.readFile(env_file, 'utf8');
            const value   = content.match(/^BLUETOOTH_ADAPTER=(\d+)\s*$/m)?.[1];
            return value === undefined ? null : parseInt(value, 10);
        } catch {
            return null;   // no file yet, or unreadable
        }
    }

    // Can the RUNNING middleware process actually open a raw HCI socket?
    //
    // ⚠ Read from /proc/<pid>/status CapEff, NOT `getcap` on the binary, and the
    // difference is load-bearing twice over:
    //
    //   • getcap lives in libcap2-bin, which is not guaranteed to be installed.
    //     A missing getcap returned null, null meant "cannot determine", and
    //     "cannot determine" rode on the middleware's own BLE flag — so a host
    //     where setcap had never run reported Bluetooth UP while discovery found
    //     nothing. That is the exact deception this whole area exists to remove,
    //     and it had been reintroduced here. /proc is always present on Linux.
    //
    //   • The binary's file capabilities are an INFERENCE about the process. The
    //     effective set is the process itself, so this is also correct when the
    //     capability arrives some other way — running as root, systemd's
    //     AmbientCapabilities, or a container's granted set. Asking the file
    //     would call all three of those a missing capability.
    //
    // Still true/false/null: null only when there is genuinely nothing to read
    // (no systemctl, unit not running, unreadable /proc), never as a verdict.
    async _nodeCanScanBle() {
        try {
            // 0 / unreadable = the unit isn't running. Nothing to measure, and
            // its capability is not what is wrong — the middleware being down
            // is, and that is reported by `middleware_ble` instead.
            const pid = parseMainPid(await unitProperty(_MATTERJS_UNIT, 'MainPID'));
            if (pid === null) return null;

            const status = await fsp.readFile(`/proc/${pid}/status`, 'utf8');
            const hex    = status.match(/^CapEff:\s*([0-9a-f]+)/mi)?.[1];
            if (!hex) return null;

            return (BigInt('0x' + hex) & (1n << BigInt(_CAP_NET_RAW))) !== 0n;
        } catch {
            return null;   // no systemctl, no /proc entry, unreadable status
        }
    }

    // Stage the host's chosen Bluetooth adapter for matterjs-server — the sole
    // BLE consumer today (BluetoothChoice owns persisting the choice). Writes the
    // env file the unit reads at startup; the restart to pick it up is a separate
    // step so the caller can persist between staging and restart. Throws
    // 'SETUP_REQUIRED' if the unit doesn't pull in the env file.
    //
    // Returns whether the number CHANGED, so a check that finds everything as
    // it was does not restart the middleware for nothing.
    async prepareBluetoothAdapter(hci_id) {
        // ★ The same path getCommissionFacts() probes and the unit actually
        // reads — one question, asked once, so the writer and the reader cannot
        // disagree about where the answer goes.
        const env_file = await this._envFilePath();
        if (env_file === null) {
            const err = new Error('SETUP_REQUIRED');
            err.code = 'SETUP_REQUIRED';
            throw err;
        }
        if (await this._configuredAdapterId(env_file) === hci_id) return false;
        await this._setEnvKey(env_file, 'BLUETOOTH_ADAPTER', hci_id);
        return true;
    }

    // The hci number matterjs-server was started with, or null when none is set.
    async bluetoothAdapterInUse() {
        return this._configuredAdapterId(await this._envFilePath());
    }

    /**
     * Set one key in matterjs-server's env file, leaving every other key alone.
     *
     * ★★ THIS USED TO BE A WHOLE-FILE WRITE, and the file has a second writer:
     * the installer, which puts PRIMARY_INTERFACE there (deploy/_lib.sh,
     * set_matterjs_env). Rewriting the file to set BLUETOOTH_ADAPTER deleted it,
     * matterjs-server restarted without it, and every Wi-Fi Matter device went
     * back to timing out on link-local addresses scoped to the wrong interface.
     * Nothing reported a lost setting — picking a Bluetooth adapter simply made
     * unrelated devices start dropping offline hours later.
     *
     * The key is always a literal from this file, never user input, so building
     * the pattern from it is safe.
     */
    async _setEnvKey(env_file, key, value) {
        let content = '';
        try {
            content = await fsp.readFile(env_file, 'utf8');
        } catch {
            // No file yet — the first write creates it.
        }

        const line    = `${key}=${value}`;
        const key_re  = new RegExp(`^${key}=.*$`, 'm');
        const trailed = content && !content.endsWith('\n') ? `${content}\n` : content;

        const merged = key_re.test(content)
            ? content.replace(key_re, line)
            : `${trailed}${line}\n`;

        await fsp.mkdir(path.dirname(env_file), { recursive: true });
        await fsp.writeFile(env_file, merged, 'utf8');
    }

    // The privileged commands THIS adapter runs, for the one sudoers rule the
    // installer writes and the config page displays. Declared here, not in the
    // host layer, because 'matterjs-server' is a Matter deployment detail —
    // Host.sudoersRule() takes these as `extra` precisely so it never has to
    // know a protocol's unit name.
    sudoCommands() {
        return [_MATTERJS_RESTART, _MATTERJS_STOP, _MATTERJS_START];
    }

    /**
     * matter_data, held still for a bootable backup. See
     * ProtocolAdapter.backupSettle.
     *
     * ★★ The directory is ASKED OF THE UNIT (`--storage-path` in ExecStart),
     * never derived from this file's location — the same lesson as
     * _envFilePath: on a release install the repo-relative guess points at a
     * directory matterjs-server never reads. No answer means no backup, with
     * the reason, rather than a plausible guess.
     *
     * The lock files are excluded because matter.js checks them by PID: a copy
     * booted with them in place can find that PID reused by an unrelated
     * process and refuse to start, so Matter never comes up on the restored
     * system.
     */
    async backupSettle() {
        const storage = parseExecArg(await unitProperty(_MATTERJS_UNIT, 'ExecStart'), '--storage-path');
        if (!storage || !path.isAbsolute(storage)) {
            const err = new Error(`Could not read matterjs-server's storage directory from ${_MATTERJS_UNIT}`);
            err.code  = 'BACKUP_SETTLE_UNKNOWN';
            throw err;
        }
        return {
            paths:   [storage],
            exclude: ['matter.lock', 'matter.pid'],
            quiesce: () => this.app.Host.runPrivileged(_MATTERJS_STOP, _MATTERJS_NO_TIME_LIMIT),
            resume:  () => this.app.Host.runPrivileged(_MATTERJS_START, _MATTERJS_NO_TIME_LIMIT),
        };
    }

    // Restart matterjs-server so it re-reads its env (e.g. after a BLE-adapter
    // change). Throws 'PERMISSION_DENIED' if sudo refuses, so the client can
    // surface the one-time sudoers rule; any other failure is the restart's own.
    async restartServer() {
        await this.app.Host.runPrivileged(_MATTERJS_RESTART, _MATTERJS_NO_TIME_LIMIT);
    }

    async commissionWithCode(setup_code) {
        return this._commissionOnce(`code:${setup_code}`, 'MatterAdapter.commissionWithCode',
            `Commissioning with code: ${setup_code}`,
            () => this.sendCommand('commission_with_code', { code: setup_code },
                { timeout_ms: this.constructor.COMMISSION_TIMEOUT_MS }));
    }

    /**
     * Run one commission per device, however many times it is asked for.
     *
     * ★ A SECOND REQUEST JOINS THE FIRST. A phone that reconnects mid-pairing
     * loses the reply to its request, and a person who sees nothing happen taps
     * again — on 2026-09-27 four overlapping commissions for one lock were sent
     * to matterjs-server, each pairing the same device while the others did.
     * Joining hands every caller the one answer instead.
     *
     * ★ matterjs-server's REPLY IS THE ANSWER, and it is waited for. The only
     * limit is COMMISSION_TIMEOUT_MS, a safety cap for the one way it can fail to
     * reply at all (see there); reaching it is COMMISSION_UNFINISHED, not a
     * pairing that was refused.
     *
     * @param {string}   key    identifies the device being paired
     * @param {string}   where  log function name
     * @param {string}   what   log message for a NEW attempt
     * @param {Function} run    () => Promise — the actual middleware request
     * @returns {Promise<object>} the middleware's result
     */
    _commissionOnce(key, where, what, run) {
        const running = this._COMMISSIONS.get(key);
        if (running) {
            log(this.app, 'INFO', where, 'Already pairing this device — joining the attempt in progress');
            return running;
        }
        log(this.app, 'INFO', where, what);
        const attempt = run()
            .catch((error) => {
                if (error?.code !== 'REQUEST_TIMEOUT') throw error;
                const unfinished = new Error(
                    `Pairing did not finish within ${COMMISSION_TIMEOUT_MS / 60000} minutes`);
                unfinished.code = ERRORS.COMMISSION_UNFINISHED;
                throw unfinished;
            })
            .finally(() => this._COMMISSIONS.delete(key));
        this._COMMISSIONS.set(key, attempt);
        return attempt;
    }

    /**
     * Targeted commission of a device already surfaced by discovery. The passcode
     * (the SPAKE2+ secret) still comes from the user — discovery can never remove
     * it. What discovery adds is TARGETING PRECISION: we supply the 12-bit long
     * discriminator from the advertisement so the intended unit is paired even
     * when several same-model devices are in pairing mode at once (a typed
     * 11-digit manual code carries only a 4-bit short discriminator — 16 values).
     *
     * `protocol_ref` is the opaque Matter blob that discoverCommissionable()
     * stashed on the discovery entry; only this file reads it, keeping
     * long_discriminator out of the agnostic manager, commands, and client.
     *
     * @param {object} protocol_ref  { long_discriminator, ... }
     * @param {{ passcode:number }} opts  8-digit setup PIN as a number
     */
    async commissionDiscovered(protocol_ref, { passcode, setup_code }) {
        // This middleware takes a typed code only as an untargeted pairing.
        if (setup_code) return this.commissionWithCode(setup_code);

        const long_discriminator = protocol_ref?.long_discriminator;
        // filter_type 2 = long discriminator (matterjs-server
        // #handleCommissionOnNetwork). If we somehow lack the discriminator,
        // omit the filter so the middleware falls back to "any commissionable".
        const args = { setup_pin_code: passcode };
        if (Number.isInteger(long_discriminator)) {
            args.filter_type = 2;
            args.filter      = long_discriminator;
        }
        return this._commissionOnce(`disc:${long_discriminator ?? '?'}:${passcode}`,
            'MatterAdapter.commissionDiscovered',
            `Commissioning discovered device (D=${long_discriminator ?? '?'})`,
            () => this.sendCommand('commission_on_network', args,
                { timeout_ms: this.constructor.COMMISSION_TIMEOUT_MS }));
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
     * Upstream note: matterjs-server's discover_commissionable_nodes is mDNS
     * only ({ onIpNetwork: true }) and returns at most one device per call.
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

        // Suppress stale adverts of devices ALREADY in our fabric. matterjs-server's
        // chip cache keeps returning a device we just paired as commissionable
        // (constraint #2), so filter any advert whose IP matches a fabric node's IP —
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
        if (Fresh.length === 0) return [];

        const Vendor_Names = await this._getVendorNames();

        return Fresh.map((Raw) => {
            // Wire fields are snake_case over the WS — VERIFIED against a live
            // discover_commissionable_nodes response. (The matterjs-server handler
            // builds a camelCase object internally, but the WS layer serializes it
            // to snake_case before sending, matching the python-matter-server API.
            // Ground on the wire, not the handler's return type.)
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
                    short_discriminator: Number.isInteger(Raw.long_discriminator) ? (Raw.long_discriminator >> 8) & 0x0f : null,
                    vendor_id,
                    product_id,
                    addresses:           Array.isArray(Raw.addresses) ? Raw.addresses : [],
                    port:                Raw.port ?? 0,
                },
            };
        });
    }

    async _scanCommissionable() {
        return this.sendCommand('discover_commissionable_nodes', {});
    }

    // Lazily fetch and cache the vendor-id → name map. Vendor ids are static, so
    // one fetch per server run is reused for every scan. Returns {} on failure
    // so display falls back to type name rather than the scan erroring out.
    async _getVendorNames() {
        if (this._vendorNames) return this._vendorNames;
        try {
            // Pass an explicit empty filter: sendCommand drops an empty {} args
            // object, but the middleware's get_vendor_names destructures `args`
            // and throws if it is undefined. { filter_vendors: [] } = "all".
            const map = await this.sendCommand('get_vendor_names', { filter_vendors: [] });
            this._vendorNames = (map && typeof map === 'object') ? map : {};
        } catch (err) {
            log(this.app, 'DEBUG', 'MatterAdapter._getVendorNames', `Fetch failed: ${err?.message ?? err}`);
            return {};   // don't cache the failure — retry next scan
        }
        return this._vendorNames;
    }

    // IP set of every node already in our fabric, used by discoverCommissionable to
    // suppress stale commissionable adverts of devices we already have. Cached on a
    // TTL (node IPs rarely change); one get_node_ip_addresses per node, run in
    // parallel and each capped so an unreachable/slow node can't stall the scan. On
    // total failure the last good set is kept so a transient blip doesn't briefly
    // un-suppress paired devices.
    async _getFabricNodeIps() {
        const now = Date.now();
        if (this._fabricIps && (now - this._fabricIpsAt) < MatterAdapter.FABRIC_IPS_TTL_MS) {
            return this._fabricIps;
        }

        const prefix    = this.Fabric ? `${this.Fabric.fabric_cid}.` : null;
        const node_cids = prefix
            ? Object.keys(this.app.DeviceService?.getAllNodes() ?? {}).filter(c => c.startsWith(prefix))
            : [];

        // Bound each lookup so one slow/offline node can't hold up the whole build.
        const cap = (promise, ms) => {
            let timer;
            const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('ip-timeout')), ms); });
            return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
        };

        const ips = new Set();
        await Promise.all(node_cids.map(async (node_cid) => {
            try {
                const { node_id } = parseId(node_cid);
                const addrs = await cap(
                    this.sendCommand('get_node_ip_addresses', { node_id: this._wireNodeId(node_id) }),
                    5000);
                if (Array.isArray(addrs)) for (const ip of addrs) ips.add(String(ip).split('%')[0]);
            } catch { /* offline/slow node — skip; sticky dismiss covers the gap */ }
        }));

        // Keep the last good set on a total failure so paired devices stay suppressed.
        if (ips.size > 0 || !this._fabricIps) {
            this._fabricIps   = ips;
            this._fabricIpsAt = now;
        }
        return this._fabricIps;
    }

    isConnected() {
        return this._connected;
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
     */
    async borderRouterHealth() {
        const own = await this._otbrServiceUp();
        if (own !== null) return { reachable: own, gaps: [] };

        const Selected = this.selectedNetwork();
        if (!Selected) return { reachable: null, gaps: [] };

        const Routers_ = await this._heardRouters(Selected.network_id);
        if (Routers_.length === 0) return { reachable: false, gaps: ['no_thread_router'] };

        const Offered_ = Routers_.map(BR => BR.Omr).filter(Boolean);
        if (Offered_.length === 0) return { reachable: true, gaps: [] };

        const Routes_ = await Promise.all(Offered_.map(Omr => hasIpv6Route(Omr.prefix, Omr.length)));
        return { reachable: true, gaps: Routes_.every(has => has === false) ? ['no_thread_route'] : [] };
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
     * @returns {Promise<boolean|null>} true = reachable, false = down,
     *   null = no border router of our own (no systemctl, or OTBR was never
     *   installed); borderRouterHealth decides what that means.
     */
    async _otbrServiceUp() {
        let load, active;
        try {
            const { stdout } = await execAsync(
                `systemctl show ${MatterAdapter.OTBR_SERVICE} -p LoadState -p ActiveState`,
                { timeout: 4000 });
            load   = stdout.match(/^LoadState=(.*)$/m)?.[1].trim();
            active = stdout.match(/^ActiveState=(.*)$/m)?.[1].trim();
        } catch {
            return null;   // no systemctl at all — a non-systemd host
        }

        // "not-found" = never installed. "masked" = deliberately disabled by an
        // admin, which is a choice, not an outage.
        if (!load || load === 'not-found' || load === 'masked') return null;
        if (!active) return null;

        return active === 'active';   // inactive | failed | activating → down
    }

    getFabricId() {
        return this.Fabric?.fabric_cid || null;
    }

    getFabric() {
        return this.Fabric;
    }
}