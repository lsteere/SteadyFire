// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DEVICE SERVICE
// ============================================================================
// Protocol-agnostic service layer for device operations.
//
// Responsibilities:
//   - Maintains flat indexes for fast lookups:
//       nodes     (node_cid     → Node)
//       endpoints (endpoint_cid → Endpoint)
//     Both indexes are rebuilt by SyncService on every full sync.
//   - Routes inbound attribute changes to endpoint state and broadcasts
//     to all connected clients.
//   - Routes outbound cluster commands to the correct protocol adapter.
//   - Provides convenience commands: toggleEndpoint, setEndpointState.
//
// Does NOT know about:
//   - Protocol wire formats (that's the adapter)
//   - Routine watches or events (that's Event/Watch)
//   - Sync traversal (that's SyncService)
// ============================================================================

import { EVENTS, ORIGIN, COMMAND_STATUS, LOG_EVENT, STATE_VERIFY_HOLD_SECONDS_DEFAULT, formatDurationWords } from '../../../shared/Shared.js';
import { evaluateInterlocks, interlockKey, guardOp } from '../../../shared/Interlock.js';
import { log, buildCid, markReported, cidName, enabledFlag, isEnabled } from '../../../shared/Utils.js';
import { ENTITY, parseId, isKitCid, isGroupCid, nodeCidOf, buildId, TARGET } from '../../../shared/cid.js';
import { levelOfResponse, LEVEL, DEFAULT_RESPONSE } from '../../../shared/Severity.js';
import { STEP } from '../../../shared/RoutineBlocks.js';
import { isTimeable } from '../../../shared/Ranges.js';
import { CATALOG_NAME } from '../storage/Dictionaries.js';
import { DELIVERY }     from '../protocol/ProtocolAdapter.js';

// How long a verified command waits for the device's state-change echo before it
// declares the command unconfirmed. Must stay under the origin-stamp TTL (15s in
// Event) so the echo is still attributed to this command when it lands.
const VERIFY_TIMEOUT_MS = 10000;

export class DeviceService {
    constructor(app) {
        this.app       = app;
        this.NODES     = {};  // node_cid     -> Node     (flat index)
        this.ENDPOINTS = {};  // endpoint_cid -> Endpoint (flat index)
        this.CLUSTERS  = {};  // clusters_cid -> Cluster (flat index)
        this._fireAndForgetInFlight = new Set();  // cluster_cid keys for commands with no confirmation

        // User override — toggle (latch) mode. See the USER OVERRIDE section.
        this.OVERRIDE_HELD   = {};  // on/off cluster_cid -> { held_state, held_since } (active toggle holds)
        this.LAST_AUTO_STATE = {};  // on/off cluster_cid -> 'on'|'off' last set by watch/routine/mode

        // Per-service "brightness by time of day" config (Level only).
        this.LEVEL_CURVE_CIDS = {};  // endpoint_cid -> curve_cid (App.Curve library)
        this.STATE_VERIFICATION = {};  // endpoint_cid -> true (opt-in "Layer 3" verify; absent = off)
        this.DISABLED_SERVICES  = {};  // endpoint_cid -> true (out of service; absent = in service)

        // The latest mesh path per node — see the MESH SIGNAL section.
        this.MESH_PATHS = {};  // node_cid -> { path, rssi, captured_at }
        this.MESH_LAST  = {};  // protocol -> the last mesh walked, whole
        this._MESH_WALKS = {}; // protocol -> the walk under way (shared)
    }

    // ========================================================================
    // INDEX MANAGEMENT
    // ========================================================================

    /**
     * Add a node to the flat node index.
     * Called by SyncService for each node during sync.
     * @param {Node} Node
     */
    indexNode(Node) {
        this.NODES[Node.node_cid] = Node;
    }

    /**
     * Add an endpoint to the flat endpoints index.
     * Called by SyncService for each endpoint during sync.
     * @param {Endpoint} Endpoint
     */
    indexEndpoint(Endpoint) {
        this.ENDPOINTS[Endpoint.endpoint_cid] = Endpoint;
    }

    /**
     * Add a cluster to the flat clusters index.
     * Called by SyncService for each cluster during sync.
     * @param {Cluster} Cluster
     */
    indexCluster(Cluster) {
        this.CLUSTERS[Cluster.cluster_cid] = Cluster;
    }

    /**
     * Remove all index entries that belong to a specific fabric.
     * Called by SyncService before a full sync for one adapter so that
     * other adapters' nodes/endpoints/clusters are not disturbed.
     * @param {string} fabric_cid - e.g. "matter.12345"
     */
    clearIndexByFabric(fabric_cid) {
        const prefix = fabric_cid + '.';
        for (const key of Object.keys(this.NODES))     { if (key.startsWith(prefix)) delete this.NODES[key];     }
        for (const key of Object.keys(this.ENDPOINTS)) { if (key.startsWith(prefix)) delete this.ENDPOINTS[key]; }
        for (const key of Object.keys(this.CLUSTERS))  { if (key.startsWith(prefix)) delete this.CLUSTERS[key];  }
    }

    /**
     * Remove a node from the node index.
     * Called by SyncService when a node is removed or before re-indexing.
     * @param {string} node_cid
     */
    removeNode(node_cid) {
        delete this.NODES[node_cid];
    }

    /**
     * Remove all endpoint index entries that belong to a specific node.
     * Called by SyncService before re-indexing a node (incremental sync)
     * and when a node is removed.
     * @param {string} node_cid - Composite node ID
     */
    removeEndpointsByNode(node_cid) {
        for (const endpoint_cid of Object.keys(this.ENDPOINTS)) {
            if (endpoint_cid.startsWith(node_cid + '.')) {
                delete this.ENDPOINTS[endpoint_cid];
            }
        }
    }

    /**
     * Remove all endpoint index entries that belong to a specific node.
     * Called by SyncService before re-indexing a node (incremental sync)
     * and when a node is removed.
     * @param {string} node_cid - Composite node ID
     */
    removeClustersByNode(node_cid) {
        for (const cluster_cid of Object.keys(this.CLUSTERS)) {
            if (cluster_cid.startsWith(node_cid + '.')) {
                delete this.CLUSTERS[cluster_cid];
            }
        }
    }

    // ========================================================================
    // ENDPOINT STATE LOADING
    // ========================================================================

    /**
     * Load current state for an endpoint by querying its cluster attributes
     * and reading live values through the protocol adapter.
     *
     * @param {Endpoint} Endpoint
     * @returns {Promise<object>} state object
     */
    async loadEndpointState(Endpoint) {
        const attrMappings = this.getAttributeMappings(Endpoint);

        if (attrMappings.length === 0) return {};

        const Adapter = this.app.adapterFor(Endpoint.protocol);
        if (Adapter) {
            return await Adapter.readEndpointState(Endpoint.node_id, Endpoint.endpoint_id, attrMappings);
        }

        log(this.app, 'WARN', 'DeviceService', `No adapter found for protocol "${Endpoint.protocol}"`);
        return {};
    }

    /**
     * Get the attribute mappings for an endpoint.
     * Returns the cluster/attribute pairs that should be read
     * from the physical endpoint to populate state.
     *
     * @param {Endpoint} Endpoint
     * @returns {Promise<Array<{cluster_id: number, attribute_id: number, name: string}>>}
     */
    getAttributeMappings(Endpoint) {
        if (!Endpoint || !Endpoint.cluster_ids || Endpoint.cluster_ids.length === 0) return [];

        const results = [];

        for (const cluster_id of Endpoint.cluster_ids) {
            const clusterAttrs = this.app.Dictionaries.ATTRIBUTE_DICT?.[Endpoint.protocol]?.[cluster_id] ?? {};
            for (const [attribute_id, attr] of Object.entries(clusterAttrs)) {
                results.push({ cluster_id, attribute_id: Number(attribute_id), name: attr.name });
            }
        }

        return results;
    }

    // ========================================================================
    // NODE ACCESS
    // ========================================================================

    /**
     * Get a node from the flat index by composite ID.
     * @param {string} node_cid
     * @returns {Node|undefined}
     */
    getNode(node_cid) {
        return this.NODES[node_cid];
    }

    /**
     * Get all nodes in the flat index.
     * @returns {object} node_cid -> Node
     */
    getAllNodes() {
        return this.NODES;
    }

    /**
     * Get the total number of indexed nodes.
     * @returns {number}
     */
    getNodeCount() {
        return Object.keys(this.NODES).length;
    }

    // ========================================================================
    // ENDPOINT ACCESS
    // ========================================================================

    /**
     * Get an endpoint from the flat index by composite ID.
     * @param {string} endpoint_cid
     * @returns {Endpoint|undefined}
     */
    getEndpoint(endpoint_cid) {
        return this.ENDPOINTS[endpoint_cid];
    }

    /**
     * Get all endpoints in the flat index.
     * @returns {object} endpoint_cid -> Endpoint
     */
    getAllEndpoints() {
        return this.ENDPOINTS;
    }

    /**
     * Get the total number of indexed endpoints.
     * @returns {number}
     */
    getEndpointCount() {
        return Object.keys(this.ENDPOINTS).length;
    }

    /**
     * Get every endpoint belonging to a node (flat-index prefix scan).
     * @param {string} node_cid
     * @returns {Endpoint[]}
     */
    getEndpointsByNode(node_cid) {
        const prefix = node_cid + '.';
        const out = [];
        for (const [endpoint_cid, Endpoint] of Object.entries(this.ENDPOINTS)) {
            if (endpoint_cid.startsWith(prefix)) out.push(Endpoint);
        }
        return out;
    }

    // ========================================================================
    // CLUSTER ACCESS
    // ========================================================================

    /**
     * Get a cluster from the flat index by composite ID.
     * @param {string} cluster_cid
     * @returns {Cluster|undefined}
     */
    getCluster(cluster_cid) {
        return this.CLUSTERS[cluster_cid];
    }

    /**
     * Get every cluster belonging to an endpoint (flat-index prefix scan) —
     * the cluster-level twin of getEndpointsByNode above.
     *
     * ★ It is here because the flat index is here. This exact scan was written
     * out by hand in thirteen places across six files, each one re-deriving
     * that a cluster_cid is its endpoint_cid plus a dot — which is the cid
     * grammar leaking into command handlers that should only be asking a
     * question. Sorted by cluster_id: several callers sorted afterwards and the
     * ones that did not were relying on insertion order.
     *
     * @param {string} endpoint_cid
     * @returns {Cluster[]}
     */
    getClustersByEndpoint(endpoint_cid) {
        const prefix = endpoint_cid + '.';
        const out = [];
        for (const [cluster_cid, Cluster] of Object.entries(this.CLUSTERS)) {
            if (cluster_cid.startsWith(prefix)) out.push(Cluster);
        }
        return out.sort((a, b) => a.cluster_id - b.cluster_id);
    }

    /**
     * Which values of a mapped attribute THIS device can actually be set to,
     * in the system's spelling (the resolved internal_value).
     *
     * ★★ ONE RULE, TWO SURFACES. The service page's mode picker and the routine
     * editor's value list are the same question asked twice — "what may I set
     * this to on this device" — and they answered it differently: the page
     * offered the five modes a CoolingAndHeating thermostat can reach, the
     * editor all nine the enum declares. Both now read this.
     *
     * Null means NO RULE APPLIES and every declared value stands. An empty set
     * means a rule applies and nothing satisfies it — fail-closed, because an
     * unreadable gate cannot be turned into a full list without guessing.
     *
     * ⚠ FOR WRITING, NOT FOR MATCHING. A watch compares what the device
     * REPORTS, and a device may report a value outside what it accepts (or its
     * gate may change later), so a watch source must keep the full vocabulary.
     * Narrowing a read list would silently unmake stored conditions — the rule
     * _resolveEndpointAttrRows states for attributes, applied to values.
     *
     * @param {string} cluster_cid
     * @param {number} attribute_id
     * @returns {Set<string>|null}
     */
    allowedAttrValues(cluster_cid, attribute_id) {
        const { protocol, cluster_id, endpoint_cid } = parseId(cluster_cid);

        const gate = this.app.adapterFor(protocol)?.getAttrOptionGate?.(cluster_id, attribute_id) ?? null;
        if (!gate) return null;

        const Dict            = this.app.Dictionaries;
        const Cluster         = this.getCluster(cluster_cid);
        const endpoint_type_id = this.getEndpoint(endpoint_cid)?.endpoint_type_id ?? 0;

        // ⚠ THE GATE'S OWN VALUE IS RESOLVED TOO. getAttribute answers
        // 'CoolingAndHeating', while an adapter states its rule in protocol
        // numbers — as it should, being the only layer that speaks them. The
        // translation belongs at this seam and nowhere else.
        const gate_wire = Dict?.wireValueFor(protocol, cluster_id, gate.gate_attr_id,
            Cluster?.getAttribute(gate.gate_attr_id), endpoint_type_id);

        const rows = Dict?.adapterValues(protocol, cluster_id, attribute_id, endpoint_type_id) ?? {};
        const allowed = new Set();
        for (const item_id of gate.allowed?.[gate_wire] ?? []) {
            const internal_value = rows[String(item_id)]?.internal_value;
            if (internal_value != null) allowed.add(String(internal_value));
        }
        return allowed;
    }

    /**
     * Get all clusters in the flat index.
     * @returns {object} cluster_cid
     */
    getAllClusters() {
        return this.CLUSTERS;
    }

    // ========================================================================
    // NODE-LEVEL READINGS — signal, Thread, battery
    // ========================================================================
    // Each cluster is found by its catalog name (Dictionaries CATALOG_NAME),
    // per protocol, on whichever endpoint the protocol keeps it: Matter puts
    // these on the root endpoint, YoLink on a functional one.

    /**
     * The node's clusters of one CATALOG_NAME, on any endpoint.
     *
     * @param {string} node_cid
     * @param {string} protocol
     * @param {object} Name_ - a CATALOG_NAME entry
     * @returns {Cluster[]}
     */
    _nodeClusters(node_cid, protocol, Name_) {
        const cluster_id = this.app.Dictionaries?.clusterId(protocol, Name_);
        if (cluster_id == null) return [];
        return this.getEndpointsByNode(node_cid)
            .map(Endpoint => this.CLUSTERS[`${Endpoint.endpoint_cid}.${cluster_id}`])
            .filter(Boolean);
    }

    /**
     * The node's first value of a CATALOG_NAME attribute, with its telemetry
     * key, or null.
     *
     * @returns {{ target_cid: string, value: * }|null}
     */
    _nodeAttribute(node_cid, protocol, Name_) {
        const attribute_id = this.app.Dictionaries?.attributeId(protocol, Name_);
        if (attribute_id == null) return null;
        for (const Cluster of this._nodeClusters(node_cid, protocol, Name_)) {
            const value = Cluster.getAttribute(attribute_id);
            if (value != null) return { target_cid: `${Cluster.cluster_cid}.${attribute_id}`, value };
        }
        return null;
    }

    /**
     * Return the WiFi RSSI value for a node from the in-memory cluster index.
     *
     * @param {string} node_cid
     * @param {string} protocol
     * @returns {*|null}
     */
    getWifiRssi(node_cid, protocol) {
        return this._nodeAttribute(node_cid, protocol, CATALOG_NAME.WIFI_RSSI)?.value ?? null;
    }

    /**
     * True when a node communicates over Thread, detected by the presence of a
     * ThreadNetworkDiagnostics cluster.
     *
     * @param {string} node_cid
     * @param {string} protocol
     * @returns {boolean}
     */
    isThread(node_cid, protocol) {
        return this._nodeClusters(node_cid, protocol, CATALOG_NAME.THREAD_DIAG).length > 0;
    }

    /**
     * Classify a Thread node's part in the mesh from its
     * ThreadNetworkDiagnostics RoutingRole attribute:
     *   'active'  — Router or Leader: actively forwarding traffic for the mesh.
     *   'standby' — REED (Router-Eligible End Device): mains-powered and capable
     *               of routing, promoted to Router by the mesh only when needed.
     *   null      — not a repeater ((Sleepy)EndDevice), or the role is unknown.
     *
     * The value is captured at node sync and is not pushed live, so it reflects
     * the role as of the last sync — sufficient for a badge.
     *
     * @param {string} node_cid
     * @param {string} protocol
     * @returns {'active'|'standby'|null}
     */
    threadRepeaterRole(node_cid, protocol) {
        const role = this._nodeAttribute(node_cid, protocol, CATALOG_NAME.THREAD_ROLE)?.value;
        if (role === 'Router' || role === 'Leader') return 'active';
        if (role === 'REED') return 'standby';
        return null;
    }

    /**
     * The cluster an Identify is sent to, on one of THIS device's services, or
     * null when it cannot identify. One answer for the command
     * (DEVICE_IDENTIFY) and for whether the device page offers it
     * (`can_identify`).
     *
     * ★ The device's services, not its node's endpoints: a bridged child shares
     * its bridge's node, and asking the node would flash whichever sibling
     * carried an Identify first. A service is never the administrative root,
     * which carries one too.
     *
     * @param {string[]} endpoint_cids - the device's services
     * @returns {Cluster|null}
     */
    identifyCluster(endpoint_cids) {
        for (const endpoint_cid of endpoint_cids || []) {
            const { protocol } = parseId(endpoint_cid);
            const Dict = this.app.Dictionaries;
            if (Dict?.commandId(protocol, CATALOG_NAME.IDENTIFY) == null) continue;
            const Cluster = this.CLUSTERS[`${endpoint_cid}.${Dict.clusterId(protocol, CATALOG_NAME.IDENTIFY)}`];
            if (Cluster) return Cluster;
        }
        return null;
    }

    // ========================================================================
    // MESH SIGNAL
    // ========================================================================
    // A mesh device's signal is the WEAKEST hop on its path to the border
    // router, not the link to its neighbour: a lock heard well by a repeater
    // that barely reaches the border router is a lock that barely reaches the
    // house. No device reports this — it is read from the mesh walk — so it is
    // recorded under the node's own key rather than an attribute's, and the
    // path itself is kept in memory only: history keeps the number.

    /**
     * The telemetry key a node's mesh signal is recorded under.
     *
     * @param {string} node_cid
     * @returns {string}
     */
    meshSignalCid(node_cid) {
        return `${node_cid}${DeviceService._MESH_SIGNAL_SUFFIX}`;
    }
    static _MESH_SIGNAL_SUFFIX = '.mesh_signal';

    /**
     * Give each of a protocol's mesh nodes its last RECORDED signal, until a
     * walk replaces it. The path is memory-only, so after a restart every
     * Thread badge read empty until the first walk landed — and a device list
     * fetched in that window kept it empty until it was fetched again. History
     * already holds the number (walkMesh records it), dated, so the badge shows
     * the last known value and its age. The path sheet stays empty until a walk:
     * a hop list from before a restart would be a guess about now.
     *
     * Only fills a node that has no reading yet, so it can never overwrite a
     * walk.
     *
     * @param {string} protocol
     */
    async seedMeshSignals(protocol) {
        const rows = await this.app.Database.all(
            `SELECT t.target_cid, t.value, t.recorded_at
               FROM telemetry t
              WHERE t.target_cid LIKE ?
                AND t.recorded_at = (SELECT MAX(recorded_at) FROM telemetry WHERE target_cid = t.target_cid)`,
            [`${protocol}.%${DeviceService._MESH_SIGNAL_SUFFIX}`]
        );
        for (const Row of rows) {
            const node_cid = Row.target_cid.slice(0, -DeviceService._MESH_SIGNAL_SUFFIX.length);
            this.MESH_PATHS[node_cid] ??= { path: [], rssi: Number(Row.value), captured_at: Row.recorded_at };
        }
    }

    /**
     * Walk a protocol's mesh, keep each of our nodes' path, and record each
     * reachable node's weakest hop as telemetry. THE one way a walk is taken,
     * whether the poller, the Mesh card or a device's refresh asked for it, so
     * every walk counts as a reading.
     *
     * A node whose path could not be read this walk keeps its last one — its
     * captured_at says how old it is.
     *
     * A walk already under way is SHARED, not repeated: the boot sync, the
     * poller and a page opening can all ask in the same second.
     *
     * @param {string} protocol
     * @returns {Promise<object>} the mesh, as getMeshTopology returns it
     */
    walkMesh(protocol) {
        this._MESH_WALKS[protocol] ??= this._walkMesh(protocol)
            .finally(() => { delete this._MESH_WALKS[protocol]; });
        return this._MESH_WALKS[protocol];
    }

    async _walkMesh(protocol) {
        const Mesh = await this.app.adapterFor(protocol).getMeshTopology();
        this.MESH_LAST[protocol] = Mesh;

        const Of_ = new Map(Mesh.devices.map(D => [D.id, D]));
        const end = id => ({ id, node_cid: Of_.get(id)?.node_cid ?? null, role: Of_.get(id)?.role ?? null });

        let recorded = 0;
        for (const Device of Mesh.devices) {
            if (!Device.node_cid || !Device.path?.length) continue;

            const path = Device.path.map(H => ({ ...H, from: end(H.from), to: end(H.to) }));
            const rssi = path.find(H => H.weakest)?.rssi ?? null;
            this.MESH_PATHS[Device.node_cid] = { path, rssi, captured_at: Mesh.captured_at };

            if (rssi != null && this.NODES[Device.node_cid]?.isAvailable()) {
                this.app.TelemetryLog?.record({ target_cid: this.meshSignalCid(Device.node_cid), value: rssi });
                recorded++;
            }
        }
        log(this.app, 'DEBUG', 'DeviceService', `${protocol} mesh walk: recorded ${recorded} node signal(s)`);
        return Mesh;
    }

    /**
     * The last mesh walked for a protocol, whole — what the Mesh card opens
     * on, so a map is there without anyone asking for a walk. Null until the
     * first walk after boot; a failed walk leaves the last good one.
     *
     * @param {string} protocol
     * @returns {object|null}
     */
    getLastMesh(protocol) {
        return this.MESH_LAST[protocol] ?? null;
    }

    /**
     * A node's latest mesh path and its weakest-hop signal, or null when no
     * walk has placed it yet.
     *
     * @param {string} node_cid
     * @returns {{path: object[], rssi: number|null, captured_at: string}|null}
     */
    getMeshSignal(node_cid) {
        return this.MESH_PATHS[node_cid] ?? null;
    }

    /**
     * Does this protocol have a node on a mesh it can map? What the poller
     * asks before walking, so an install with no mesh devices never knocks on
     * a border router it does not run.
     *
     * @param {string} protocol
     * @returns {boolean}
     */
    hasMeshNodes(protocol) {
        if (!this.app.adapterFor(protocol)?.can_map_mesh) return false;
        return Object.values(this.NODES).some(N => N.protocol === protocol && this.isThread(N.node_cid, protocol));
    }

    /**
     * Return a node's battery level as a 0–100 percent, or null when the node
     * has no battery PowerSource. PowerSource may sit on any endpoint (not just
     * root), so every endpoint is checked. Cluster/attribute ids are resolved by
     * name so no Matter-specific ids are hardcoded here.
     *
     * Prefers BatPercentRemaining (resolved to a percent by its multiplier —
     * the wire's half-percents, 0–200, are the catalog's to scale, migration
     * 4006); falls back to the coarse BatChargeLevel enum (0 OK / 1 Warning /
     * 2 Critical) mapped to representative buckets.
     *
     * @param {string} node_cid
     * @param {string} protocol
     * @returns {number|null}
     */
    getBatteryLevel(node_cid, protocol) {
        const Percent_ = this._batteryPercent(node_cid, protocol);
        if (Percent_) return Math.max(0, Math.min(100, Math.round(Percent_.value)));

        const level = this._nodeAttribute(node_cid, protocol, CATALOG_NAME.BAT_CHARGE_LEVEL)?.value;
        if (level != null) return level >= 2 ? 5 : level === 1 ? 20 : 100;
        return null;
    }

    /**
     * The telemetry key of the percentage getBatteryLevel reads, or null when
     * the node reports none — a BatChargeLevel-only battery has no series.
     *
     * @param {string} node_cid
     * @param {string} protocol
     * @returns {string|null}  cluster_cid.attribute_id
     */
    batteryCid(node_cid, protocol) {
        return this._batteryPercent(node_cid, protocol)?.target_cid ?? null;
    }

    /**
     * Every answering node's battery percentage, as telemetry entries — the
     * daily sample (TelemetryLog). An offline node's value is the last thing
     * it said, not what it holds today, so it is not sampled.
     *
     * @returns {{ target_cid: string, value: number }[]}
     */
    batteryReadings() {
        const out = [];
        for (const Node_ of Object.values(this.NODES)) {
            if (!Node_.isAvailable()) continue;
            const Percent_ = this._batteryPercent(Node_.node_cid, Node_.protocol);
            if (Percent_) out.push(Percent_);
        }
        return out;
    }

    // The node's battery percentage and its telemetry key, or null.
    _batteryPercent(node_cid, protocol) {
        return this._nodeAttribute(node_cid, protocol, CATALOG_NAME.BAT_PERCENT);
    }

    // ========================================================================
    // INBOUND: ATTRIBUTE CHANGES (from protocol adapter → state + broadcast)
    // ========================================================================

    /**
     * Process an inbound attribute change from a protocol adapter.
     * Updates cluster attribute state and broadcasts to all clients.
     * Does NOT fire watches — that is Event's responsibility.
     *
     * event_cid always stops at the attribute level (depth 6) — no value
     * suffix regardless of value_category. ValueResolver handles all
     * conversion including mapped lookups, numeric math, and string passthrough.
     *
     * Returns the resolved value so Event can pass it to the watch engine.
     *
     * @param {object} normalized_event - Full normalized event from adapter:
     *   {
     *     event_cid:  string,   // always depth 6 (attribute level)
     *     raw_value:  *         // original wire value from the adapter
     *   }
     * @returns {Promise<*>} boolean
     */
    async processAttributeChange(attribute_cid, Resolved_Values) {
        const parsed = parseId(attribute_cid);
        const cluster_cid = parsed.parent_id;
        const attribute_id = parsed.attribute_id;

        const Cluster = this.CLUSTERS[cluster_cid];
        if (!Cluster) {
            const { node_cid, protocol } = parseId(cluster_cid);
            const is_restoring = this.app.SyncService?.isRestoringNode(node_cid);
            // A full sync CLEARS this fabric's index entries before refilling
            // them node by node, and the node ROW still reads ONLINE throughout
            // — clearing the index does not touch the table. A protocol that
            // keeps reporting during our boot (YoLink does, continuously) lands
            // here for a node the rebuild has not reached yet. That is the
            // documented window `ensureNodeIndexed` exists for, not a fault,
            // and it is the fourth benign case: the other three below describe a
            // node we are not expecting to be indexed, and this one describes an
            // index we are in the middle of rebuilding.
            const is_resyncing = this.app.SyncService?.isSyncingProtocol(protocol);
            const node_row = await this.app.Database.get(
                `SELECT status FROM node WHERE node_cid = ?`, [node_cid]
            );
            // ⚠ NAMED BY THE NODE, WHICH IS RESOLVABLE — the cluster is not, and
            // that is what these two lines are reporting. A cluster_cid in the
            // sentence comes back from scrubbing exactly as it went in, so it
            // rides in `data` and the prose names the device instead.
            const node_name = await cidName(this.app, node_cid);
            if (!node_row || node_row.status === 2 || is_restoring || is_resyncing) {
                log(this.app, 'DEBUG', 'DeviceService.processAttributeChange',
                    `A cluster on ${node_name} is not yet indexed — node offline, restoring or re-syncing, skipping`,
                    { cluster_cid });
            } else {
                log(this.app, 'ERROR', 'DeviceService.processAttributeChange',
                    `A cluster on ${node_name} is not in the index — the node is online, possible sync fault`,
                    { cluster_cid });
            }
            return false;
        }

        const { new_value, display_name, hot_value, is_active } = Resolved_Values;

        const old_value = Cluster.getAttribute(attribute_id);
        if (old_value === new_value) return { old_value: new_value, new_value };

        Cluster.applyResolvedValue(attribute_id, Resolved_Values);
        // Since when it has been in this state — a When that waits reads it —
        // timed before anybody hears of the change.
        this.app.StateClock?.onValue(attribute_cid, old_value);

        log(this.app, 'INFO', 'DeviceService.processAttributeChange',
            `${cluster_cid}  attr=${attribute_id}  ` +
            `old=${old_value}  new=${new_value}`
        );

        const { protocol, cluster_id, node_cid } = parsed;
        const cluster_system_name   = this.app.Dictionaries?.CLUSTER_DICT?.[protocol]?.[cluster_id]?.name ?? null;
        const attribute_system_name = this.app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id]?.name ?? null;

        this.app.broadcastEvent(EVENTS.CLUSTER_STATE_CHANGE, {
            attribute_cid,
            old_value,
            new_value,
            display_name,
            hot_value: hot_value ?? null,
            is_active: is_active ?? null,
            cluster_system_name,
            attribute_system_name,
            device_fields: this._deviceFields(node_cid, protocol, cluster_id),
        });

        return { old_value, new_value };
    }

    /**
     * The device-level fields a change in this cluster moves — the signal and
     * battery badges — or null when it moves none. Recomputed by the very
     * getters the device list is built from, so a badge patched live and one
     * refetched cannot disagree, and the client never has to recognise the
     * attribute (it once matched names that the catalog does not use, and the
     * badge never moved).
     *
     * @returns {{ wifi_rssi: *, battery: number|null }|null}
     */
    _deviceFields(node_cid, protocol, cluster_id) {
        if (!this.app.Dictionaries?.CLUSTER_DICT?.[protocol]?.[cluster_id]?.describes_node) return null;
        return {
            wifi_rssi: this.getWifiRssi(node_cid, protocol),
            battery:   this.getBatteryLevel(node_cid, protocol),
        };
    }

    // ========================================================================
    // OUTBOUND: CLUSTER COMMANDS (from UI/routine → adapter)
    // ========================================================================

    /**
     * Look up the expected attribute result of a command from the in-memory
     * CLUSTER_COMMAND_DICT. Returns null for fire-and-forget commands.
     *
     * @param {string} cluster_cid  - Composite cluster ID
     * @param {string} command_name - Command name (e.g. 'Toggle', 'On')
     * @param {object} params       - Command params (used for 'from_param' result_type)
     * @returns {{ attribute_id: number, expected_value: string } | null}
     */
    resolveCommandExpectedValue(cluster_cid, command_name, params = {}) {
        const { protocol, cluster_id, endpoint_cid } = parseId(cluster_cid);
        const cmdDict = this.app.Dictionaries.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {};

        // Dict is keyed by command_id — find by name
        const cmd = Object.values(cmdDict).find(c => c.name === command_name);
        if (!cmd || cmd.result_attribute_id == null || cmd.result_type == null) return null;
        // Nothing on a stateless cluster will ever report a result — waiting for
        // one could only time out (a garage opener's pulse).
        if (this.isStatelessCluster(cluster_cid)) return null;

        // ⚠ THE EXPECTED VALUE MUST BE THE ONE THE ENDPOINT TYPE WILL REPORT.
        // A type override renames the states of an attribute it shares with
        // everything else on the cluster — a GarageDoor's cluster-6 boolean
        // resolves to Open/Closed, not On/Off. This lookup used the generic rows
        // only, so a commanded garage door stored 'Open' and waited for 'On':
        // the already-in-state check never fired, an opt-in state verification
        // could only time out, and the state buttons could never show which
        // state the service was in. Same merge the resolver uses, so the two
        // sides of that comparison are read from one place.
        const endpoint_type_id = this.getEndpoint(endpoint_cid)?.endpoint_type_id ?? 0;
        const adapterEntries   = Object.values(this.app.Dictionaries.adapterValues(
            protocol, cluster_id, cmd.result_attribute_id, endpoint_type_id));

        let expected_value;
        switch (cmd.result_type) {
            case 'static': {
                // result_value stores the expected internal_value. Resolve it through
                // the adapter dict so that stale DB values (e.g. 'True'/'False' from
                // before a migration that renamed them to 'On'/'Off') still match.
                const byInternal = adapterEntries.find(e => e.internal_value === cmd.result_value);
                const byInbound  = adapterEntries.find(e =>
                    e.inbound_value.toLowerCase() === cmd.result_value.toLowerCase()
                );
                expected_value = (byInternal ?? byInbound)?.internal_value ?? cmd.result_value;
                break;
            }

            case 'inverted': {
                const current  = String(this.CLUSTERS[cluster_cid]?.getAttribute(cmd.result_attribute_id) ?? '');
                const opposite = adapterEntries.find(e => e.internal_value !== current);
                if (!opposite) return null;
                expected_value = opposite.internal_value;
                break;
            }

            case 'from_param': {
                // params keys vary by caller: PascalCase arg-dict names
                // ("Level") from the device-control surface, camelCase ("level")
                // from other paths. result_value stores the camelCase form, so
                // match case-insensitively. If the param isn't present there is
                // nothing to confirm against — return null (fire-and-forget)
                // rather than registering a confirmation that can never match
                // and is doomed to time out.
                const want = String(cmd.result_value).toLowerCase();
                const key  = Object.keys(params).find(k => k.toLowerCase() === want);
                if (key == null || params[key] == null) return null;
                expected_value = String(params[key]);
                break;
            }

            case 'any':
                // The command drives result_attribute_id but its echoed value can't
                // be predicted exactly — e.g. a level that round-trips through a
                // coarser protocol scale (YoLink brightness 0–100 ⇄ raw 0–254) and
                // comes back rounded. A strict confirm would mismatch and time out,
                // so these were fire-and-forget — but with no pending, the echo lost
                // its origin and (for user_interactive attrs like YoLink CurrentLevel)
                // was misread as a physical user action. expected_value null = "match
                // the next echo whatever its value": an origin marker that confirms on
                // the first report, so the change keeps the command's initiated_by.
                return { attribute_id: cmd.result_attribute_id, expected_value: null };

            default:
                return null;
        }

        return { attribute_id: cmd.result_attribute_id, expected_value };
    }

    /**
     * The commands this cluster can actually be asked to run — the catalog rows,
     * narrowed by everything that is knowably true before anyone presses
     * anything.
     *
     * ★ THE LAST CLAUSE IS THE POINT: ASK THE DEVICE, NOT THE CATALOG.
     * `endpoint_type_cluster_dict` says what an ExtendedColorLight *type* has, and
     * that is 29 commands. AcceptedCommandList says what THIS BULB takes. The
     * device's answer is the more specific one, it costs nothing (it is synced
     * onto the cluster already), and it self-heals on the next sync.
     *
     * It is not a lie detector — a device can list a command and ignore it, which
     * is a separate problem — but it is the whole of what can be known for free,
     * and it was previously asked in only two of the seven places that enumerate
     * commands (both diagnostic pages), while the routine editor and every
     * control surface offered the catalog's full list.
     *
     * ⚠ `suppress_routine` IS DELIBERATELY NOT APPLIED HERE. It says "don't offer
     * this in an authoring picker" — a presentation choice belonging to the
     * callers that show one, not a fact about whether the device can run it. The
     * two are folded together at exactly one's peril: Local's `On` carries
     * suppress_routine AND reaches a state, so an eligibility helper that honored
     * it would silently strip a state command.
     *
     * @param {string} cluster_cid
     * @returns {object[]} cluster_command_dict rows, ordered by command_id
     */
    eligibleCommands(cluster_cid) {
        const { protocol, cluster_id } = parseId(cluster_cid);
        const cmdDict = this.app.Dictionaries?.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {};

        const Cluster         = this.getCluster(cluster_cid);
        const active_features = Cluster?.active_features ?? [];
        const accepted        = Cluster?.getAcceptedCommandIds() ?? null;
        // A stateless cluster has no state for a command to land on, so one
        // that names a state ('static': On → True) cannot be asked of it.
        const stateless       = this.isStatelessCluster(cluster_cid);

        return Object.values(cmdDict)
            .filter(cmd =>
                cmd.direction === 'client' &&
                !cmd.is_provisional &&
                (cmd.required_feature == null || active_features.includes(cmd.required_feature)) &&
                (accepted === null || accepted.includes(cmd.command_id)) &&
                !(stateless && cmd.result_type === 'static')
            )
            .sort((a, b) => a.command_id - b.command_id);
    }

    /**
     * Every STATE the cluster's commands can put an attribute into, keyed by the
     * attribute they land on.
     *
     * A command that declares result_type 'static' names the exact value it
     * produces (LockDoor → LockState 'Locked'), which makes the command/state
     * pairing a fact the catalog already states — the same fact
     * resolveCommandExpectedValue reads to verify the echo. Reused here rather
     * than re-derived, so a cluster whose commands are seeded correctly gets a
     * control surface with no code that knows what a lock is.
     *
     * Only 'static' qualifies: 'inverted' (Toggle) has no fixed destination,
     * 'from_param' and 'any' depend on arguments — none of them name a state a
     * user could pick.
     *
     * @param {string} cluster_cid
     * @returns {Object<number, Array<{command_name: string, state_value: string}>>}
     */
    getStateCommandsByAttribute(cluster_cid) {
        // ⚠ ONE BUTTON PER STATE, NOT PER COMMAND. This offers the STATES a user
        // can put the service in, so two commands that land on the same one are
        // two spellings of a single button. An annunciator has exactly that: On
        // and Play both sound it, and rendering both gave the SpeakerHub two
        // buttons that did the identical thing.
        //
        // The more SPECIFIC command wins — the one a service has only because
        // its type declares it (a required_feature), over the generic cluster
        // command every member of the cluster carries. That is what makes the
        // annunciator's button read "Play", which is what it does, rather than
        // "On", which is what a light does. Ties fall to the higher command id:
        // the private extension over the standard command it specializes.
        const Winner_ = new Map();          // `${attribute_id}|${state}` -> cmd + resolved
        // A command the device doesn't implement — UnboltDoor without UBOLT, or
        // anything absent from its AcceptedCommandList — must not become a button
        // that fails when pressed. eligibleCommands is what answers that.
        for (const cmd of this.eligibleCommands(cluster_cid)) {
            if (cmd.result_type !== 'static') continue;

            const resolved = this.resolveCommandExpectedValue(cluster_cid, cmd.name);
            if (!resolved || resolved.expected_value == null) continue;

            const key  = `${resolved.attribute_id}|${resolved.expected_value}`;
            const Held_ = Winner_.get(key);
            if (!Held_ || this._isMoreSpecificCommand(cmd, Held_.cmd)) {
                Winner_.set(key, { cmd, attribute_id: resolved.attribute_id, state_value: resolved.expected_value });
            }
        }

        const byAttribute = {};
        const { protocol, cluster_id, endpoint_cid } = parseId(cluster_cid);
        const endpoint_type_id = this.getEndpoint(endpoint_cid)?.endpoint_type_id ?? 0;
        for (const { cmd, attribute_id, state_value } of Winner_.values()) {
            // Which state is the "on" one (Locked on a lock) — what a two-state
            // toggle sends from anywhere else ("Not fully locked" → Lock).
            const is_hot = Object.values(this.app.Dictionaries.adapterValues(
                protocol, cluster_id, attribute_id, endpoint_type_id))
                .some(R_ => String(R_.internal_value) === String(state_value) && R_.hot_value === 1);
            // is_repeatable rides along because the CONTROL needs it as much as
            // the command path does: a button whose state is already current is
            // normally spent, but a repeatable command means "do it again". A
            // SpeakerHub has one state and no Stop, so without this its only
            // button greys out the moment it sounds. See isRepeatableCommand.
            (byAttribute[attribute_id] ??= []).push({
                command_name:  cmd.name,
                state_value,
                is_repeatable: !!cmd.is_repeatable,
                is_hot,
            });
        }
        return byAttribute;
    }

    /**
     * Every command a CALLER may be asked to name on this cluster, keyed by the
     * attribute it lands on — the answers to a routine's "?" in the command slot.
     *
     * ★★ A SUPERSET OF getStateCommandsByAttribute, AND NOT THAT METHOD WIDENED.
     * The two answer different questions and only one of them is "which command":
     *   • that one says which STATES a service can be put into, one entry per
     *     state, which is what the device page's buttons are;
     *   • this one says which commands are a legal ANSWER, and Toggle is one —
     *     a plug accepts On, Off and Toggle, so a "?" offering two of the three
     *     was narrower than both the device and the editor's own picklist.
     * Toggle must NOT reach the first: it names no state, so its button could
     * never read as current and the already-in-state check would have nothing to
     * compare. Hence a second method rather than a looser test in the first.
     *
     * ★ THE LIMIT THAT IS REAL IS ARGUMENTS, NOT STATES. An answer is a bare
     * command name, so anything needing an argument cannot be one — a caller
     * answering 'MoveToLevel' names no Level. result_type is what draws that
     * line: 'static' and 'inverted' are complete on their own, while
     * 'from_param' and 'any' exist precisely because a value comes with them.
     *
     * @param {string} cluster_cid
     * @returns {Object<number, Array<{command_name: string, state_value: string|null}>>}
     */
    getCommandChoicesByAttribute(cluster_cid) {
        // A fresh object per call, so adding to it is safe.
        const byAttribute = this.getStateCommandsByAttribute(cluster_cid);

        for (const cmd of this.eligibleCommands(cluster_cid)) {
            if (cmd.result_type !== 'inverted' || cmd.result_attribute_id == null) continue;
            (byAttribute[cmd.result_attribute_id] ??= []).push({
                command_name:  cmd.name,
                // It reaches the OPPOSITE of whatever the service is in, so there
                // is no one state to name — and a choice does not need one. It is
                // the COMMAND being chosen here, not a destination.
                state_value:   null,
                is_repeatable: !!cmd.is_repeatable,
            });
        }
        return byAttribute;
    }

    /**
     * Does invoking this command again DO something again, even when the service
     * already reads the state it produces?
     *
     * ⚠ "ALREADY IN THAT STATE" IS ONLY A REASON TO SKIP A COMMAND THAT SETS A
     * STATE. Turning on a light that is on is genuinely nothing; playing a sound
     * on a speaker that is already sounding is a SECOND SOUND, and the queue that
     * would have held it is never reached. Play declares result 'static' → On
     * because that is honestly what it leaves behind, and the short-circuit read
     * that as "nothing to do" — so an alert arriving during a siren was silently
     * dropped, which is the opposite of what §2.7's "everything else queues"
     * promises.
     *
     * ★ A FACT PER COMMAND, NOT A HEURISTIC. It is tempting to derive this ("a
     * static command that takes arguments cannot be judged by its state alone"),
     * and that would even be right for Play — but LockDoor with a PIN would then
     * be re-sent to a locked door for no reason. The catalog is where a command
     * says what it is, so the catalog is where this is stated.
     */
    isRepeatableCommand(cluster_cid, command_name) {
        const { protocol, cluster_id } = parseId(cluster_cid);
        const cmdDict = this.app.Dictionaries.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {};
        return !!Object.values(cmdDict).find(c => c.name === command_name)?.is_repeatable;
    }

    /**
     * May a PERSON send this command from a control? The catalog's
     * `is_operable` (migration 3064) — what the app's toggles, state buttons,
     * sliders and colour control send, and nothing else. A command the catalog
     * does not know, on a protocol that does not exist, is not operable.
     *
     * ★ ASKED OF A PERSON'S RAW COMMAND ONLY (command/Endpoint.js), never here
     * in processClusterCommand: routines, watches, kits and the server's own
     * sends choose their commands themselves, and a routine is authored by
     * someone who already holds routine.author.
     *
     * @param {string} cluster_cid
     * @param {string} command_name
     * @returns {boolean}
     */
    isOperableCommand(cluster_cid, command_name) {
        const { protocol, cluster_id } = parseId(cluster_cid);
        const cmdDict = this.app.Dictionaries?.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {};
        return !!Object.values(cmdDict).find(c => c.name === command_name)?.is_operable;
    }

    /**
     * May a PERSON write this attribute from a control? The attribute half of
     * isOperableCommand — the mode picker and the thermostat's setpoints.
     *
     * @param {string} cluster_cid
     * @param {number|string} attribute_id
     * @returns {boolean}
     */
    isOperableAttribute(cluster_cid, attribute_id) {
        const { protocol, cluster_id } = parseId(cluster_cid);
        return !!this.app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id]?.is_operable;
    }

    /** Which of two commands reaching the SAME state should be the button. */
    _isMoreSpecificCommand(Cmd_, Other_) {
        const gated = !!Cmd_.required_feature, other_gated = !!Other_.required_feature;
        if (gated !== other_gated) return gated;
        return Cmd_.command_id > Other_.command_id;
    }

    /**
     * Resolve the full effect set a command produces: the primary outcome (the
     * attribute its confirmation awaits) plus any sibling effects the adapter
     * declared it also drives (e.g. MoveToLevelWithOnOff → CurrentLevel + OnOff).
     * One list, so processClusterCommand can register confirmation + provenance
     * for every attribute a command touches in a single place.
     *
     * Each effect carries its own initiated_by so a single command can attribute
     * its outcomes to different actors — e.g. a curve-driven On→MoveToLevelWithOnOff
     * records the brightness change as 'curve' while the on/off change keeps the
     * routine/watch that issued it. The primary takes primaryInitiatedBy (the
     * curve override) when given, else the command's origin; each side effect takes
     * its own declared initiated_by, else the command's origin.
     *
     * @param {string}      cluster_cid        the resolved target cluster
     * @param {object|null} primary            resolveCommandExpectedValue result, or null
     * @param {Array<{cluster_cid, command_name, params?, initiated_by?}>} sideEffects
     * @param {string}      commandInitiatedBy the command's origin actor
     * @param {string|null} primaryInitiatedBy override for the primary effect, or null
     * @returns {Array<{cluster_cid, attribute_id, expected_value, primary, initiated_by}>}
     */
    _buildCommandEffects(cluster_cid, primary, sideEffects = [], commandInitiatedBy = null, primaryInitiatedBy = null) {
        const effects = [];
        if (primary) {
            effects.push({ cluster_cid, attribute_id: primary.attribute_id, expected_value: primary.expected_value, primary: true, initiated_by: primaryInitiatedBy ?? commandInitiatedBy });
        }
        for (const se of sideEffects) {
            const seExpected = this.resolveCommandExpectedValue(se.cluster_cid, se.command_name, se.params ?? {});
            if (seExpected) {
                effects.push({ cluster_cid: se.cluster_cid, attribute_id: seExpected.attribute_id, expected_value: seExpected.expected_value, primary: false, initiated_by: se.initiated_by ?? commandInitiatedBy });
            }
        }
        return effects;
    }

    /**
     * Send a cluster command to a device via the correct protocol adapter.
     *
     * @param {string}  cluster_cid  - Composite cluster ID
     * @param {string}  command_name - Protocol command name (e.g. 'Toggle', 'On')
     * @param {*|null}  value        - Optional value parameter
     * @param {string}  source       - 'client' | 'routine'
     */
    /**
     * Log and throw the rejection for a command/write aimed at an offline node.
     * The log level follows the node's importance: benign means offline is
     * normal (WARN); other levels log ERROR. The thrown error is tagged
     * (code, importance) so callers like Routine can tell an expected offline
     * failure from a real one.
     *
     * @param {string} fn_name  caller name for the log category
     * @param {string} what     description of the rejected operation
     * @param {string} node_cid
     */
    async _throwNodeOffline(fn_name, what, node_cid) {
        const err = await this.offlineError(node_cid);
        log(this.app, levelOfResponse(err.importance) < LEVEL.SERIOUS ? 'WARN' : 'ERROR', `DeviceService.${fn_name}`,
            `${what} rejected — node is offline: ${node_cid}`);
        // Named the device and the operation above — SocketHub re-throws
        // this to the client without logging a vaguer copy of it.
        throw markReported(err);
    }

    /**
     * The error an operation on an unreachable target fails with, tagged
     * (code, importance). THE one builder: the routine engine's reachability
     * check before a step throws this same error, so a target already offline
     * and one that drops while the step is sent are judged by one rule
     * (RunReport.isExpectedOfflineSkip).
     *
     * @param {string} cid - a node cid or anything below it
     * @returns {Promise<Error>}
     */
    async offlineError(cid) {
        const node_cid = nodeCidOf(cid) ?? cid;
        const row  = await this.app.Database.get(
            `SELECT importance FROM node WHERE node_cid = ?`, [node_cid]);
        const err = new Error(`Node is offline: ${node_cid}`);
        err.code       = 'NODE_OFFLINE';
        err.importance = row?.importance ?? DEFAULT_RESPONSE;
        return err;
    }

    /**
     * Map a command's mechanism (source) + routine execution context to the
     * origin actor recorded as initiated_by on the command and its state-change
     * echo. 'client' is a direct UI action; 'timer' an ad-hoc timer; everything
     * else is engine work whose finer origin (watch / mode / manual run) is
     * carried on context.origin.
     */
    _deriveInitiatedBy(source, context) {
        if (source === 'client') return ORIGIN.UI;
        if (source === 'timer')  return ORIGIN.TIMER;
        return context?.origin ?? ORIGIN.ROUTINE;
    }

    // ------------------------------------------------------------------------
    // USER OVERRIDE
    // ------------------------------------------------------------------------
    // Don't fight the user: when someone sets an on/off service by hand, routine/
    // watch/mode control of that service is suppressed. Enforcement lives at the
    // two command chokepoints below (processClusterCommand + writeClusterAttribute),
    // the sole callers of the adapter's send/write. Origin is read from
    // initiated_by: {watch, routine, mode} are suppressed; {ui, physical, timer}
    // pass. Two modes, selected per service (and resolved from user_override_seconds):
    //
    //   TIMER  (> 0 seconds): suppression for a fixed window, then auto-release.
    //                         Rides the 'override' timer in App.Timer.
    //   TOGGLE (OVERRIDE_TOGGLE sentinel): an indefinite latch armed only when the
    //                         user COUNTERMANDS the last routine state, released
    //                         when they flip the service back. No clock; the latch
    //                         lives in OVERRIDE_HELD and persists across restart.
    //
    // A toggle hold can also drive a per-service indicator (e.g. a night light) on
    // while held and off on release, and broadcasts OVERRIDE_HOLD_CHANGED so the
    // home screen and any future watch can react to it.

    /** initiated_by values that a user override suppresses. 'curve-follow' is the
     *  standing curve re-assertion (App.CurveFollower) — an autonomous actor, so it
     *  yields to a held service. (The one-shot activation swap uses 'curve', which
     *  is NOT suppressed: it only ever completes a manual/routine on the user just
     *  asked for.)
     *
     *  ⚠ 'alert' IS DELIBERATELY ABSENT, and it is the one omission worth stating.
     *  The override exists so routine control does not fight a user over a
     *  service's ongoing STATE — a light they turned off staying off. An alert is
     *  not control of a device; it is the system telling a person something they
     *  asked to be told, and it reaches them THROUGH a device. Suppressing it
     *  would mean someone who once silenced a speaker never hears the smoke
     *  alarm. Alerts already carry their own policy — severity, quiet hours,
     *  channels — and that is where "should this be heard now" is decided.
     *
     *  ★ THAT EXCLUSION IS NOW A BELT BESIDE BRACES, not the mechanism. It said
     *  "a speaker is not the kind of thing an override protects" using the only
     *  vocabulary available at the time — WHO sent the command. Migration 2032
     *  states the same fact where it belongs, on the TYPE
     *  (endpoint_type_dict.is_overridable, checked by _isOverridableService
     *  below), so the answer no longer depends on an alert being recognisable as
     *  an alert. That is what lets alerts become routines without a held speaker
     *  swallowing the leak alarm. */
    static _AUTONOMOUS_ORIGINS = [ORIGIN.WATCH, ORIGIN.SCHEDULE_DO, ORIGIN.ROUTINE, ORIGIN.MODE, ORIGIN.CURVE_FOLLOW];

    /** user_override_seconds sentinel selecting the indefinite toggle latch. */
    static OVERRIDE_TOGGLE = -1;

    /**
     * Whether a command from `initiated_by` to `cluster_cid` should be skipped
     * because the service is under a user override — either an active toggle hold
     * or a timer window. Logs the skip.
     *
     * @param {string} cluster_cid
     * @param {string} initiated_by
     * @returns {boolean}
     */
    _isSuppressedByOverride(cluster_cid, initiated_by) {
        if (!DeviceService._AUTONOMOUS_ORIGINS.includes(initiated_by)) return false;
        if (!this.isOverridableService(cluster_cid)) return false;

        // The override is keyed on the service's on/off cluster, but an autonomous
        // command can land on a sibling cluster of the same service — e.g. Matter
        // swaps an "On" into MoveToLevelWithOnOff on the LevelControl cluster, which
        // would still turn the service on. Resolve back to the on/off cluster so the
        // held state is found no matter which cluster of the service is targeted.
        const { endpoint_cid } = parseId(cluster_cid);
        const onOffCid = this.getOnOffClusterCid(endpoint_cid) ?? cluster_cid;

        const held = !!this.OVERRIDE_HELD[onOffCid];
        if (!held && !this.app.Timer?.getActiveOverride(onOffCid)) return false;

        log(this.app, 'INFO', 'DeviceService',
            `Command to ${cluster_cid} suppressed — user override ${held ? 'hold' : 'window'} active (origin: ${initiated_by})`);
        return true;
    }

    /**
     * The endpoint type behind any protocol cid at endpoint depth or deeper, as
     * `{ protocol, endpoint_type_id }`, or null when the cid names no indexed
     * service. The one resolution shared by the two type-flag questions below.
     *
     * ⚠ A GROUP CID RESOLVES TO NULL — it is not a protocol cid and has no
     * endpoint. Callers holding a group expand it to members and ask per member;
     * the group-shaped question does not belong here, the same way it does not
     * live in isTargetAvailable.
     *
     * @param {string} cid - endpoint_cid or deeper
     * @returns {{protocol: string, endpoint_type_id: number}|null}
     */
    _serviceTypeOf(cid) {
        if (!cid) return null;
        const { protocol, endpoint_cid } = parseId(cid);
        if (!endpoint_cid) return null;
        const endpoint_type_id = this.getEndpoint(endpoint_cid)?.endpoint_type_id;
        if (endpoint_type_id == null) return null;
        return { protocol, endpoint_type_id };
    }

    /**
     * May a user override hold against autonomous control of this service?
     *
     * ★ THIS IS THE RULE THAT KEEPS AN ALARM AUDIBLE. An override protects a
     * durable state a person chose; a speaker has none, so an override must
     * never suppress a command to one. See the _AUTONOMOUS_ORIGINS comment for
     * why that used to be expressed as an origin exclusion instead.
     *
     * ⚠ FALSE FOR ANYTHING UNRESOLVABLE, and that is the safe direction: a cid
     * that names no indexed service holds no override either way, and the
     * opt-in polarity (migration 2032) means an unseeded type answers false too.
     *
     * @param {string} cid - endpoint_cid or deeper
     * @returns {boolean}
     */
    isOverridableService(cid) {
        const Type_ = this._serviceTypeOf(cid);
        if (!Type_) return false;
        return this.app.Dictionaries.isOverridableType(Type_.protocol, Type_.endpoint_type_id);
    }

    /**
     * Does this service MAKE NOISE — siren, Pi speaker, SpeakerHub?
     *
     * Sibling of isOverridableService and the same lookup; separate because the
     * two sets genuinely differ. A water valve is NOT overridable (a held valve
     * would survive a leak) but it IS an ordinary target a routine may fire
     * without waiting, so one flag could not answer both.
     *
     * @param {string} cid - endpoint_cid or deeper
     * @returns {boolean}
     */
    isAnnunciatorService(cid) {
        const Type_ = this._serviceTypeOf(cid);
        if (!Type_) return false;
        return this.app.Dictionaries.isAnnunciatorType(Type_.protocol, Type_.endpoint_type_id);
    }

    /**
     * True if this cluster is an on/off cluster — i.e. it supports both On and
     * Off commands in the command dictionary. Dictionary-driven and protocol-
     * agnostic: no hardcoded cluster IDs, nothing Matter-specific.
     *
     * @param {string} cluster_cid
     * @returns {boolean}
     */
    isOnOffCluster(cluster_cid) {
        const { protocol, cluster_id } = parseId(cluster_cid);
        const cmds = Object.values(
            this.app.Dictionaries.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {}
        );
        return cmds.some(c => c.name === 'On') && cmds.some(c => c.name === 'Off');
    }

    /**
     * Find the on/off cluster_cid on an endpoint, or null. The override config is
     * stored per service (endpoint); this maps it to the cluster the window,
     * latch and suppression check are keyed on.
     *
     * @param {string} endpoint_cid
     * @returns {string|null}
     */
    getOnOffClusterCid(endpoint_cid) {
        return this.getClustersByEndpoint(endpoint_cid)
            .find(cl => this.isOnOffCluster(cl.cluster_cid))?.cluster_cid ?? null;
    }

    /**
     * Does this cluster take commands while reporting no state? The adapter's
     * answer (ProtocolAdapter.isStateless) — a fact from the device's
     * definition, never a guess from a value not yet reported.
     *
     * @param {string} cluster_cid
     * @returns {boolean}
     */
    isStatelessCluster(cluster_cid) {
        const { protocol } = parseId(cluster_cid);
        return !!this.app.adapterFor(protocol)?.isStateless?.(cluster_cid);
    }

    /**
     * The cluster a PRESS button acts on: an on/off cluster that holds no state,
     * so the only thing to send it is Toggle (a garage opener). Null otherwise —
     * a service with an on/off state gets a power button instead.
     *
     * @param {string} endpoint_cid
     * @returns {string|null}
     */
    getPressClusterCid(endpoint_cid) {
        const cid = this.getOnOffClusterCid(endpoint_cid);
        return cid && this.isStatelessCluster(cid) ? cid : null;
    }

    /**
     * True if this cluster is a level/brightness cluster — i.e. it supports the
     * MoveToLevel command. Dictionary-driven and protocol-agnostic, mirroring
     * isOnOffCluster: no hardcoded cluster IDs, nothing Matter-specific.
     *
     * @param {string} cluster_cid
     * @returns {boolean}
     */
    isLevelCluster(cluster_cid) {
        const { protocol, cluster_id } = parseId(cluster_cid);
        const cmds = Object.values(
            this.app.Dictionaries.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {}
        );
        return cmds.some(c => c.name === 'MoveToLevel');
    }

    /**
     * Find the level/brightness cluster_cid on an endpoint, or null if the service
     * is not dimmable. The twin of getOnOffClusterCid.
     *
     * @param {string} endpoint_cid
     * @returns {string|null}
     */
    getLevelClusterCid(endpoint_cid) {
        return this.getClustersByEndpoint(endpoint_cid)
            .find(cl => this.isLevelCluster(cl.cluster_cid))?.cluster_cid ?? null;
    }

    /** Curve percent (0–100) → raw canonical level (1–254). 0% is handled as Off
     *  upstream, so a value reaching here is always positive — never raw 0 (off).
     *  The canonical level scale is protocol-neutral; adapters translate it to
     *  their own wire units (e.g. YoLink's 0–100 brightness) in sendClusterCommand. */
    _levelPercentToRaw(pct) {
        return Math.max(1, Math.min(254, Math.round((Number(pct) / 100) * 254)));
    }

    /** How long a curve-driven brightness change should take to ramp, in ms.
     *  Curve changes are ambient, not interactive, so a slow fade reads better
     *  than a snap. The value is protocol-neutral (milliseconds); each adapter
     *  renders it to its own wire unit (Matter → TransitionTime tenths-of-a-
     *  second) in sendClusterCommand — no Matter specifics leak up here. */
    static _CURVE_TRANSITION_MS = 5000;

    /** Build the protocol-neutral level-set payload for a curve-driven change:
     *  the canonical level plus the standing curve ramp duration. One helper so
     *  all curve call sites stay identical. Adapters translate both fields. */
    _levelCurveValue(level) {
        return {
            level:         this._levelPercentToRaw(level),
            transition_ms: DeviceService._CURVE_TRANSITION_MS,
        };
    }

    /** Normalise a resolved on/off value to 'on' | 'off', or null if neither. */
    _onOffState(new_value) {
        const s = String(new_value).toLowerCase();
        return (s === 'on' || s === 'off') ? s : null;
    }

    /**
     * Resolve a service's override setting (seconds). NULL — never set — is Off:
     * there is no house-wide default, so a service holds only when someone
     * chose that for it.
     *   0 → off · OVERRIDE_TOGGLE → toggle latch · > 0 → timer window seconds
     *
     * @param {string} cluster_cid
     * @returns {Promise<number>}
     */
    async _resolveOverrideSeconds(cluster_cid) {
        const { endpoint_cid } = parseId(cluster_cid);
        const row = await this.app.Database.get(
            `SELECT user_override_seconds FROM service_settings WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        return row?.user_override_seconds ?? 0;
    }

    /**
     * Would a manual change to this service engage a hold? True only when all
     * three hold: it is an on/off service, its TYPE is overridable, and its mode
     * is anything but Off (NULL, never set, is Off — as in _resolveOverrideSeconds).
     *
     * ★ THE SERVICE, NOT JUST THE VALUE. This used to look at the mode alone, so
     * with the (since removed) house-wide default on it answered true for a
     * speaker or a sensor that can never hold. Its only consumer then was a row inside a card that had
     * already gated on type, so nothing showed it; once the device page drew a
     * hold icon from it, the loose answer would have put the icon on everything.
     * Same two gates handleUserOnOffChange arms behind, so the projection and the
     * runtime cannot disagree.
     *
     * @param {string}      endpoint_cid
     * @param {number|null} user_override_seconds  the raw per-service setting
     * @returns {boolean}
     */
    overrideEngagesHold(endpoint_cid, user_override_seconds) {
        if (!this.getOnOffClusterCid(endpoint_cid)) return false;
        if (!this.isOverridableService(endpoint_cid)) return false;
        return (user_override_seconds ?? 0) !== 0;
    }

    /**
     * Is anything autonomous wired to control this service? The user override only
     * exists to stop an routine from undoing a manual change, so if nothing can
     * act on this service there is nothing to suppress and no override should arm.
     *
     * Counts (inclusive — under-counting would silently drop the user's protection):
     *  1. an assigned level curve — App.CurveFollower re-asserts it on the clock
     *     (and a 0% row switches the service off), which is exactly the fight the
     *     override exists to stop, with no routine or watch involved,
     *  2. a routine action targeting this on/off cluster or any cluster on its
     *     endpoint (target_cid = cluster_cid or endpoint_cid.%),
     *  3. a routine action targeting a group this cluster belongs to, and
     *  4. a watch on this service, or on a group it belongs to, whose Run reaches
     *     an action on '@watch' — "if it's left on, turn IT off" drives the
     *     service without any routine naming it. Through Run Routine too: the
     *     nested routine inherits the firing source.
     *
     * ★ A watch that only READS the service is not a driver: "when it turns on,
     *   notify me" has nothing to suppress, and counting it armed a hold that sat
     *   on Active Timers and lit its indicator while holding nothing back.
     * ★ Disabled routines and watches COUNT. Switching off the thing the override
     *   protects against for a while is not the same as it not existing.
     * ★ The behaviors page asks the same question to decide whether to show the
     *   User Override card (its Controls lens, behavior.js) — change both.
     *
     * @param {string} cluster_cid  the on/off cluster the user just set
     * @returns {Promise<boolean>}
     */
    async _serviceHasRoutineTarget(cluster_cid) {
        const { endpoint_cid } = parseId(cluster_cid);
        const endpointLike = `${endpoint_cid}.%`;

        // 1. A level curve the service follows. Checked first — it's an in-memory
        //    lookup, and it's the one autonomous actor that needs no wiring at all.
        if (this.LEVEL_CURVE_CIDS?.[endpoint_cid]) return true;

        // 2. A routine action targeting this service directly.
        const directRoutine = await this.app.Database.get(
            `SELECT 1 FROM routine_action
             WHERE target_cid = ? OR target_cid LIKE ?
             LIMIT 1`,
            [cluster_cid, endpointLike]
        );
        if (directRoutine) return true;

        // 3. A routine action targeting a group this cluster is a member of.
        const groupCids = this.app.Group.getGroupsContaining(cluster_cid)
            .map(g => g.cluster_group_cid);
        if (groupCids.length > 0) {
            const placeholders = groupCids.map(() => '?').join(', ');
            const groupRoutine = await this.app.Database.get(
                `SELECT 1 FROM routine_action
                 WHERE target_cid IN (${placeholders})
                 LIMIT 1`,
                groupCids
            );
            if (groupRoutine) return true;
        }

        // 4. A watch fired by this service (or a group it is in) whose Run
        //    reaches an '@watch' action, following run_routine links.
        const sourceMatch = ['(s.target_cid LIKE ?)'];
        const sourceArgs  = [endpointLike];
        for (const g of groupCids) {
            sourceMatch.push(`(s.target_type = 'group' AND (s.target_cid = ? OR s.target_cid LIKE ?))`);
            sourceArgs.push(g, `${g}:%`);
        }
        const firerRoutine = await this.app.Database.get(
            `WITH RECURSIVE reach(routine_cid) AS (
                 SELECT a.action_cid
                 FROM action a
                 JOIN watch_source s ON s.source_cid = a.owner_cid
                 WHERE s.fire_mode <> 'schedule_do'
                   AND (${sourceMatch.join(' OR ')})
                 UNION
                 SELECT ra.target_routine_cid
                 FROM routine_action ra
                 JOIN reach r ON r.routine_cid = ra.routine_cid
                 WHERE ra.action_type = ? AND ra.target_routine_cid IS NOT NULL
             )
             SELECT 1 FROM routine_action ra
             JOIN reach r ON r.routine_cid = ra.routine_cid
             WHERE ra.target_cid = ?
             LIMIT 1`,
            [...sourceArgs, STEP.RUN_ROUTINE, TARGET.WATCH]
        );
        return !!firerRoutine;
    }

    /**
     * Record the on/off state an autonomous actor (watch/routine/mode) just set.
     * This is the reference toggle mode countermands against. Called from Event on
     * autonomous on/off changes.
     *
     * @param {string} cluster_cid
     * @param {*}      new_value
     */
    recordAutoOnOffState(cluster_cid, new_value) {
        const state = this._onOffState(new_value);
        if (state) this.LAST_AUTO_STATE[cluster_cid] = state;
    }

    /**
     * Handle a user (physical/ui) on/off change: release an active toggle hold if
     * the user flipped back, otherwise arm the configured override (timer window
     * or toggle latch). Called from Event BEFORE watch evaluation so a routine
     * this very change would fire can't beat the suppression.
     *
     * @param {string} cluster_cid   the on/off cluster the user just set
     * @param {*}      new_value     resolved new state
     * @param {string} [initiated_by='physical']  the acting origin ('physical' | 'ui'),
     *                 recorded on the hold's audit event
     */
    async handleUserOnOffChange(cluster_cid, new_value, initiated_by = ORIGIN.PHYSICAL) {
        if (!this.isOnOffCluster(cluster_cid)) return;

        const state = this._onOffState(new_value);
        if (!state) return;

        // An active toggle hold releases the moment the user flips the service off
        // its held state (the "toggle it back" gesture). While held, we leave
        // arming/timers alone — the user is already in control.
        const held = this.OVERRIDE_HELD[cluster_cid];
        if (held) {
            if (state !== held.held_state) await this.releaseHold(cluster_cid, 'user');
            return;
        }

        // A type that cannot be overridden never arms. Suppression already
        // refuses it (_isSuppressedByOverride), so a hold armed here would sit
        // on Active Timers and light its indicator while suppressing nothing.
        // Below the release above on purpose: a latch stranded by a type flip
        // must still let go when the user flips it back.
        if (!this.isOverridableService(cluster_cid)) return;

        // Nothing autonomous can fight the user on this service — no curve,
        // routine, group routine, or '@watch' Run reaches it — so there is
        // nothing to suppress. Skip
        // arming the override entirely (no timer window, no toggle latch).
        if (!(await this._serviceHasRoutineTarget(cluster_cid))) return;

        const seconds = await this._resolveOverrideSeconds(cluster_cid);

        if (seconds === DeviceService.OVERRIDE_TOGGLE) {
            // Toggle mode arms only on a COUNTERMAND — a manual flip contradicting
            // the last state an routine set. With no prior routine state
            // there is nothing to fight, so a plain manual touch never latches
            // (this is what prevents a one-time touch locking routines out).
            //
            // A 0 curve is itself a STANDING automatic "off" assertion (presence
            // etc. will keep sending Off), so a manual on during a 0 window is
            // always a countermand even before any Off has fired — treat the
            // curve's intent as the last-auto state so the latch engages and
            // routine can't immediately undo the user.
            const { endpoint_cid } = parseId(cluster_cid);
            const curveIntent = this.getConfiguredLevel(endpoint_cid) === 0 ? 'off' : null;
            const lastAuto    = this.LAST_AUTO_STATE[cluster_cid] ?? curveIntent;
            if (lastAuto && state !== lastAuto) await this.engageHold(cluster_cid, state, initiated_by);
            return;
        }

        if (seconds > 0) {
            await this.app.Timer.armOverride(cluster_cid, seconds, state);
            // A timed window is a hold too, so it drives the same indicator as a
            // toggle latch — on for the duration, off when the window ends (see
            // onOverrideWindowEnded, called back from Timer on expiry/cancel).
            const { endpoint_cid } = parseId(cluster_cid);
            await this._fireIndicator(endpoint_cid, true);
            this._logHoldEvent(cluster_cid, true, { mode: 'timer', held_state: state, seconds, initiated_by });
        }
        // seconds === 0 → override disabled for this service.
    }

    /**
     * Follow-up after a manual on: if the service has a configured level curve,
     * set the brightness to the configured value (the service is already on, so the
     * adapter sends a plain level set — no on/off). Fires only on a physical/ui on;
     * a later manual dim is a change on a different cluster and is left alone. The
     * adapter uses a non-suppressed origin so the user-override guard doesn't eat it.
     *
     * A 0 curve resolves to null here (see getConfiguredLevelForActivation) so a
     * human switching the light on during a 0 window is left to come up at its
     * natural level rather than being yanked back off.
     */
    async applyConfiguredLevelOnPhysicalOn(cluster_cid, new_value, initiated_by) {
        if (!this.isOnOffCluster(cluster_cid)) return;
        if (this._onOffState(new_value) !== 'on') return;

        const { endpoint_cid } = parseId(cluster_cid);
        const level = this.getConfiguredLevelForActivation(endpoint_cid, initiated_by);
        if (level == null) return;

        const levelClusterCid = this.getLevelClusterCid(endpoint_cid);
        if (!levelClusterCid) return;   // not dimmable

        try {
            // The service is already on, so a plain MoveToLevel suffices (no on/off).
            // Origin 'curve' is non-autonomous, so the user-override guard passes it
            // (this follows a manual on) and the change shows the curve icon in the
            // log. Protocol-neutral — the adapter renders it to the wire.
            await this.processClusterCommand(
                levelClusterCid, 'MoveToLevel',
                this._levelCurveValue(level),
                'system', { origin: ORIGIN.CURVE }
            );
        } catch (e) {
            log(this.app, 'DEBUG', 'DeviceService',
                `Level follow-up after physical on failed for ${endpoint_cid}: ${e.message}`);
        }
    }

    /**
     * Curve FOLLOW: re-assert a service's curve value as the clock crosses into a
     * new curve row while the service is already ON. The standing counterpart to
     * applyConfiguredLevelOnPhysicalOn (which resolves the curve once, at turn-on);
     * called by App.CurveFollower at each row edge. The follow rules:
     *
     *   • Only shapes a service that is already on — a rising curve NEVER turns an
     *     off service on (that stays a manual/routine action).
     *   • A 0% row turns an on service OFF.
     *   • Uses the autonomous 'curve-follow' origin, so the user-override guard in
     *     processClusterCommand suppresses it on a held service — a manual hold
     *     always wins, including over the 0 = off.
     *
     * @param {string} endpoint_cid
     */
    async applyLevelCurveFollow(endpoint_cid) {
        const onOffCid = this.getOnOffClusterCid(endpoint_cid);
        if (!onOffCid) return;                    // not an on/off service
        if (!this._isServiceOn(onOffCid)) return; // never self-on: only follow while on

        const level = this.getConfiguredLevel(endpoint_cid);   // percent 0–100 | null
        if (level == null) return;                // no curve / unresolvable → leave alone

        try {
            // 0% ⇒ turn the service off. The override guard still lets a manual hold
            // win (it resolves this command back to the on/off cluster to find the hold).
            if (level === 0) {
                await this.processClusterCommand(onOffCid, 'Off', null, 'system', { origin: ORIGIN.CURVE_FOLLOW });
                return;
            }

            const levelClusterCid = this.getLevelClusterCid(endpoint_cid);
            if (!levelClusterCid) return;         // not dimmable → nothing to track

            // Already on, so a plain level set suffices (no on/off).
            await this.processClusterCommand(
                levelClusterCid, 'MoveToLevel',
                this._levelCurveValue(level),
                'system', { origin: ORIGIN.CURVE_FOLLOW }
            );
        } catch (e) {
            log(this.app, 'DEBUG', 'DeviceService',
                `Curve follow failed for ${endpoint_cid}: ${e.message}`);
        }
    }

    /** Current on/off state of a service's on/off cluster → true if on. Reads the
     *  cluster's live OnOff attribute against the 'On' command's expected value,
     *  so it stays dictionary-driven and protocol-neutral (no hardcoded ids). */
    _isServiceOn(onOffCid) {
        const expected = this.resolveCommandExpectedValue(onOffCid, 'On', {});
        if (!expected) return false;
        const current = this.CLUSTERS[onOffCid]?.getAttribute(expected.attribute_id);
        return String(current) === expected.expected_value;
    }

    /** Endpoint_cids that follow `curve_cid` as their level curve (fan-out target
     *  for App.CurveFollower). */
    endpointsForLevelCurve(curve_cid) {
        return Object.entries(this.LEVEL_CURVE_CIDS)
            .filter(([, cid]) => cid === curve_cid)
            .map(([endpoint_cid]) => endpoint_cid);
    }

    /**
     * Engage an indefinite toggle hold: latch the held state, persist it (survives
     * restart), switch the configured indicator on, and broadcast the change.
     *
     * @param {string} cluster_cid
     * @param {string} state  'on' | 'off' the user is being held at
     */
    /**
     * Record an override-hold transition in the audit log so it appears in the
     * per-service event timeline alongside the value changes. One writer for both
     * hold modes (toggle latch + timed window); fire-and-forget via EventLog.
     *
     * The hold is keyed on the on/off cluster, so target_cid = cluster_cid — it
     * matches the endpoint prefix the event-log query scopes by.
     *
     * @param {string}  cluster_cid       on/off cluster the hold is keyed on
     * @param {boolean} engaged           true = engaged, false = released
     * @param {object}  [info]
     * @param {string}  [info.mode]         'toggle' | 'timer'
     * @param {string}  [info.held_state]   'on' | 'off' (engage)
     * @param {number}  [info.seconds]      window length (timed engage)
     * @param {string}  [info.reason]       release reason ('expired' | 'cancelled' | 'user')
     * @param {string}  [info.initiated_by] acting origin for an engage ('physical' | 'ui')
     */
    _logHoldEvent(cluster_cid, engaged, info = {}) {
        const { mode, held_state = null, seconds = null, reason = null, initiated_by = null } = info;
        // Timer expiry is the system letting go; every other transition is the user.
        const byTimer = reason === 'expired';
        const metadata = { mode };
        if (held_state) metadata.held_state = held_state;
        if (seconds)    metadata.seconds    = seconds;
        if (reason)     metadata.reason     = reason;
        this.app.EventLog?.record({
            event_type:   LOG_EVENT.OVERRIDE_HOLD,
            source:       byTimer ? 'system' : 'user',
            target_cid:   cluster_cid,
            new_value:    engaged ? 'engaged' : 'released',
            initiated_by: engaged ? (initiated_by ?? ORIGIN.PHYSICAL) : (byTimer ? ORIGIN.TIMER : ORIGIN.PHYSICAL),
            metadata,
        });
    }

    async engageHold(cluster_cid, state, initiated_by = ORIGIN.PHYSICAL) {
        const { endpoint_cid } = parseId(cluster_cid);
        const held_since = new Date().toISOString();
        this.OVERRIDE_HELD[cluster_cid] = { held_state: state, held_since };

        await this.app.Database.run(
            `INSERT INTO service_settings (endpoint_cid, override_held, override_held_state, override_held_since)
             VALUES (?, 1, ?, ?)
             ON CONFLICT(endpoint_cid) DO UPDATE SET
                 override_held       = 1,
                 override_held_state = excluded.override_held_state,
                 override_held_since = excluded.override_held_since`,
            [endpoint_cid, state, held_since]
        );

        log(this.app, 'INFO', 'DeviceService',
            `User override hold engaged on ${cluster_cid} (held ${state}) — routines suppressed until the user flips it back`);

        await this._fireIndicator(endpoint_cid, true);
        this._logHoldEvent(cluster_cid, true, { mode: 'toggle', held_state: state, initiated_by });

        this.app.broadcastEvent(EVENTS.OVERRIDE_HOLD_CHANGED, {
            cluster_cid, endpoint_cid, active: true, held_state: state, held_since,
        });
    }

    /**
     * Release an active toggle hold (user flipped back, or manual release from the
     * home screen): clear the latch, persist, switch the indicator off, broadcast.
     *
     * @param {string} cluster_cid
     * @param {string} [reason='user']
     * @returns {Promise<boolean>} true if a hold was active and cleared
     */
    async releaseHold(cluster_cid, reason = 'user') {
        if (!this.OVERRIDE_HELD[cluster_cid]) return false;

        const { endpoint_cid } = parseId(cluster_cid);
        delete this.OVERRIDE_HELD[cluster_cid];

        await this.app.Database.run(
            `UPDATE service_settings SET override_held = 0, override_held_state = NULL, override_held_since = NULL
             WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );

        log(this.app, 'INFO', 'DeviceService',
            `User override hold released on ${cluster_cid} (reason: ${reason}) — routines may control it again`);

        await this._fireIndicator(endpoint_cid, false);
        this._logHoldEvent(cluster_cid, false, { mode: 'toggle', reason });

        this.app.broadcastEvent(EVENTS.OVERRIDE_HOLD_CHANGED, {
            cluster_cid, endpoint_cid, active: false,
        });
        return true;
    }

    /**
     * A timed override window on `cluster_cid` has ended (expired or cancelled) —
     * switch its hold indicator off. The timer window is the suppression state for
     * timed mode (there is no OVERRIDE_HELD latch), so this only mirrors the
     * indicator; Timer calls it back from the two window-end paths. A re-arm is
     * skipped there so the indicator stays on across it.
     *
     * @param {string} cluster_cid  the on/off cluster the window was keyed on
     * @param {string} [reason='expired']  'expired' (ran out) | 'cancelled' (ended early)
     */
    async onOverrideWindowEnded(cluster_cid, reason = 'expired') {
        const { endpoint_cid } = parseId(cluster_cid);
        await this._fireIndicator(endpoint_cid, false);
        this._logHoldEvent(cluster_cid, false, { mode: 'timer', reason });
    }

    /**
     * Forget a service's hold indicator — called when its override is saved to a
     * mode that engages no hold (overrideEngagesHold false: Off, or a type that
     * cannot be held). An indicator only means something while a hold can run;
     * left saved it did nothing, yet still listed as a used-by on the indicator
     * service's page, with no card left to clear it from (migration 3022).
     *
     * ★ A hold or window already running when the mode goes Off keeps running
     * until it ends, as before. Its indicator is switched off FIRST: the release
     * reads the indicator from the table, so clearing it unlit would leave the
     * light on for good.
     *
     * @param {string} endpoint_cid
     * @returns {Promise<boolean>} true if an indicator was set and is now cleared
     */
    async dropOverrideIndicator(endpoint_cid) {
        const row = await this.app.Database.get(
            `SELECT override_indicator_cid FROM service_settings WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        if (!row?.override_indicator_cid) return false;

        const onOffCid = this.getOnOffClusterCid(endpoint_cid);
        if (onOffCid && (this.OVERRIDE_HELD[onOffCid] || this.app.Timer?.getActiveOverride(onOffCid))) {
            await this._fireIndicator(endpoint_cid, false);
        }
        await this.app.Database.run(
            `UPDATE service_settings SET override_indicator_cid = NULL WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        return true;
    }

    /**
     * Switch a service's configured hold indicator on or off. No-op when none is
     * set. Commanded with a non-autonomous origin so it is never itself suppressed.
     *
     * ★ The column names the SERVICE (or group) that was picked; its on/off
     * cluster is found here, now. It once held the cluster, so the app could name
     * the choice only by finding that cluster in the live device list, and a
     * device missing from memory showed as a raw cid (migration 4013).
     *
     * @param {string}  endpoint_cid  the held service
     * @param {boolean} on
     */
    async _fireIndicator(endpoint_cid, on) {
        const row = await this.app.Database.get(
            `SELECT override_indicator_cid FROM service_settings WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        const target_cid = row?.override_indicator_cid;
        if (!target_cid) return;

        const command = on ? 'On' : 'Off';

        // Never the held service itself: switching it would undo what the hold
        // protects. Saving refuses it, but a group can gain the service as a member
        // after it was picked, and a row may predate the refusal. Silent: nothing is
        // left for anyone to fix.
        const isHeld = cid => parseId(cid).endpoint_cid === endpoint_cid;

        try {
            if (isGroupCid(target_cid)) {
                for (const member_cid of this.app.Group?.getGroup(target_cid)?.members ?? []) {
                    if (isHeld(member_cid)) continue;
                    await this.processClusterCommand(member_cid, command, null, 'override', { origin: ORIGIN.INDICATOR });
                }
                return;
            }
            if (isHeld(target_cid)) return;
            const on_off_cid = this.getOnOffClusterCid(target_cid);
            if (!on_off_cid) {
                log(this.app, 'WARN', 'DeviceService',
                    `Override hold indicator ${target_cid} cannot be switched ${command}: it is not available`);
                return;
            }
            await this.processClusterCommand(on_off_cid, command, null, 'override', { origin: ORIGIN.INDICATOR });
        } catch (error) {
            log(this.app, 'ERROR', 'DeviceService',
                `Override hold indicator ${command} failed on ${target_cid}: ${error.message}`);
        }
    }

    /**
     * Active toggle holds, projected for the client (home screen "manual hold"
     * rows). Names are resolved client-side from the cid, as for timers.
     *
     * @returns {Array<{cluster_cid: string, endpoint_cid: string, held_state: string, held_since: string}>}
     */
    listManualHolds() {
        return Object.entries(this.OVERRIDE_HELD).map(([cluster_cid, h]) => ({
            cluster_cid,
            endpoint_cid: parseId(cluster_cid).endpoint_cid,
            held_state:   h.held_state,
            held_since:   h.held_since,
        }));
    }

    /**
     * Every in-memory index that mirrors `service_settings`, read again: override
     * holds, level curves, state verification and out-of-service flags. Boot
     * calls it once the device index is populated, and so does a cid sweep or a
     * re-pair that changed rows underneath (CidReferences.refreshMemory) — one
     * list, so a new index on this table is not loaded at boot and forgotten on
     * a re-pair.
     */
    async loadServiceSettings() {
        await this.loadOverrideHolds();
        await this.loadLevelCurves();
        await this.loadStateVerification();
        await this.loadDisabledServices();
    }

    /**
     * Restore persisted toggle holds into memory at startup. Must run after device
     * sync so the on/off cluster of each held service can be resolved. Called by
     * Server.js alongside Timer.load().
     */
    async loadOverrideHolds() {
        const rows = await this.app.Database.all(
            `SELECT endpoint_cid, override_held_state, override_held_since
             FROM service_settings WHERE override_held = 1`,
            []
        );

        let restored   = 0;
        const unresolved = [];
        for (const row of rows) {
            const cluster_cid = this.getOnOffClusterCid(row.endpoint_cid);
            if (!cluster_cid) {
                // The service is gone, is no longer on/off, or its fabric is not
                // in the index yet. Dropping it silently was indistinguishable
                // from the user's hold never having been saved, so say it —
                // a later sync re-runs this and will pick it up if it resolves.
                unresolved.push(row.endpoint_cid);
                continue;
            }
            this.OVERRIDE_HELD[cluster_cid] = {
                held_state: row.override_held_state,
                held_since: row.override_held_since,
            };
            restored++;
        }

        if (unresolved.length) {
            log(this.app, 'WARN', 'DeviceService',
                `${unresolved.length} user-override hold(s) could not be resolved to an on/off ` +
                `service — not restored: ${unresolved.join(', ')}`);
        }

        // Quiet on the common no-op: this now re-runs after every adapter sync,
        // and an unchanging "0 restored" every time would be noise.
        log(this.app, restored > 0 ? 'INFO' : 'DEBUG', 'DeviceService',
            `${restored} user-override hold(s) restored`);
    }

    // ── Level curves (brightness by time of day) ────────────────────────────

    /** Load each service's assigned curve REFERENCE into memory at startup. */
    async loadLevelCurves() {
        const rows = await this.app.Database.all(
            `SELECT endpoint_cid, level_curve_cid FROM service_settings WHERE level_curve_cid IS NOT NULL`,
            []
        );
        this.LEVEL_CURVE_CIDS = {};
        let loaded = 0;
        for (const row of rows) {
            this.LEVEL_CURVE_CIDS[row.endpoint_cid] = row.level_curve_cid;
            loaded++;
        }
        log(this.app, 'INFO', 'DeviceService', `${loaded} level curve assignment(s) loaded`);
    }

    /** Set/clear a service's assigned curve reference in memory (mirrors the DB). */
    setLevelCurveCid(endpoint_cid, curve_cid) {
        if (curve_cid) this.LEVEL_CURVE_CIDS[endpoint_cid] = curve_cid;
        else delete this.LEVEL_CURVE_CIDS[endpoint_cid];
    }

    // ── State verification (opt-in "Layer 3") ───────────────────────────────

    /** Load each service's opt-in state-verification flag into memory at startup. */
    async loadStateVerification() {
        const rows = await this.app.Database.all(
            `SELECT endpoint_cid FROM service_settings WHERE state_verification = 1`,
            []
        );
        this.STATE_VERIFICATION = {};
        for (const row of rows) this.STATE_VERIFICATION[row.endpoint_cid] = true;
        log(this.app, 'INFO', 'DeviceService', `${rows.length} service(s) with state verification enabled`);
    }

    /** Set/clear a service's state-verification flag in memory (mirrors the DB). */
    setStateVerification(endpoint_cid, on) {
        if (on) this.STATE_VERIFICATION[endpoint_cid] = true;
        else delete this.STATE_VERIFICATION[endpoint_cid];
    }

    /** True when the service has opted in to command state verification. */
    isStateVerified(endpoint_cid) {
        return this.STATE_VERIFICATION[endpoint_cid] === true;
    }

    /** How long a verified service must hold its commanded value before the
     *  command counts as confirmed (config.state_verification_hold_seconds, read
     *  at call time so a save applies to the next command). 0 = the first
     *  matching report confirms it. See Event.awaitStateVerification. */
    stateVerifyHoldSeconds() {
        const secs = Number(this.app.config?.state_verification_hold_seconds);
        return Number.isFinite(secs) && secs >= 0 ? secs : STATE_VERIFY_HOLD_SECONDS_DEFAULT;
    }

    // ── Out of service, per service (migration 2009) ─────────────────────────
    // The node-level twin lives on the indexed Node as `enabled`. These are two
    // INDEPENDENT flags: a device being out of service does not write 0 to its
    // services, so re-enabling it cannot resurrect a service switched off on its
    // own. Every gate reads the OR of the two (see isServiceDisabled callers).
    //
    // Held in memory for the same reason node.enabled is: the gates sit on the
    // command and event hot paths, and a per-command SELECT to decide whether to
    // send a command is not a trade worth making. The map holds only the
    // disabled ones — absence means in service, which is also what a service
    // with no service_settings row at all must mean.

    /** Load the set of services the user has taken out of service, at startup. */
    async loadDisabledServices() {
        const rows = await this.app.Database.all(
            `SELECT endpoint_cid FROM service_settings WHERE enabled = 0`,
            []
        );
        this.DISABLED_SERVICES = {};
        for (const row of rows) this.DISABLED_SERVICES[row.endpoint_cid] = true;
        log(this.app, 'INFO', 'DeviceService', `${rows.length} service(s) out of service`);
    }

    /** Set/clear a service's out-of-service flag in memory (mirrors the DB). */
    setServiceEnabled(endpoint_cid, enabled) {
        if (enabled) delete this.DISABLED_SERVICES[endpoint_cid];
        else this.DISABLED_SERVICES[endpoint_cid] = true;
    }

    /** True when the user has taken THIS SERVICE out of service (node ignored). */
    isServiceDisabled(endpoint_cid) {
        return this.DISABLED_SERVICES[endpoint_cid] === true;
    }

    /**
     * The gate both chokepoints ask: is this cid muted, at either level?
     *
     * Takes any cid at or below an endpoint (endpoint, cluster, attribute) —
     * both callers hold one of the deeper forms, and neither should have to know
     * how to climb. Returns true when the service is out of service OR its node
     * is; the two are independent, so either alone is enough to suppress.
     *
     * @param {string} cid - endpoint_cid or deeper
     * @returns {boolean}
     */
    isMuted(cid) {
        if (!cid) return false;
        const { node_cid, endpoint_cid } = parseId(cid);
        if (!isEnabled(this.getNode(node_cid)?.enabled)) return true;
        return this.isServiceDisabled(endpoint_cid);
    }

    // ── Safety interlocks (migration 2044) ───────────────────────────────────
    // A rule that REFUSES a command unless another service's condition holds:
    // never lock a door that is not closed, never open the valve while the leak
    // sensor is wet. See shared/Interlock.js for why this cannot live on a
    // watch, and migration 2044 for the shape of a rule.
    //
    // Held in memory for the same reason DISABLED_SERVICES is: the gate sits on
    // the command hot path and a per-command SELECT to decide whether to send a
    // command is not a trade worth making. Absence of a key means nothing
    // guards that command, which is also what a house with no rules at all
    // must mean.
    //
    // ★ BOTH CHOKEPOINTS ARE GUARDED — processClusterCommand and
    // writeClusterAttribute — because a service can be driven either way and a
    // guard with one door open is not a guard. Migration 2044 shipped the
    // command half alone and said so here; 2045 added `guard_kind` once the
    // editor showed how a write could be NAMED (ROUTINE_GET_ENDPOINT_ACTIONS
    // already offers commands and writable attributes as one list, each tagged
    // with its kind, so the rule just records which one the user chose).
    //
    // ⚠ THE TWO KINDS ARE SEPARATE NAMESPACES IN THE MAP. That is what stops an
    // interlock on LockDoor from also refusing an attribute write, and it is
    // the reason _interlockKey takes the kind rather than just the name.

    /** Load every interlock rule, at startup, keyed by what it guards. */
    async loadInterlocks() {
        const rows = await this.app.Database.all(
            `SELECT interlock_cid, cluster_cid, guard_kind, command_name, attribute_id,
                    target_cid, comparison_operator, internal_value, threshold_value, enabled
               FROM service_interlock
              ORDER BY evaluation_order, interlock_cid`,
            []
        );

        // Rows are AND-ed, so this ordering is COSMETIC — it decides only which
        // refusal gets reported when more than one rule would block, never
        // whether the command is blocked. That is why the dialects disagreeing
        // about where NULLs sort does not matter here.
        this.INTERLOCKS = {};
        for (const row of rows) {
            const key = interlockKey(row.cluster_cid, row.guard_kind, guardOp(row));
            (this.INTERLOCKS[key] ??= []).push(row);
        }

        log(this.app, 'INFO', 'DeviceService',
            `${rows.length} safety interlock(s) loaded`);
    }

    /**
     * True when any rule guards this service, enabled or not — the device
     * page's Behaviors card shows a lock for it. Read from the in-memory map,
     * which save and delete reload before answering.
     *
     * @param {string} endpoint_cid
     * @returns {boolean}
     */
    hasInterlock(endpoint_cid) {
        const prefix = `${endpoint_cid}.`;
        return Object.values(this.INTERLOCKS ?? {})
            .some(rows => rows.some(r => r.cluster_cid === endpoint_cid || r.cluster_cid?.startsWith(prefix)));
    }

    /**
     * Every rule guarding one service, for its editor. A service's rules are
     * keyed on its clusters; a KIT's Open / Close on the kit cid itself, so
     * both the exact cid and anything under it are its own.
     */
    async getInterlocksFor(endpoint_cid) {
        return await this.app.Database.all(
            `SELECT * FROM service_interlock
              WHERE cluster_cid = ? OR cluster_cid LIKE ? || '.%'
              ORDER BY evaluation_order, interlock_cid`,
            [endpoint_cid, endpoint_cid]
        );
    }

    /**
     * Write a rule and put it into effect, or remove one.
     *
     * ★★ BOTH GO THROUGH loadInterlocks() RATHER THAN PATCHING THE MAP. Patching
     * is what every other in-memory index here does, and it is wrong for this
     * one: the map is keyed by what a rule GUARDS, so editing a rule can move it
     * between keys, and a patch that removes it from the old key and fails to
     * add it to the new one leaves a lock unguarded with the row still sitting
     * in the table looking correct. A full reload is a single small query on a
     * table with one row per rule in the house, and it cannot half-apply.
     *
     * ⚠ THE RELOAD IS AWAITED BEFORE RETURNING, so the client that saved a rule
     * cannot command the service back before the rule it just wrote is live.
     */
    async saveInterlock(row) {
        const interlock_cid = row.interlock_cid ?? buildCid(ENTITY.INTERLOCK);
        await this.app.Database.run(
            `INSERT INTO service_interlock
                 (interlock_cid, cluster_cid, guard_kind, command_name, attribute_id,
                  target_cid, target_type, comparison_operator, internal_value,
                  threshold_value, enabled, evaluation_order, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (interlock_cid) DO UPDATE SET
                 cluster_cid         = excluded.cluster_cid,
                 guard_kind          = excluded.guard_kind,
                 command_name        = excluded.command_name,
                 attribute_id        = excluded.attribute_id,
                 target_cid          = excluded.target_cid,
                 target_type         = excluded.target_type,
                 comparison_operator = excluded.comparison_operator,
                 internal_value      = excluded.internal_value,
                 threshold_value     = excluded.threshold_value,
                 enabled             = excluded.enabled,
                 evaluation_order    = excluded.evaluation_order`,
            [interlock_cid, row.cluster_cid, row.guard_kind ?? 'command',
             row.command_name ?? null, row.attribute_id ?? null,
             row.target_cid, row.target_type ?? 'cluster',
             row.comparison_operator ?? 'eq', row.internal_value ?? null,
             row.threshold_value ?? null, enabledFlag(row.enabled),
             row.evaluation_order ?? null, new Date().toISOString()]
        );
        await this.loadInterlocks();
        return interlock_cid;
    }

    /** Remove a rule and stop enforcing it. */
    async deleteInterlock(interlock_cid) {
        await this.app.Database.run(
            `DELETE FROM service_interlock WHERE interlock_cid = ?`, [interlock_cid]);
        await this.loadInterlocks();
    }

    /**
     * The current value of a condition's target, or the reason it cannot be
     * trusted. THE one reader for every predicate that asks "what does this
     * sensor say right now": safety interlocks, a watch's AND conditions, and
     * (next) a routine's If.
     *
     * ★★ THIS IS WHERE FAIL-CLOSED IS EARNED. The last value a sensor reported
     * stays in CLUSTERS after the sensor goes offline or is taken out of
     * service, so reading the index alone hands the caller a STALE answer — an
     * interlock permitting a lock on the strength of a contact sensor that has
     * been dead for a week, or a watch's AND condition passing on it. Not
     * knowing must read as unknown.
     *
     * ★ THE REASON IS KEPT, not collapsed to null, because "the sensor is not
     * reporting" and "the door is open" send a person to two different places,
     * and a routine's run report has to say which.
     *
     * ⚠ The node offline check further down processClusterCommand is about the
     * WRONG NODE — the lock's, not the sensor's. Nothing else asks whether the
     * condition's own sensor is alive.
     *
     * @param {string} target_cid - attribute cid
     * @returns {{value: *}|{unknown: 'offline'|'out_of_service'|'not_reporting'}}
     */
    /**
     * An attribute's current value as a number, or null when it has none — never
     * reported, offline (an offline node's clusters are dropped from the index),
     * or not a number. For READINGS: a calculated reading's input and a Range's
     * value. Deliberately not readConditionValue, which also refuses a muted
     * service — a reading on a device switched out of service is still true, and
     * the card stays honest about it.
     *
     * @param {string} attribute_cid  cluster_cid.attribute_id
     * @returns {number|null}
     */
    readNumber(attribute_cid) {
        const { cluster_cid, attribute_id } = parseId(attribute_cid);
        if (!cluster_cid || attribute_id == null) return null;
        const raw = this.CLUSTERS[cluster_cid]?.getAttribute(attribute_id);
        if (raw == null || raw === '') return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
    }

    /**
     * readNumber's sibling for a STATE: the internal value ('Open', 'Motion') as
     * a string, or null when there is none. What a time Range times.
     *
     * @param {string} attribute_cid  cluster_cid.attribute_id
     * @returns {string|null}
     */
    readState(attribute_cid) {
        const { cluster_cid, attribute_id } = parseId(attribute_cid);
        if (!cluster_cid || attribute_id == null) return null;
        const raw = this.CLUSTERS[cluster_cid]?.getAttribute(attribute_id);
        return raw == null || raw === '' ? null : String(raw);
    }

    /**
     * The states this attribute can be TIMED in (design/Time_In_State_Design.md)
     * — its internal values for THIS service's type (a contact sensor's
     * BooleanState says Open/Closed, a leak sensor's says Leak Detected) — or
     * null when it is not timeable (shared/Ranges.js isTimeable) or is not the
     * service's HEADLINE — what a service is about is what is worth timing (a
     * door's Open, a light's On). The one rule for the clock and which states
     * offer a watch's "for at least".
     *
     * @param {string} attribute_cid  cluster_cid.attribute_id
     * @returns {string[]|null}
     */
    timedStates(attribute_cid) {
        const { protocol, cluster_id, attribute_id, endpoint_cid } = parseId(attribute_cid);
        const Dict    = this.app.Dictionaries;
        const AttrDef = Dict?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id];
        if (!isTimeable(AttrDef)) return null;
        const endpoint_type_id = this.getEndpoint(endpoint_cid)?.endpoint_type_id ?? 0;
        const TypeDef = Dict.ENDPOINT_TYPE_DICT?.[protocol]?.[endpoint_type_id];
        if (TypeDef?.primary_cluster_id == null
            || Number(cluster_id) !== TypeDef.primary_cluster_id
            || Number(attribute_id) !== (TypeDef.primary_attribute_id ?? 0)) return null;
        const rows   = Dict.adapterValues(protocol, cluster_id, attribute_id, endpoint_type_id);
        const states = [...new Set(Object.values(rows).map(r => r?.internal_value).filter(v => v != null).map(String))];
        return states.length ? states : null;
    }

    readConditionValue(target_cid) {
        if (!target_cid) return { unknown: 'not_reporting' };
        // A CALCULATED attribute (dew point gap) is read from its inputs, and
        // has no node of its own to be offline or out of service: an input that
        // is offline or unreported leaves it with no value (Calc.valueOf).
        if (parseId(target_cid).type_id === ENTITY.CALC) {
            const value = this.app.Calc?.valueOf(target_cid) ?? null;
            return value == null ? { unknown: 'not_reporting' } : { value };
        }
        if (!this.isTargetAvailable(target_cid)) return { unknown: 'offline' };
        if (this.isMuted(target_cid)) return { unknown: 'out_of_service' };

        const { cluster_cid, attribute_id } = parseId(target_cid);
        // Never reported, or the sensor was DELETED and its cluster is gone —
        // both land here. That single path is the reason an interlock stores no
        // dangling flag; see migration 2044.
        const value = this.CLUSTERS[cluster_cid]?.getAttribute(attribute_id) ?? null;
        return value == null ? { unknown: 'not_reporting' } : { value };
    }

    /**
     * readConditionValue for a condition that may name a GROUP, one reading per
     * member. A cluster target answers a list of one.
     *
     * ★ THE CALLER COMBINES, because how a group's members add up is the
     * caller's question, not the reader's: a watch's group source means "any
     * member", and a routine's If lets the user choose every or any.
     *
     * @param {string} target_cid  - attribute cid, or "cluster_group_cid:attribute_id"
     * @param {string} target_type - 'cluster' | 'group'
     * @returns {Array<{cid: string, value?: *, unknown?: string}>}
     */
    readConditionValues(target_cid, target_type) {
        if (target_type !== 'group') {
            return [{ cid: target_cid, ...this.readConditionValue(target_cid) }];
        }
        return (this.app.Group?.memberReadings(target_cid) ?? [])
            .map(cid => ({ cid, ...this.readConditionValue(cid) }));
    }

    /**
     * Is a safety interlock refusing this command right now?
     *
     * ★★ IT ALSO DECIDES WHO HEARS ABOUT IT, because this is the one place that
     * knows a refusal happened at all. Both chokepoints — the command path and
     * the attribute write — ask here, so telling somebody from here covers both
     * by construction; doing it at the two call sites would be the same decision
     * written twice, and the copy that drifts is the one guarding the door.
     *
     * Three ways a refusal reaches somebody, decided here and nowhere else:
     *   · a tap in the app — the status object below is what the card toasts
     *   · part of a RUN (the context carries its report) — the refused step
     *     fails, and the run's report says it: to the person who pressed Run, or
     *     in the run's one `run.failed` notice. Announcing it here as well was
     *     how pressing Run got both a toast and a notice for one refusal.
     *   · anything else — a curve, a hold indicator, whatever is added later — is
     *     announced on its own (Notification.reportInterlock). Deciding it HERE
     *     is what covers a caller nobody has written yet.
     *
     * ORIGIN.UI is exactly the set with a live caller waiting on the answer,
     * which is why the test is on the origin rather than on a list of the things
     * that are allowed to be quiet.
     *
     * @param {string} cluster_cid  - PRE-swap cluster, matching how rules are keyed
     * @param {string} guard_kind   - 'command' | 'attribute'
     * @param {string} op           - the command's name, or the attribute's id
     * @param {string} initiated_by - ORIGIN.*, who asked for this
     * @param {object} [context]    - the caller's; a run's carries its report
     * @returns {Promise<{status: string, message: string}|null>} null when permitted
     */
    async interlockRefusal(cluster_cid, guard_kind, op, initiated_by = ORIGIN.ROUTINE, context = null) {
        const rules = this.INTERLOCKS?.[interlockKey(cluster_cid, guard_kind, op)];
        if (!rules?.length) return null;

        const verdict = evaluateInterlocks(rules, cid => this.readConditionValue(cid).value ?? null);
        if (!verdict.blocked) return null;

        // A kit's rule names the state it was asked to reach — "Closed on" a
        // door reads as nonsense, "to Closed" does not.
        const message = isKitCid(cluster_cid)
            ? `Moving ${await cidName(this.app, cluster_cid)} to ${op} was refused — ` +
              `${await this._interlockReason(verdict.target_cid)}`
            : `${await this._interlockOpLabel(cluster_cid, guard_kind, op)} on ` +
              `${await cidName(this.app, parseId(cluster_cid).endpoint_cid)} was refused — ` +
              `${await this._interlockReason(verdict.target_cid)}`;

        if (initiated_by !== ORIGIN.UI && !context?.report) {
            // ⚠ NOT AWAITED, DELIBERATELY. The refusal is the answer to a command
            // in flight, and a notice can reach a mail server or a routine
            // carrying a delay — neither of which the door should wait on to be
            // told it stayed locked.
            this.app.Notification?.reportInterlock(cluster_cid, message)
                .catch(error => log(this.app, 'ERROR', 'DeviceService.interlockRefusal',
                    `Could not announce a blocked command: ${error.message}`));
        }

        return { status: COMMAND_STATUS.SUPPRESSED_INTERLOCK, message };
    }

    /**
     * Every (cluster, command) a command must be checked under — the rules that
     * guard what it will DO, not only the one that shares its name.
     *
     *   · the command as sent, and as resolved (YoLink and Local turn Toggle into
     *     On/Off; a level curve turns On into MoveToLevelWithOnOff), plus any side
     *     effect the resolution declares
     *   · a resolved command the dictionary says INVERTS an attribute (Toggle,
     *     where the adapter leaves it as one): the static commands on that attribute it
     *     will act as, judged from the current reading
     *   · MoveToLevelWithOnOff: On on the sibling on/off cluster for a level
     *     above 0, Off for 0
     *   · a press of a kit's opener: the state it moves the kit to, on the kit
     *
     * ★ FAIL-CLOSED, like every interlock reading: when the current state or the
     * level cannot be told, the command is checked as EVERY outcome it could
     * have, so any rule that might apply refuses it.
     *
     * @param {string} cluster_cid   - as sent
     * @param {string} command_name  - as sent
     * @param {*}      value         - as sent
     * @param {object} resolved      - resolveCommand + _applyLevelCurve result
     * @returns {Array<{cluster_cid: string, op: string}>}
     */
    async _interlockGuards(cluster_cid, command_name, value, resolved) {
        const guards = [];
        const add = (cid, op) => {
            if (!guards.some(g => g.cluster_cid === cid && g.op === op)) guards.push({ cluster_cid: cid, op });
        };
        add(cluster_cid, command_name);
        add(resolved.cluster_cid, resolved.command_name);
        for (const se of resolved.side_effects ?? []) add(se.cluster_cid, se.command_name);

        // Only the RESOLVED command: an adapter that already turned Toggle into
        // On/Off knows which it will be, and a second guess from the reading
        // could disagree with it and refuse for nothing.
        for (const op of this._invertedOutcomes(resolved.cluster_cid, resolved.command_name)) add(resolved.cluster_cid, op);
        for (const Guard_ of this._levelOnOffOutcomes(cluster_cid, command_name, value)) add(Guard_.cluster_cid, Guard_.op);
        for (const Guard_ of await this._kitPressOutcomes(cluster_cid)) add(Guard_.cluster_cid, Guard_.op);
        return guards;
    }

    /**
     * What a press of a kit's opener will DO: move the kit's headline to its
     * other state — checked on the KIT, where a rule on Open or Closed is keyed
     * (the same cid and state a routine's kit step stores). Covers every way
     * the opener is pressed, the kit's own toggle and a raw Toggle alike,
     * because both arrive here.
     *
     * ★ FAIL-CLOSED: when the headline cannot be read, or the kit can no longer
     * say what a press does (a part gone), the press is checked as every state
     * the kit's rules name.
     */
    async _kitPressOutcomes(cluster_cid) {
        const endpoint_cid = parseId(cluster_cid).endpoint_cid;
        const Kit_ = endpoint_cid ? this.app.Kit?.kitOf(endpoint_cid) : null;
        if (!Kit_ || !this.hasInterlock(Kit_.kit_cid)) return [];
        if (this.getPressClusterCid(endpoint_cid) !== cluster_cid) return [];

        const named = Object.values(this.INTERLOCKS)
            .flat()
            .filter(r => r.cluster_cid === Kit_.kit_cid)
            .map(r => r.command_name);
        const Op_ = await this.app.Kit.operable(Kit_.kit_cid);
        const now = Op_ ? this.readState(Op_.head_cid) : null;
        const ops = now == null ? named : Op_.states.filter(s => s !== String(now));
        return [...new Set(ops)].map(op => ({ cluster_cid: Kit_.kit_cid, op }));
    }

    /**
     * The commands an inverting command (result_type 'inverted' — Toggle) will
     * act as: the static commands driving the same attribute to a value other
     * than the current one. All of them when the current value is unknown.
     */
    _invertedOutcomes(cluster_cid, op) {
        const { protocol, cluster_id } = parseId(cluster_cid);
        const cmds = Object.values(this.app.Dictionaries.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {});
        const Cmd_ = cmds.find(c => c.name === op);
        if (Cmd_?.result_type !== 'inverted' || Cmd_.result_attribute_id == null) return [];

        const statics = cmds.filter(c => c.result_type === 'static'
                                      && c.result_attribute_id === Cmd_.result_attribute_id);
        const reading = this.readConditionValue(buildId(cluster_cid, Cmd_.result_attribute_id));
        if (!('value' in reading)) return statics.map(c => c.name);

        const current = String(reading.value);
        return statics
            .filter(c => this.resolveCommandExpectedValue(cluster_cid, c.name)?.expected_value !== current)
            .map(c => c.name);
    }

    /**
     * The on/off outcome of a MoveToLevelWithOnOff: On for a level above 0, Off
     * for 0, both when the level cannot be read — checked on the service's on/off
     * cluster, where a rule on On or Off is keyed.
     */
    _levelOnOffOutcomes(cluster_cid, op, value) {
        if (op !== 'MoveToLevelWithOnOff' || !this.isLevelCluster(cluster_cid)) return [];
        const onOffCid = this.getOnOffClusterCid(parseId(cluster_cid).endpoint_cid);
        if (!onOffCid) return [];

        let raw = value;
        if (value && typeof value === 'object') {
            const key = Object.keys(value).find(k => k.toLowerCase() === 'level');
            raw = key == null ? null : value[key];
        }
        const level = raw == null || raw === '' ? NaN : Number(raw);
        const ops   = Number.isNaN(level) ? ['On', 'Off'] : level > 0 ? ['On'] : ['Off'];
        return ops.map(o => ({ cluster_cid: onOffCid, op: o }));
    }

    /**
     * What the house was asked to do, named the way the rule names it.
     *
     * A command is its own label; an attribute is an id, and an id in a sentence
     * a person reads is a cid by another name.
     */
    async _interlockOpLabel(cluster_cid, guard_kind, op) {
        if (guard_kind !== 'attribute') return op;
        const { protocol, cluster_id } = parseId(cluster_cid);
        const name = this.app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[op]?.name;
        return `Setting ${name ?? op}`;
    }

    /**
     * Why the guard said no, as a sentence naming the sensor and what it says.
     *
     * ★ "NOT REPORTING" IS ITS OWN ANSWER. Offline, out of service, never
     * reported and deleted all read as null here — one path, exactly as the
     * fail-closed design intends — but "the sensor is not reporting" and "the
     * door is open" send a person to two different places, and a message that
     * collapsed them would send them to the wrong one half the time.
     */
    async _interlockReason(target_cid) {
        const name  = await cidName(this.app, parseId(target_cid).endpoint_cid);
        const { value } = this.readConditionValue(target_cid);
        return value == null ? `${name} is not reporting` : `${name} is ${value}`;
    }

    // ── Reachability, per target ─────────────────────────────────────────────

    /**
     * Can this cid be reached RIGHT NOW? The single liveness rule for the whole
     * product.
     *
     * Takes any cid at or below a node (node, endpoint, cluster, attribute), the
     * same way isMuted does and for the same reason: every caller holds one of
     * the deeper forms and none of them should have to know how to climb.
     *
     * ⚠ THIS IS REACHABILITY, NOT INTENT. A device the user has taken out of
     * service is still perfectly reachable — that question is isMuted's, and
     * folding the two together would report a deliberately-disabled speaker as a
     * fault. `node.status` is protocol truth; `node.enabled` is the user's say.
     *
     * ★ ABSENT FROM THE INDEX MEANS "NOT KNOWN YET", NEVER "OFFLINE". The boot
     * sync empties the index before rebuilding it, so anything asking during
     * that window would otherwise see the whole house go dark and start
     * reporting every routine as broken. Unknown resolves to AVAILABLE.
     *
     * ★ A GROUP CID RESOLVES TO NO NODE and is available by this rule. Callers
     * that care must expand a group to its members FIRST and ask about each —
     * see unavailableCids, which does exactly that so it can report the member
     * that is down rather than the group that named it.
     *
     * This lived in two places — unavailableCids in client/command/_shared.js
     * and Routine._targetUnavailable — spelled identically both times. One rule
     * with two implementations is one rule waiting to drift, and this one
     * decides whether a routine fires.
     *
     * ★ TWO LEVELS, AND THE NODE IS ASKED FIRST. A device can be dark while its
     * services are individually fine, and a device can be perfectly reachable
     * while ONE of its services is not — an unplugged USB speaker on a host that
     * is, by definition, running. The endpoint answer may only ever subtract:
     * it is never consulted for a node already offline, because resurrecting a
     * dark device one service at a time is not a state that means anything.
     *
     * @param {string} cid - node_cid or deeper
     * @returns {boolean} true when reachable, or not yet known
     */
    isTargetAvailable(cid) {
        if (!cid) return true;

        // nodeCidOf, not parseId: it is the shared resolver both sides already
        // use for this exact question, and it returns null for a non-protocol
        // cid rather than a half-parsed one.
        const node_cid = nodeCidOf(cid);
        if (!node_cid) return true;

        const Node = this.getNode(node_cid);
        if (!Node) return true;
        if (Node.status !== 1) return false;

        return this.isServiceAvailable(cid);
    }

    /**
     * The per-ENDPOINT half of isTargetAvailable, asked of the owning adapter.
     *
     * Separate from the node half because it is also asked on its own: the
     * device payload sends a service's reachability beside the device's, and the
     * card needs to say which of the two went away.
     *
     * A cid that names no endpoint (a bare node_cid) is available — there is no
     * service to be missing. An adapter that doesn't implement the hook inherits
     * the base `true`, which is why nothing changes for Matter or YoLink.
     *
     * @param {string} cid - endpoint_cid or deeper
     * @returns {boolean}
     */
    isServiceAvailable(cid) {
        if (!cid) return true;
        const { protocol, node_id, endpoint_id } = parseId(cid);
        if (endpoint_id === undefined) return true;

        const Adapter = this.app.adapterFor(protocol);
        if (!Adapter?.isEndpointAvailable) return true;
        return Adapter.isEndpointAvailable(node_id, endpoint_id) !== false;
    }

    /**
     * Drop every service's reference to a curve that is being deleted, in both
     * the DB and the in-memory index. Called by Curve.delete() so a removed
     * curve can never leave a dangling level_curve_cid behind.
     */
    async clearCurveReferences(curve_cid) {
        await this.app.Database.run(
            `UPDATE service_settings SET level_curve_cid = NULL WHERE level_curve_cid = ?`,
            [curve_cid]
        );
        for (const [endpoint_cid, cid] of Object.entries(this.LEVEL_CURVE_CIDS)) {
            if (cid === curve_cid) delete this.LEVEL_CURVE_CIDS[endpoint_cid];
        }
    }

    /**
     * The configured brightness for a service right now, as a PERCENT 0–100, or
     * null when no curve is assigned (or it can't resolve). The consumer scales
     * percent to the device's own level range. 0 = off is a consumer policy.
     */
    getConfiguredLevel(endpoint_cid, at = new Date()) {
        const curve_cid = this.LEVEL_CURVE_CIDS[endpoint_cid];
        if (!curve_cid) return null;
        return this.app.Curve?.evaluate(curve_cid, at) ?? null;
    }

    /**
     * The configured brightness to apply for an activation of `endpoint_cid`,
     * given who initiated it. This is the ONE place the curve-vs-human policy
     * lives, called from both activation paths (outbound command swap and the
     * physical/in-app on follow-up) so they can't drift apart.
     *
     * A curve level of 0 means "don't bring this service on automatically" — but
     * it must NEVER override a human. So a 0 from a manual on (physical switch or
     * in-app tap) resolves to null: leave the activation alone and let the light
     * come up at its natural level. Every other case returns the curve value
     * unchanged (including 0 for an automatic on, which turns the service off).
     *
     * @param {string} endpoint_cid
     * @param {string} initiated_by  - 'physical' | 'ui' | 'routine' | 'watch' | 'mode' | 'device'
     * @returns {number|null} level as a PERCENT 0–100 (scaled to the device by
     *          _levelCurveValue), or null for "no curve override"
     */
    getConfiguredLevelForActivation(endpoint_cid, initiated_by) {
        const level = this.getConfiguredLevel(endpoint_cid);
        if (level == null) return null;

        const isManual = initiated_by === ORIGIN.PHYSICAL || initiated_by === ORIGIN.UI;
        if (level === 0 && isManual) return null;

        return level;
    }

    /**
     * Protocol-NEUTRAL level-curve application. If `resolved` is an "On" to a
     * dimmable service that has a configured level curve, rewrite it so the service
     * comes up at the curve's brightness in one shot. Returns the rewritten command,
     * or null to leave it unchanged.
     *
     * This is the single home for the curve-vs-on/off policy. It used to be copied
     * into each protocol adapter (Matter, YoLink) as _upgradeOnToConfiguredLevel,
     * which let the curve+override behaviour drift per protocol and — because the
     * swap retargets the on/off cluster to the level cluster — let curve commands
     * slip past an override keyed on the on/off cluster. Centralizing it makes the
     * behaviour identical for every protocol. Cluster identity is dictionary-driven
     * (isOnOffCluster / isLevelCluster), so nothing here is protocol-specific; each
     * adapter only translates the canonical MoveToLevelWithOnOff to its wire form.
     *
     *  - A 0 curve on an automatic on means "stay off" → a plain Off on the on/off
     *    cluster (dedups when already off, preserves the remembered brightness). A 0
     *    on a manual on already resolved to null in getConfiguredLevelForActivation,
     *    so reaching here with 0 is always automatic.
     *  - Otherwise → MoveToLevelWithOnOff(level) on the level cluster, declaring the
     *    sibling OnOff "On" as a side effect so the confirmation layer attributes its
     *    echo to this command instead of mistaking it for a physical user on (which
     *    would wrongly engage the user override).
     *
     * @param {{cluster_cid:string, command_name:string, value:*}} resolved
     * @param {string} initiated_by
     * @returns {{cluster_cid:string, command_name:string, value:*, side_effects?:Array}|null}
     */
    _applyLevelCurve(resolved, initiated_by) {
        const { cluster_cid, command_name } = resolved;
        if (command_name !== 'On' || !this.isOnOffCluster(cluster_cid)) return null;

        const { endpoint_cid } = parseId(cluster_cid);
        const level = this.getConfiguredLevelForActivation(endpoint_cid, initiated_by);
        if (level == null) return null;

        if (level === 0) return { cluster_cid, command_name: 'Off', value: null };

        const levelClusterCid = this.getLevelClusterCid(endpoint_cid);
        if (!levelClusterCid) return null;   // not dimmable → plain On

        log(this.app, 'DEBUG', 'DeviceService',
            `On→MoveToLevelWithOnOff(${level}%) for ${endpoint_cid} (configured level curve)`);
        return {
            cluster_cid:  levelClusterCid,
            command_name: 'MoveToLevelWithOnOff',
            value:        this._levelCurveValue(level),
            // The brightness is the curve's doing — record CurrentLevel as 'curve'.
            // The on/off side effect keeps the original origin (the routine/watch
            // that asked to turn the service on), so the log shows on=routine,
            // brightness=curve rather than both as one actor.
            primary_initiated_by: ORIGIN.CURVE,
            side_effects: [{ cluster_cid, command_name: 'On' }],
        };
    }

    /**
     * Wait for a service to stop making a noise, if it is making one.
     *
     * The routine engine's half of a sounding step: `processClusterCommand`
     * resolves when the sound has STARTED, which is what an alert, a card tap
     * and a group fan-out all want, and this resolves when it has ENDED, which
     * is what a list of steps in order needs. Anything that does not sound —
     * every light, lock and valve in the house — answers immediately, so the
     * caller never has to ask whether this target is an annunciator.
     *
     * Dispatched exactly like a command: the protocol answers for its own
     * devices (see ProtocolAdapter.whenSilent), and nothing above this line
     * knows how either of them measures the end of a sound.
     */
    async whenSilent(cluster_cid) {
        const { protocol } = parseId(cluster_cid);
        await this.app.adapterFor(protocol)?.whenSilent?.(cluster_cid);
    }

    async processClusterCommand(cluster_cid, command_name, value = null, source, context = null) {
        const { protocol, node_cid } = parseId(cluster_cid);
        const Adapter = this.app.adapterFor(protocol);

        if (!Adapter) {
            throw new Error(`No adapter found for protocol "${protocol}" on ${cluster_cid}`);
        }

        // Out of service, outbound gate. Something taken out of service accepts
        // nothing — not from a routine, not from a watch, not from a tap on its
        // own card.
        //
        // isMuted answers for BOTH levels: this service, or the whole device
        // (migration 2009). The two are independent flags and either alone
        // suppresses, so the caller never has to know which one is set — and a
        // service disabled under an enabled device behaves exactly like the
        // whole device being off, as far as this command is concerned.
        //
        // Checked FIRST, ahead of the override guard and both command-resolution
        // layers, because everything below this line exists to shape a command
        // that is going to be sent. Placing it here is also what keeps the gate
        // to one line: every path that reaches a device passes through this
        // method, so there is no second place for a caller to forget.
        if (this.isMuted(cluster_cid)) {
            return { status: COMMAND_STATUS.SUPPRESSED_DISABLED };
        }

        // Who is driving this command — needed by the interlock below (to decide
        // whether the refusal has a live caller to answer, or has to go and find
        // someone), by the override guard, and by the adapter's command
        // normalization (a 0 curve suppresses an automatic on but must not fight
        // a manual one). Derived here rather than three lines down because it is
        // a pure reading of the arguments and the first thing that needs it moved
        // up.
        const initiated_by = this._deriveInitiatedBy(source, context);

        // Normalize the command up front, in two layers, so the confirmation tracks
        // the command that actually goes on the wire (a pre-swap command would wait
        // on an attribute the sent command never touches and always time out):
        //   1. Adapter.resolveCommand — protocol-specific normalization only (e.g.
        //      YoLink resolving Toggle → On/Off, which it can't perform natively).
        //   2. _applyLevelCurve — the protocol-NEUTRAL level-curve swap (On →
        //      MoveToLevelWithOnOff at the configured brightness). Lives here, not in
        //      the adapter, so the curve+override policy is identical for every
        //      protocol. Runs after the adapter layer so a resolved Toggle→On is also
        //      curve-upgraded.
        // Both are pure readings — nothing is sent or recorded — so resolving here,
        // ahead of the guards, changes nothing; the interlock needs the result.
        // Both stay on the same node, so node_cid above remains valid.
        let resolved = Adapter.resolveCommand(cluster_cid, command_name, value, initiated_by);
        resolved     = this._applyLevelCurve(resolved, initiated_by) ?? resolved;

        // Safety interlock: refuse a command the house is not in a state to
        // accept — locking a door that is not closed, opening a valve while the
        // leak sensor is wet (migration 2044).
        //
        // ★ UNLIKE THE OVERRIDE GUARD BELOW, IT DOES NOT EXEMPT MANUAL INPUT.
        // A hand-set hold outranks a routine because the person is present and
        // means it; an interlock outranks the person too, because "I tapped it"
        // is not evidence that the door is shut. That difference is the entire
        // reason this could not be a fourth kind of override.
        //
        // ★★ A RULE GUARDS WHAT A COMMAND DOES, NOT WHAT IT IS CALLED. A card's
        // power button sends Toggle, so a rule on On matched by name alone let a
        // tap open a valve the rule was written to keep shut. _interlockGuards
        // asks under the original, the resolved command, its side effects, the
        // command a Toggle will act as, and the On/Off a dim-with-on/off implies.
        for (const Guard_ of await this._interlockGuards(cluster_cid, command_name, value, resolved)) {
            const refusal = await this.interlockRefusal(Guard_.cluster_cid, 'command', Guard_.op, initiated_by, context);
            if (refusal) {
                log(this.app, 'INFO', 'DeviceService.processClusterCommand',
                    `Command "${command_name}" on ${cluster_cid} — ${refusal.message}`);
                return refusal;
            }
        }

        // User override: don't let routines/watches/modes fight a state the user
        // just set by hand. Checked BEFORE the adapter's command swap below — that
        // swap can retarget the command to a sibling cluster (On →
        // MoveToLevelWithOnOff on LevelControl), which would slip past an override
        // keyed on the on/off cluster. Suppress on the original target instead.
        if (this._isSuppressedByOverride(cluster_cid, initiated_by)) {
            return { status: COMMAND_STATUS.SUPPRESSED_OVERRIDE };
        }

        // From here on the command is the resolved one (see the top of the method).
        const sideEffects = resolved.side_effects ?? [];
        ({ cluster_cid, command_name, value } = resolved);

        const Node = this.getNode(node_cid);
        if (!Node?.isAvailable()) {
            await this._throwNodeOffline('processClusterCommand', `Command "${command_name}"`, node_cid);
        }

        // Resolve expected outcome and check if already in desired state
        const params   = value && typeof value === 'object' ? value : {};
        const expected = this.resolveCommandExpectedValue(cluster_cid, command_name, params);

        if (expected && !this.isRepeatableCommand(cluster_cid, command_name)) {
            const current = this.CLUSTERS[cluster_cid]?.getAttribute(expected.attribute_id);
            if (String(current) === expected.expected_value) {
                return { status: COMMAND_STATUS.ALREADY_IN_STATE, message: `Already at desired value: ${expected.expected_value}` };
            }
        }

        // Per-cluster in-flight guard — one outbound command per cluster at a time,
        // so a burst (e.g. a rapid double-tap) can't stack concurrent sends. Held
        // only across the await of the send itself (released in finally), since
        // success is now the adapter ack, not a later echo — there is no long-lived
        // pending to gate on. A coalescing adapter (YoLink level) returns at once,
        // so the window is tiny.
        if (this._fireAndForgetInFlight.has(cluster_cid)) {
            return { status: COMMAND_STATUS.COMMAND_PENDING };
        }
        this._fireAndForgetInFlight.add(cluster_cid);

        const event_id = buildCid(ENTITY.EVENT);

        // The full set of attributes this command drives: the primary outcome plus
        // any sibling effects the adapter declared (e.g. MoveToLevelWithOnOff flips
        // OnOff as well as CurrentLevel). Each carries its own origin so the echo is
        // attributed correctly and not mistaken for a physical user action (which
        // would wrongly engage the override). primary_initiated_by lets a normalized
        // command attribute its primary outcome to a different actor than its own
        // origin — the curve swap records the brightness as 'curve' while the on/off
        // side effect stays the routine/watch that issued the On.
        const effects = this._buildCommandEffects(cluster_cid, expected, sideEffects, initiated_by, resolved.primary_initiated_by);

        // Stamp the affected attributes BEFORE the send so an echo that races back
        // can't beat the stamp and be misread as a user action. A failed send clears
        // the stamps so they can't mislabel an unrelated later report.
        // The fade length keeps the whole ramp credited to this command (Event
        // ._markCommand), not just its first report.
        const Stamp_ = {
            command_event_id: event_id,
            loop_event_id:    context?.loop_event_id ?? null,
            transition_ms:    params.transition_ms,
        };
        this.app.Event.stampEffects(effects, source, Stamp_);
        // A command that names no result on its own cluster (every Color Control
        // command) has no stamp to claim its echo; the mark credits it instead.
        const undeclared = !effects.some(e => e.cluster_cid === cluster_cid);
        if (undeclared) this.app.Event.markUndeclaredCommand(cluster_cid, initiated_by, Stamp_);

        // Opt-in state verification ("Layer 3"): for a service the user has flagged
        // (a lock, above all), the ack alone isn't proof the device reached the
        // commanded state — also await the state-change echo matching the strict
        // expected value. Only applies when there IS a concrete expected value
        // ('any'-result commands like YoLink level are unverifiable and skip this).
        // The waiter is registered BEFORE the send so a fast echo can't beat it.
        const { endpoint_cid } = parseId(cluster_cid);
        const verify = this.isStateVerified(endpoint_cid)
                    && expected && expected.expected_value != null;
        const holdSeconds  = verify ? this.stateVerifyHoldSeconds() : 0;
        const verification = verify
            ? this.app.Event.awaitStateVerification(cluster_cid, expected.attribute_id, expected.expected_value,
                                                    VERIFY_TIMEOUT_MS, holdSeconds * 1000)
            : null;

        const sendFailed = (error) => {
            this.app.Event.clearStampEffects(effects);
            if (undeclared) this.app.Event.clearCommandMark(cluster_cid);
            if (verify) this.app.Event.clearVerifyWaiter(cluster_cid, expected.attribute_id);
            // This is the layer that knows WHICH DEVICE and WHICH COMMAND, so
            // this is the line worth keeping. Mark it so SocketHub
            // re-throws to the client without logging the same failure again.
            log(this.app, 'ERROR', 'DeviceService.processClusterCommand',
                `Command "${command_name}" failed on ${cluster_cid}: ${error.message}`);
            return markReported(error);
        };

        let delivery = null;
        try {
            delivery = (await Adapter.sendClusterCommand(cluster_cid, command_name, value))?.delivery ?? null;
        } catch (error) {
            throw sendFailed(error);
        } finally {
            this._fireAndForgetInFlight.delete(cluster_cid);
        }

        this.app.EventLog.record({
            event_id,
            parent_event_id: context?.event_id ?? null,
            loop_event_id:   context?.loop_event_id ?? null,
            event_type:      LOG_EVENT.COMMAND,
            source,
            initiated_by,
            target_cid:      cluster_cid,
            // Params are recorded verbatim, which is right for a brightness and
            // wrong for a door PIN. The adapter redacts what its catalog marks
            // secret (migration 2059); an adapter with nothing marked, or none
            // at all, returns the value unchanged.
            metadata:        {
                command_name,
                params: Adapter.redactParams?.(cluster_cid, command_name, value) ?? value,
                // The person, when one pressed it in the app (actingPerson).
                ...(context?.by ? { by: context.by } : {}),
            },
        });

        // A coalescing adapter handed the send off and delivers it in the
        // background (see ProtocolAdapter.sendClusterCommand). Awaited HERE, with
        // the in-flight guard already released, so the next command can reach
        // the adapter and replace this one — and AFTER the log row, because the
        // device's echo arrives before the delivery resolves. A command a newer
        // one replaced was coalesced, not failed; one the adapter gave up on
        // fails like any send (a routine's step, a slider's error).
        if (delivery) {
            let outcome;
            try {
                outcome = await delivery;
            } catch (error) {
                throw sendFailed(error);
            }
            if (outcome === DELIVERY.SUPERSEDED) return { status: COMMAND_STATUS.COMMAND_PENDING };
        }
        // The device's window to report starts now that it has the command.
        if (verify) this.app.Event.restartVerifyClock(cluster_cid, expected.attribute_id);

        // Success is the adapter ack above — the device received and accepted the
        // command. The state-change echo is tracked separately by the origin stamp
        // (attribution + override), so the caller never blocks on (or fails for) an
        // echo that a coalescing or rate-limited protocol may report much later.
        //
        // Unless the service opted in to verification: then also wait for the echo
        // to confirm the device actually reached the commanded state, and throw if
        // it never lands so the failure surfaces like any other command failure
        // ("the lock didn't lock"). This is a check LAYERED on top of the ack — the
        // in-flight guard is already released, so a slow echo doesn't block the
        // cluster.
        if (verify) {
            const { result, value: reverted_to } = await verification;
            if (result !== 'verified') {
                // Read by a person (the app's error, a routine's run report), so
                // it names the service — a name can never be a cid.
                const who = await cidName(this.app, endpoint_cid);
                if (result === 'reverted') {
                    throw new Error(`${who} reported ${expected.expected_value}, then went back to ${reverted_to} within ${formatDurationWords(holdSeconds)}`);
                }
                // ★ SILENCE IS NOT A FAILURE. A reversal is the device saying so
                // twice; a timeout is only us not hearing back — a slow report, a
                // sleepy device, a cloud round-trip. So it says COULD NOT CONFIRM,
                // and carries what would confirm it: a run report drops the entry
                // if the state has arrived by the time the run closes.
                const error = new Error(`could not confirm ${who} reached ${expected.expected_value} — no report within ${formatDurationWords(VERIFY_TIMEOUT_MS / 1000)}`);
                error.code    = 'UNCONFIRMED';
                error.cid     = cluster_cid;
                error.confirm = { cid: buildId(cluster_cid, expected.attribute_id),
                                  expected: String(expected.expected_value) };
                throw error;
            }
            return { status: COMMAND_STATUS.VERIFIED };
        }

        return { status: COMMAND_STATUS.SENT };
    }

    /**
     * Write a value directly to a writable cluster attribute via the adapter.
     * Used by routine write_attribute actions. Distinct from processClusterCommand
     * because attribute writes and command invocations are different at the
     * protocol wire level.
     *
     * ⚠ THE VALUE ARRIVES RESOLVED, NOT RAW — the same number resolve() reports
     * and every card, index and event already holds (a setpoint in °C, not in
     * the hundredths Matter puts on the wire). It used to arrive raw by
     * accident: nothing converted it, so whichever caller happened to send the
     * protocol's own encoding worked and every other caller was silently wrong.
     * A routine that set a thermostat to 71 wrote 0.71 °C, which the device
     * refuses without ever failing the write.
     *
     * @param {string} cluster_cid  - Composite cluster ID
     * @param {number} attribute_id - Attribute ID from attribute_dict
     * @param {*}      value        - Value to write, in the system's own units
     * @param {string} source       - 'client' | 'routine'
     */
    /**
     * Whether a service holds access credentials the UI can manage.
     *
     * Protocol-agnostic by delegation: the adapter answers from what ITS device
     * declared, so nothing here needs to know what a lock is or which protocol
     * grew credentials next.
     *
     * @param {string} cluster_cid
     * @returns {boolean}
     */
    credentialsSupported(cluster_cid) {
        const { protocol } = parseId(cluster_cid);
        return this.app.adapterFor(protocol)?.supportsCredentials?.(cluster_cid) === true;
    }

    /**
     * Read the access credentials a service holds.
     *
     * @param {string}  cluster_cid
     * @param {boolean} include_codes - false to read only the limits
     * @returns {Promise<object>} see ProtocolAdapter.listCredentials
     */
    async listCredentials(cluster_cid, include_codes = true) {
        const { protocol, node_cid } = parseId(cluster_cid);
        const Adapter = this.app.adapterFor(protocol);

        if (!Adapter) {
            throw new Error(`No adapter found for protocol "${protocol}" on ${cluster_cid}`);
        }

        // An offline lock cannot be asked, and an empty list would read as "this
        // lock has no codes" — a lie that looks exactly like the truth.
        const Node = this.getNode(node_cid);
        if (!Node?.isAvailable()) {
            await this._throwNodeOffline('listCredentials', 'Access codes', node_cid);
        }

        return await Adapter.listCredentials(cluster_cid, include_codes);
    }

    /**
     * Add an access credential to a service, and record that it happened.
     *
     * ★ THE AUDIT LINE IS BUILT, NOT CAPTURED. Recording the command's params
     * the way processClusterCommand does would mean recording the PIN; what is
     * worth keeping is that a code was issued, for which slot, under what name,
     * and by whom. The digits are the one part nobody may ever need again.
     *
     * @param {string} cluster_cid
     * @param {object} code         - { name, pin }
     * @param {?object} by          - the person who issued it (actingPerson)
     * @returns {Promise<{index:number, name:string|null}>}
     */
    async addCredential(cluster_cid, code, by = null) {
        const Adapter = this._credentialAdapter(cluster_cid);
        const added   = await Adapter.addCredential(cluster_cid, code);

        this._recordCredentialEvent(cluster_cid, by,
            'credential_add', added.index, added.name);

        return added;
    }

    /**
     * Remove an access credential, and record that it happened.
     *
     * @param {string} cluster_cid
     * @param {number} index
     * @param {?object} by - the person (actingPerson)
     */
    async removeCredential(cluster_cid, index, by = null) {
        const Adapter = this._credentialAdapter(cluster_cid);
        await Adapter.removeCredential(cluster_cid, index);

        this._recordCredentialEvent(cluster_cid, by, 'credential_remove', index);
    }

    /**
     * Change the code on an existing credential, and record that it happened.
     *
     * @param {string} cluster_cid
     * @param {number} index
     * @param {string} pin
     * @param {?object} by - the person (actingPerson)
     */
    async changeCredentialPin(cluster_cid, index, pin, by = null) {
        const Adapter = this._credentialAdapter(cluster_cid);
        await Adapter.changeCredentialPin(cluster_cid, index, pin);

        this._recordCredentialEvent(cluster_cid, by, 'credential_change', index);
    }

    /**
     * The audit line for a credential write — one shape for all three, so the
     * timeline cannot describe issuing a code and revoking one in two different
     * vocabularies.
     *
     * ★ THE LINE IS BUILT, NOT CAPTURED, and that is why this exists apart from
     * the command recorder in processClusterCommand. Recording the params the
     * way a command does would mean recording the PIN; what is worth keeping is
     * that a code was issued, for which slot, under what name, and by whom. The
     * digits are the one part nobody may ever need again.
     *
     * ⚠ NO parent_event_id, AND NOT BY OVERSIGHT. The other two command
     * recorders in this file thread `context?.event_id` because a command can
     * be a step inside a routine's chain. A credential write cannot: these three
     * are reachable only from the access-codes card (command/Credential.js is
     * their sole caller and takes no context), so a person is always the whole
     * cause. `source: 'client'` says the same thing. If a routine ever learns to
     * issue a code, that is the moment this grows a context — not before, or the
     * column would carry a chain nobody was standing in.
     *
     * ★ A person is recorded the way every app command records one: the origin
     * is the app ('ui') and the person rides in metadata.by. initiated_by holds
     * an ORIGIN, never a user id.
     *
     * @param {string} cluster_cid
     * @param {?object} by            the person who did it (actingPerson)
     * @param {string} action         'credential_add' | 'credential_remove' | 'credential_change'
     * @param {number} index          the slot
     * @param {?string} [name]        only an add has a name to record
     */
    _recordCredentialEvent(cluster_cid, by, action, index, name = null) {
        this.app.EventLog.record({
            event_id:   buildCid(ENTITY.EVENT),
            event_type: LOG_EVENT.COMMAND,
            source:     'client',
            initiated_by: ORIGIN.UI,
            target_cid: cluster_cid,
            new_value:  name,
            metadata:   { action, index: Number(index), ...(by ? { by } : {}) },
        });
    }

    /**
     * The adapter for a credential operation, refusing early if the service
     * cannot hold credentials or its device cannot be reached.
     *
     * Shared by all three writes so they cannot come to disagree about what
     * they refuse — the listing does the same checks in listCredentials.
     */
    _credentialAdapter(cluster_cid) {
        const { protocol, node_cid } = parseId(cluster_cid);
        const Adapter = this.app.adapterFor(protocol);

        if (!Adapter)                             throw new Error(`No adapter found for protocol "${protocol}" on ${cluster_cid}`);
        if (!this.credentialsSupported(cluster_cid)) throw new Error(`Service ${cluster_cid} does not hold access codes`);

        const Node = this.getNode(node_cid);
        if (!Node?.isAvailable()) {
            // Deliberately NOT the shared offline throw's silent path: a write
            // that did not happen must say so, or the card shows a code that
            // does not exist.
            throw new Error('That device is offline');
        }

        return Adapter;
    }

    async writeClusterAttribute(cluster_cid, attribute_id, value, source, context = null) {
        const { protocol, cluster_id, node_cid } = parseId(cluster_cid);
        const Adapter = this.app.adapterFor(protocol);

        if (!Adapter) {
            throw new Error(`No adapter found for protocol "${protocol}" on ${cluster_cid}`);
        }

        // Derived up here rather than beside the override guard below, because
        // the interlock needs it first — same reason, same move, as the command
        // path.
        const initiated_by = this._deriveInitiatedBy(source, context);

        // Safety interlock, the write half. A rule guarding an ATTRIBUTE keys on
        // its id, because that is what this method is given — the guarded
        // COMMANDS of the same cluster are a separate namespace in the map, so
        // an interlock on LockDoor cannot leak onto a write and refuse the
        // unlock that gets somebody out (see _interlockKey).
        //
        // Asked before the node-offline throw on purpose: both end the call, and
        // "the door is open" is a more useful answer than "that device is
        // unreachable" when the rule would have refused either way.
        const writeRefusal = await this.interlockRefusal(
            cluster_cid, 'attribute', String(attribute_id), initiated_by, context);
        if (writeRefusal) {
            log(this.app, 'INFO', 'DeviceService.writeClusterAttribute',
                `Write of attribute ${attribute_id} on ${cluster_cid} — ${writeRefusal.message}`);
            return writeRefusal;
        }

        const Node = this.getNode(node_cid);
        if (!Node?.isAvailable()) {
            await this._throwNodeOffline('writeClusterAttribute', 'Attribute write', node_cid);
        }

        // Check if already at the desired value
        const current = this.CLUSTERS[cluster_cid]?.getAttribute(attribute_id);
        const target  = String(value);
        if (String(current) === target) {
            return { status: COMMAND_STATUS.ALREADY_IN_STATE, message: `Already at desired value: ${target}` };
        }

        // Generate event_id now so it can be linked to the pending confirmation.
        const event_id = buildCid(ENTITY.EVENT);

        // User override: on/off can also be driven by writing the attribute (not
        // just the On/Off command), so the same suppression applies here.
        if (this._isSuppressedByOverride(cluster_cid, initiated_by)) {
            return { status: COMMAND_STATUS.SUPPRESSED_OVERRIDE };
        }

        // Stamp the attribute before the write so its echo is attributed to this
        // write (and not misread as a physical user action). A failed write clears
        // the stamp. Success is the write-ack below — attribute writes never need a
        // subscription echo to be considered done (some, e.g. StartUpOnOff, send none).
        this.app.Event.stampOrigin(cluster_cid, attribute_id, initiated_by, source, {
            command_event_id: event_id,
            loop_event_id:    context?.loop_event_id ?? null,
        });

        // The one point the system's unit becomes the protocol's. Everything
        // above this line — the already-in-state comparison, the origin stamp,
        // the event row — speaks the resolved value, so history reads in the
        // same numbers the device's own reports do.
        const wire_value = this.app.ValueResolver.toWire(protocol, cluster_id, attribute_id, value);

        try {
            await Adapter.writeClusterAttribute(cluster_cid, attribute_id, wire_value);
        } catch (error) {
            this.app.Event.clearStamp(cluster_cid, attribute_id);
            this.app.Event.clearCommandMark(cluster_cid);
            log(this.app, 'ERROR', 'DeviceService.writeClusterAttribute',
                `Attribute write failed on ${cluster_cid} attr=${attribute_id}: ${error.message}`);
            throw markReported(error);
        }

        this.app.EventLog.record({
            event_id,
            parent_event_id: context?.event_id ?? null,
            loop_event_id:   context?.loop_event_id ?? null,
            event_type:      LOG_EVENT.COMMAND,
            source,
            initiated_by,
            target_cid:      `${cluster_cid}.${attribute_id}`,
            new_value:       target,
            metadata:        { action: 'write_attribute', ...(context?.by ? { by: context.by } : {}) },
        });

        return { status: COMMAND_STATUS.SENT };
    }

}