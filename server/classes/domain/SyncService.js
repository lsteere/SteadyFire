// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SYNC SERVICE
// ============================================================================
// Owns the full sync from any protocol Adapter to the database and indexes.
// Single home for all sync orchestration — adding a new protocol tomorrow
// is one call: syncService.syncAdapter(this.zigbee).
//
// Sync paths:
//   Full sync:        syncAdapter() — clears and rebuilds the entire index.
//                     Called on startup and manual sync requests.
//   Incremental sync: syncNodeById() — adds/updates one node without disturbing
//                     other nodes already in the index.
//                     Called by Event.onNodeChange() for node_added/updated.
//
// Call chain:
//   syncAdapter(Adapter)
//     _syncNodes(Adapter)
//       _syncNode(Adapter, node_info)
//         _syncEndpoints(Adapter, node)
//           _syncClusters(Adapter, node_id, endpoint_id) → returns cluster_ids[]
//
// Removal:
//   removeNode() — hard-deletes from the database, cascades broken flags to
//                  dependent action and watch records, then removes
//                  from DeviceService indexes.
//
// Availability:
//   _handleNodeOffline()  — marks node OFFLINE, flags dependent records.
//   _handleNodeRestored() — clears broken flags, marks node ONLINE.
//   recheckOfflineNodes() — periodic re-ping of OFFLINE nodes; restores any
//                           that answer. Without it, offline is permanent for
//                           any protocol that doesn't push a status event.
//
// Domain objects (Fabric, Node, Endpoint) are pure data — they handle only
// their own database persistence. All traversal logic and logging live here.
// No parent-child wiring between domain objects — DeviceService owns the indexes.
//
// Does NOT know about:
//   - Protocol wire formats (that's the adapter)
//   - WebSocket clients or commands
//   - Routine watches or events
// ============================================================================

import { log, cidName }             from '../../../shared/Utils.js';
import { buildId }                  from '../../../shared/cid.js';
import { EVENTS }                   from '../../../shared/Shared.js';
import { Node as NodeDef }          from './Node.js';
import { Endpoint as EndpointDef }  from './Endpoint.js';
import { Cluster as ClusterDef }    from './Cluster.js';
import { sweepCidReferences }       from '../storage/CidReferences.js';

// Startup verification: number of ping attempts before declaring a node offline.
// Interval between attempts gives slow-booting devices time to come up.
const VERIFY_MAX_ATTEMPTS  = 3;
const VERIFY_INTERVAL_MS   = 30_000;   // 30 seconds between attempts

// Periodic offline re-check. Every attempt is a live protocol read — a billable
// cloud API call on protocols like YoLink — so the default cadence is unhurried:
// a recovered device returns within a few minutes, not seconds. Overridable via
// config.offline_recheck; the floor keeps a mis-typed config from hammering a
// cloud API.
const RECHECK_INTERVAL_SECONDS = 300;
const RECHECK_MIN_SECONDS      = 60;

export class SyncService {
    constructor(App) {
        this.App = App;

        // node_cids whose broken-flag DB writes failed and need a retry.
        // Memory only — cleared on successful reconciliation or server restart.
        this._pendingReconciliation = new Set();

        // Startup verification state.
        // Maps node_cid -> { node_id, Adapter, attempts }
        // Nodes that failed the first ping are retried up to VERIFY_MAX_ATTEMPTS
        // times before being declared offline — this handles the common case where
        // the server boots faster than the devices (e.g. after a power outage).
        this._pendingVerification = new Map();
        this._verificationTimer   = null;

        // Periodic offline re-check state. The running flag keeps a slow pass
        // (one live ping per offline node, serially) from overlapping the next
        // tick and double-pinging the same devices.
        this._recheckTimer   = null;
        this._recheckRunning = false;

        // node_cids currently mid-sync after a restore. Used by DeviceService to
        // distinguish transient "cluster not yet indexed" from genuine sync faults.
        this._restoringNodes = new Set();

        // Per-node sync serialization. Matter often emits a flurry of related
        // events (node_added + endpoint_added × N) back-to-back for newly
        // commissioned nodes. Each event fires syncNodeById fire-and-forget
        // from the protocol adapter's dispatchEvent. Without a lock these would
        // run concurrently and race on the DeviceService cluster index — each
        // sync wipes the index before rebuilding, so a later sync can blow away
        // an earlier sync's resolved attribute state mid-flight (lost hot_value
        // is the symptom that surfaced this bug).
        //
        // Maps node_id (number) → currently-running sync promise. The next call
        // chains onto the existing promise via .then() so syncs on the same
        // node serialize while different nodes proceed in parallel.
        this._syncLocks = new Map();
    }

    // ========================================================================
    // FULL SYNC
    // ========================================================================

    /**
     * Sync a protocol adapter's fabric and all its nodes/endpoints/clusters
     * to the database, and rebuild the in-memory device index from scratch.
     *
     * Call this after Matter connect(), after commissioning, or after any
     * manual sync request. Safe to call multiple times — INSERT OR IGNORE /
     * UPDATE semantics prevent duplicate records.
     *
     * @param {ProtocolAdapter} Adapter
     */
    async syncAdapter(Adapter) {
        if (!Adapter.Fabric) {
            log(this.App, 'ERROR', 'SyncService', 'No fabric on adapter — cannot sync');
            return;
        }

        log(this.App, 'INFO', 'SyncService', `Syncing adapter: ${Adapter.protocol}`);

        const Fabric_Result = await Adapter.Fabric.syncFabricToDatabase(this.App.Database);
        if (Fabric_Result === 'inserted') {
            log(this.App, 'INFO', 'SyncService', `New fabric registered: ${Adapter.Fabric.fabric_cid}`);
        }

//        await this.cleanupInfrastructureEndpoints();
        await this._syncNodes(Adapter);
        await this.verifyOnlineNodes(Adapter);
    }

    // ========================================================================
    // STARTUP VERIFICATION
    // ========================================================================

    /**
     * Ping every node that the sync found online.  Any that don't respond
     * immediately are not declared offline right away — they go into a retry
     * queue so slow-booting devices (e.g. after a power outage) have time to
     * come up before we give up on them.
     *
     * Retry schedule: up to VERIFY_MAX_ATTEMPTS total attempts,
     * VERIFY_INTERVAL_MS apart.  Nodes that pass at any point are removed from
     * the queue.  Nodes that exhaust all attempts are marked OFFLINE.
     *
     * @param {ProtocolAdapter} Adapter
     */
    async verifyOnlineNodes(Adapter) {
        const db_rows = await this.App.Database.all(
            `SELECT node_cid, node_id FROM node WHERE node_cid LIKE ? AND status = 1`,
            [`${Adapter.Fabric.fabric_cid}.%`]
        );

        if (db_rows.length === 0) return;

        log(this.App, 'INFO', 'SyncService.verifyOnlineNodes',
            `Verifying ${db_rows.length} online node(s)...`);

        const failed = [];
        for (const row of db_rows) {
            const reachable = await Adapter.pingNode(row.node_id);
            if (!reachable) {
                failed.push(row);
            }
        }

        if (failed.length === 0) {
            log(this.App, 'INFO', 'SyncService.verifyOnlineNodes', 'All nodes reachable');
            return;
        }

        log(this.App, 'WARN', 'SyncService.verifyOnlineNodes',
            `${failed.length} node(s) did not respond — will retry up to ${VERIFY_MAX_ATTEMPTS - 1} more time(s) every ${VERIFY_INTERVAL_MS / 1000}s`);

        for (const row of failed) {
            this._pendingVerification.set(row.node_cid, {
                node_id:  row.node_id,
                Adapter,
                attempts: 1,  // first attempt already done above
            });
        }

        // Start the retry timer only if it isn't already running.
        if (!this._verificationTimer) {
            this._verificationTimer = setInterval(
                () => this._runVerificationPass(),
                VERIFY_INTERVAL_MS
            );
        }
    }

    /**
     * One retry pass over the pending verification queue.
     * Called by _verificationTimer on each interval tick.
     */
    async _runVerificationPass() {
        if (this._pendingVerification.size === 0) {
            this.stopVerification();
            return;
        }

        log(this.App, 'INFO', 'SyncService._runVerificationPass',
            `Retrying ${this._pendingVerification.size} unreachable node(s)...`);

        for (const [node_cid, entry] of this._pendingVerification) {
            entry.attempts++;

            const reachable = await entry.Adapter.pingNode(entry.node_id);

            if (reachable) {
                log(this.App, 'INFO', 'SyncService._runVerificationPass',
                    `Node responded on attempt ${entry.attempts}: ${node_cid}`);
                this._pendingVerification.delete(node_cid);
                continue;
            }

            if (entry.attempts >= VERIFY_MAX_ATTEMPTS) {
                log(this.App, 'WARN', 'SyncService._runVerificationPass',
                    `Node unreachable after ${entry.attempts} attempts — marking offline: ${node_cid}`);
                this._pendingVerification.delete(node_cid);
                await this._handleNodeOffline(node_cid);
            }
        }

        if (this._pendingVerification.size === 0) {
            this.stopVerification();
        }
    }

    /**
     * Stop the verification retry timer and clear the pending queue.
     * Called when all nodes have been verified (pass or fail) and on shutdown.
     */
    stopVerification() {
        if (this._verificationTimer) {
            clearInterval(this._verificationTimer);
            this._verificationTimer = null;
        }
        this._pendingVerification.clear();
    }

    // ========================================================================
    // PERIODIC OFFLINE RE-CHECK
    // ========================================================================

    /**
     * Start the periodic re-check of nodes already marked OFFLINE.
     * Called once at startup by Server.js. Idempotent.
     */
    startOfflineRecheck() {
        if (this._recheckTimer) return;

        const cfg = this.App.config?.offline_recheck ?? {};
        if (cfg.enabled === false) {
            log(this.App, 'INFO', 'SyncService.startOfflineRecheck',
                'Offline re-check disabled via config — offline nodes recover only on sync');
            return;
        }

        const seconds = Math.max(
            RECHECK_MIN_SECONDS,
            cfg.interval_seconds ?? RECHECK_INTERVAL_SECONDS
        );
        this._recheckTimer = setInterval(
            () => this.recheckOfflineNodes().catch(() => {}),
            seconds * 1000
        );
        log(this.App, 'INFO', 'SyncService.startOfflineRecheck',
            `Started — re-pinging offline nodes every ${seconds}s`);
    }

    stopOfflineRecheck() {
        if (this._recheckTimer) {
            clearInterval(this._recheckTimer);
            this._recheckTimer = null;
        }
    }

    // Re-read the interval / enabled switch from config and re-arm. Called by
    // App.Config after a live config.offline_recheck edit so tuning applies
    // without a restart.
    reloadOfflineRecheck() {
        this.stopOfflineRecheck();
        this.startOfflineRecheck();
    }

    /**
     * Re-ping every node currently marked OFFLINE and restore the ones that
     * answer.
     *
     * Without this, offline is permanent. The only other restore path is
     * _syncNode() seeing available = true, which needs either a full adapter
     * sync (startup and reconnect only) or a protocol-pushed node_updated
     * event — and not every protocol pushes one. Matter self-heals through
     * matterjs-server's node events; YoLink has no equivalent, so a device that
     * failed its startup ping stayed offline until the next server restart.
     *
     * Adapters are resolved per row through App[protocol] — the same convention
     * Event.onNodeChange() uses — so a protocol added later is covered here
     * with no change.
     */
    async recheckOfflineNodes() {
        if (this._recheckRunning) return;
        this._recheckRunning = true;

        try {
            const rows = await this.App.Database.all(
                `SELECT node_cid, node_id, protocol FROM node WHERE status = 2`
            );
            if (rows.length === 0) return;

            let restored = 0;

            for (const row of rows) {
                // Startup verification already owns this node — it has its own
                // retry schedule and hasn't given up on it yet.
                if (this._pendingVerification.has(row.node_cid)) continue;

                // No adapter mounted at all — the protocol is disabled.
                const Adapter = this.App[row.protocol];
                if (!Adapter) continue;

                let reachable = false;
                try {
                    // A ping while the adapter's own transport is down would
                    // fail for a reason that has nothing to do with the node —
                    // and on a cloud protocol it would spend an API call to
                    // learn that.
                    if (!Adapter.isConnected()) continue;
                    reachable = await Adapter.pingNode(row.node_id);
                } catch (error) {
                    log(this.App, 'WARN', 'SyncService.recheckOfflineNodes',
                        `Ping failed for ${row.node_cid}: ${error.message}`);
                    continue;
                }
                if (!reachable) continue;

                log(this.App, 'INFO', 'SyncService.recheckOfflineNodes',
                    `Offline node answered — restoring: ${row.node_cid}`);

                // syncNodeById owns the whole restore: _syncNode() sees the node
                // available, _handleNodeRestored() clears the broken flags and
                // sets status ONLINE, then the endpoints and clusters that
                // _handleNodeOffline() removed are re-indexed.
                try {
                    await this.syncNodeById(Adapter, row.node_id);
                    restored++;
                } catch (error) {
                    log(this.App, 'ERROR', 'SyncService.recheckOfflineNodes',
                        `Restore sync failed for ${row.node_cid}`, error);
                }
            }

            log(this.App, restored > 0 ? 'INFO' : 'DEBUG', 'SyncService.recheckOfflineNodes',
                `Re-checked ${rows.length} offline node(s) — ${restored} restored`);
        } finally {
            this._recheckRunning = false;
        }
    }

    /**
     * Returns true if the node is currently mid-sync after a restore.
     * Used by DeviceService to suppress false-positive sync-fault errors
     * when attribute events arrive before cluster indexing is complete.
     *
     * @param {string} node_cid
     * @returns {boolean}
     */
    isRestoringNode(node_cid) {
        return this._restoringNodes.has(node_cid);
    }

    /**
     * Fetch all nodes from the adapter, sync each one, and rebuild the
     * DeviceService index from scratch.
     *
     * Also detects availability transitions:
     *   - OFFLINE nodes that reappear are restored before syncing.
     *   - ONLINE nodes that disappear are marked OFFLINE after the loop.
     *
     * @param {ProtocolAdapter} Adapter
     */
    async _syncNodes(Adapter) {
        let node_list;
        try {
            node_list = await Adapter.getNodeList();
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService', 'Failed to retrieve nodes from adapter', error);
            return;
        }

        // Query DB for nodes currently ONLINE or OFFLINE for this fabric.
        // We track which ones appear in the adapter list to detect transitions.
        const db_rows = await this.App.Database.all(`
            SELECT node_cid, status FROM node
            WHERE node_cid LIKE ? AND status IN (1, 2)
        `, [`${Adapter.Fabric.fabric_cid}.%`]);
        const tracked_nodes = new Map(db_rows.map(r => [r.node_cid, r.status]));

        // Clear only this adapter's entries from the index — not the whole index —
        // so other adapters' nodes are not disturbed on reconnect.
        this.App.DeviceService.clearIndexByFabric(Adapter.Fabric.fabric_cid);

        for (const Node_Info of node_list) {
            const node_cid = buildId(Adapter.protocol, Adapter.Fabric.fabric_id, Node_Info.node_id);

            // Mark this node as seen — remove from tracking set regardless of availability
            tracked_nodes.delete(node_cid);

            // NOTE: presence in the commissioned-node list says nothing about
            // reachability — getNodeList() returns every commissioned node,
            // including unreachable ones. Restoring an OFFLINE node here fired a
            // false "back online" alert (immediately followed by an "offline"
            // one) on every boot. _syncNode() below owns the restore: it checks
            // Node_Info.available and restores only a genuinely reachable node.

            try {
                // Cache is already primed by getNodeList() — _syncNode() can
                // call getEndpointList/getClusterList directly
                await this._syncNode(Adapter, Node_Info);
            } catch (error) {
                log(this.App, 'ERROR', 'SyncService', `Failed to sync node ${Node_Info.node_id}`, error);
            }
        }

        // Any nodes remaining in tracked_nodes were not found this sync pass.
        for (const [node_cid, status] of tracked_nodes) {
            if (status === 1) {
                log(this.App, 'INFO', 'SyncService._syncNodes', `Node not found in sync — marking offline: ${node_cid}`);
                await this._handleNodeOffline(node_cid);
            } else {
                log(this.App, 'DEBUG', 'SyncService._syncNodes', `Node still offline: ${node_cid}`);
            }
        }

        log(this.App, 'INFO', 'SyncService',
            `Sync complete — ${node_list.length} node(s) synced from fabric ${Adapter.Fabric.fabric_cid}`
        );
    }

    // ========================================================================
    // INCREMENTAL SYNC (single node)
    // ========================================================================

    /**
     * Sync a single node by its raw node_id.
     * Fetches fresh data from the adapter, syncs to the database, and updates
     * both the fabric's node collection and the DeviceService index.
     *
     * Safe to call for both new nodes and existing nodes — the database write
     * and in-memory structures handle both cases correctly.
     *
     * Called by Event.onNodeChange() for node_added and node_updated events.
     *
     * @param {ProtocolAdapter} Adapter
     * @param {number}          node_id  - Raw protocol node ID
     */
    async syncNodeById(Adapter, node_id) {
        // Chain onto any sync already running for this node. See _syncLocks
        // comment in the constructor for the rationale.
        const previous = this._syncLocks.get(node_id) ?? Promise.resolve();
        const next = previous.then(async () => {
            const node_info = await Adapter.getNodeInfo(node_id);

            if (!node_info) {
                log(this.App, 'WARN', 'SyncService.syncNodeById', `Node ${node_id} not found on adapter`);
                return;
            }

            try {
                await this._syncNode(Adapter, node_info);
            } catch (error) {
                log(this.App, 'ERROR', 'SyncService.syncNodeById', `Failed to sync node ${node_id}`, error);
            }
        });

        // Store the new tail of the chain. Clean up when it settles so the Map
        // doesn't grow unbounded — only the currently-pending sync (if any)
        // stays referenced. Use .finally with identity check so a stale entry
        // isn't deleted out from under a freshly-queued follow-up.
        this._syncLocks.set(node_id, next);
        // Clean up when the chain settles. Use then(cleanup, cleanup) rather than
        // finally() so a rejection on `next` is consumed on this branch —
        // finally() re-throws, which would surface as an unhandled rejection on
        // this orphaned branch (the returned `next` is awaited/caught separately).
        const cleanup = () => {
            if (this._syncLocks.get(node_id) === next) {
                this._syncLocks.delete(node_id);
            }
        };
        next.then(cleanup, cleanup);

        return next;
    }

    /**
     * Sync a single node from a node_info object (already fetched from adapter).
     * Handles both full-sync and incremental-sync paths.
     *
     * For incremental sync, stale index entries for this node are removed
     * before re-indexing so they don't linger if endpoints changed.
     *
     * If the adapter reports the node as not available, _handleNodeOffline() is
     * called and the method returns early — nothing is indexed for an offline node.
     * If the node was OFFLINE and is now available, _handleNodeRestored() clears
     * broken flags before the sync proceeds.
     *
     * @param {ProtocolAdapter} Adapter
     * @param {object}          Node_Info  - Clean node info from ProtocolAdapter
     */
    async _syncNode(Adapter, Node_Info) {
        const Node = NodeDef.fromProtocolData(Node_Info);

        // null/undefined means the adapter didn't report availability — assume online.
        const node_available = Node_Info.available == null ? true : !!Node_Info.available;

        // Check current DB status before syncing.
        const existing_row = await this.App.Database.get(
            'SELECT status FROM node WHERE node_cid = ?', [Node.node_cid]
        );
        const current_status = existing_row?.status;

        // If the adapter says the node is not reachable, mark it offline.
        // Still index its full structure: adapters serve a node's last-known
        // topology and attribute values from their sync cache even when the
        // node is unreachable (matter.js persists the attribute cache; YoLink
        // declares topology from its device map). Indexing endpoints AND
        // clusters keeps an offline node fully visible to pickers, groups and
        // watches — its values are just stale/absent until it returns. Fall
        // back to the DB endpoint rows when the adapter has nothing cached.
        if (!node_available) {
            if (current_status === 1) {
                log(this.App, 'INFO', 'SyncService._syncNode', `Node not reachable: ${Node.node_cid}`);
                await this._handleNodeOffline(Node.node_cid);
            }
            Node.status = 2;

            let endpoint_list = [];
            try {
                endpoint_list = await Adapter.getEndpointList(Node.node_id);
            } catch (error) {
                log(this.App, 'WARN', 'SyncService._syncNode',
                    `Offline-node structure read failed for ${Node.node_cid} — using DB endpoints`, error);
            }

            if (endpoint_list.length > 0) {
                // Same stale-entry cleanup as the online path so an incremental
                // re-sync of an offline node can't leave orphaned index entries.
                this.App.DeviceService.removeClustersByNode(Node.node_cid);
                this.App.DeviceService.removeEndpointsByNode(Node.node_cid);
                this.App.DeviceService.removeNode(Node.node_cid);
                this.App.DeviceService.indexNode(Node);
                await this._syncEndpoints(Adapter, Node);
            } else {
                this.App.DeviceService.indexNode(Node);
                await this._indexEndpointsFromDatabase(Node);
            }
            return;
        }

        // Node is reachable. If it was OFFLINE, restore it before syncing —
        // this is THE restore path for both full and incremental sync (the
        // availability flag is only known here, so _syncNodes() cannot do it).
        const wasOffline = current_status === 2;
        if (wasOffline) {
            await this._handleNodeRestored(Node.node_cid);
        }

        const result = await Node.syncToDatabase(this.App.Database);

        if (result !== 'unchanged') {
            log(this.App, 'INFO', 'SyncService._syncNode', `Node ${result}: ${Node.node_cid}`);
        }

        // Mark restoring for the whole index-rebuild window. matter.js can push
        // attribute_updated events the moment start_listening completes — if one
        // lands while CLUSTERS is half-empty, DeviceService.processAttributeChange
        // uses this flag to log DEBUG instead of ERROR (which would fire the
        // system error alert on every boot).
        this._restoringNodes.add(Node.node_cid);

        try {
            // Remove stale index entries for this node before re-indexing
            // (handles incremental updates where endpoints may have changed)
            this.App.DeviceService.removeClustersByNode(Node.node_cid);
            this.App.DeviceService.removeEndpointsByNode(Node.node_cid);
            this.App.DeviceService.removeNode(Node.node_cid);

            // Add to flat node index
            this.App.DeviceService.indexNode(Node);

            // Walk down into endpoints and clusters
            await this._syncEndpoints(Adapter, Node);

            // Rebuild the user-facing device / device_service rows for this node.
            try {
                await this.App.Device.syncNode(Node);
            } catch (error) {
                log(this.App, 'ERROR', 'SyncService._syncNode', `Device sync failed for ${Node.node_cid}`, error);
            }

            // A restored node's clusters/attributes are only in the index as of
            // now. The earlier node.online broadcast made clients refetch the
            // device list BEFORE this re-index, so their summary cards cached
            // blank attribute values. Tell them to refetch now that the data is
            // complete.
            if (wasOffline) {
                this.App.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            }
        } finally {
            this._restoringNodes.delete(Node.node_cid);
        }
    }

    // ========================================================================
    // NODE REMOVAL
    // ========================================================================

    /**
     * Hard-delete a node from the database and all related records.
     *
     * Steps:
     *   1. Flag action records for all clusters on this node.
     *   2. Flag direct cluster watch records for all clusters on this node.
     *   3. Flag group watch records for groups that contain this node's clusters.
     *   4. Cascade-delete the node's device / device_service rows (endpoint
     *      type persistence rides on device_service — no `endpoint` table).
     *   5. Hard-delete the node record.
     *   6. Sweep every remaining reference to the node's cids (group and kit
     *      membership, favorites, pending timers, service settings, bridge
     *      links) — see CidReferences.
     *   7. Remove from DeviceService indexes.
     *
     * Steps 1-3 flag using LIKE on the node_cid prefix, because cluster_cids and
     * endpoint_cids all start with the node_cid (e.g. "matter.fabric.1.0.6").
     *
     * Step 6 deliberately does NOT list tables here. Every attempt to keep such
     * a list current has fallen behind the schema — a group member for a removed
     * node survived, invisible in the UI, until a routine commanded it. The
     * registry is the list, and its boot audit catches the next column added.
     *
     * @param {ProtocolAdapter} Adapter
     * @param {number}          node_id
     */
    async removeNode(Adapter, node_id) {
        const node_cid = buildId(Adapter.protocol, Adapter.Fabric.fabric_id, node_id);

        log(this.App, 'INFO', 'SyncService.removeNode', `Removing node: ${node_cid}`);

        const db = this.App.Database;

        try {
            await this.App.Routine.flagActionsBrokenByNode(db, node_cid);
            log(this.App, 'INFO', 'SyncService.removeNode', `Flagged routine actions for node ${node_cid}`);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService.removeNode', `Failed to flag routine actions: ${node_cid}`, error);
        }

        try {
            await this.App.Watch.flagBrokenByNode(db, node_cid);
            log(this.App, 'INFO', 'SyncService.removeNode', `Flagged watches for node ${node_cid}`);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService.removeNode', `Failed to flag watches: ${node_cid}`, error);
        }

        try {
            await this.App.Device.deleteByNode(node_cid);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService.removeNode', `Failed to delete devices: ${node_cid}`, error);
        }

        // Note: endpoint persistence rides on device_service now (no `endpoint`
        // table) — Device.deleteByNode() above already cleared those rows.

        try {
            await NodeDef.deleteRecord(db, node_cid);
            log(this.App, 'INFO', 'SyncService.removeNode', `Deleted node record: ${node_cid}`);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService.removeNode', `Failed to delete node record: ${node_cid}`, error);
        }

        // Runs last: the sweep asks "does the target still exist", so it can only
        // find this node's leftovers once the rows above are actually gone.
        try {
            await sweepCidReferences(this.App, { reason: `node removed ${node_cid}` });
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService.removeNode', `Reference sweep failed: ${node_cid}`, error);
        }

        // Always purge from DeviceService flat indexes regardless of DB errors
        this.App.DeviceService.removeClustersByNode(node_cid);
        this.App.DeviceService.removeEndpointsByNode(node_cid);
        this.App.DeviceService.removeNode(node_cid);
        log(this.App, 'INFO', 'SyncService.removeNode', `Node removed from indexes: ${node_cid}`);
    }

    // ========================================================================
    // AVAILABILITY MANAGEMENT
    // ========================================================================

    /**
     * Mark a node as OFFLINE and flag all dependent routine and watch
     * records as broken.
     *
     * Each statement runs independently — partial success is better than
     * rolling everything back and leaving stale data. Any failure sets
     * needs_reconciliation = 1 so the next reconciliation pass retries.
     *
     * @param {string} node_cid
     */
    /**
     * Load endpoints for an offline node from the database and index them
     * so that endpoint type names remain visible in the UI while offline.
     */
    async _indexEndpointsFromDatabase(Node) {
        // device_service persists (endpoint_type_id, revision) per user-facing
        // service endpoint — the last-known type cache that lets an offline node
        // keep its service names in the UI. Root endpoint 0 is not stored there
        // (never a service), so it is not re-indexed while offline — intentional.
        const rows = await this.App.Database.all(
            'SELECT endpoint_cid, endpoint_type_id, endpoint_type_revision FROM device_service WHERE endpoint_cid LIKE ?',
            [`${Node.node_cid}.%`]
        );
        for (const row of rows) {
            const Ep = EndpointDef.fromProtocolData(
                row.endpoint_cid,
                row.endpoint_type_id,
                row.endpoint_type_revision,
            );
            const Dict_Entry = this.App.Dictionaries
                ?.ENDPOINT_TYPE_DICT?.[Node.protocol]
                ?.[row.endpoint_type_id];
            Ep.endpoint_type_name     = Dict_Entry?.name     ?? null;
            Ep.endpoint_type_category = Dict_Entry?.category ?? null;
            this.App.DeviceService.indexEndpoint(Ep);
        }
    }

    /**
     * Guarantee a node is present in the DeviceService index, hydrating it
     * (plus its endpoints) from the database when missing. The offline/restore
     * handlers can fire while the index is empty or partial — during the boot
     * full-sync window (clearIndexByFabric has run, re-indexing hasn't) — and
     * everything downstream that renders a user-facing name (cidName, scrubCids)
     * resolves through the index. Without this, those alerts show the raw cid.
     *
     * @param {string} node_cid
     */
    async _ensureNodeIndexed(node_cid) {
        if (this.App.DeviceService.getNode(node_cid)) return;

        const row = await this.App.Database.get(
            'SELECT * FROM node WHERE node_cid = ?', [node_cid]);
        if (!row) return;   // unknown node — nothing to hydrate

        const Node = new NodeDef(row);
        this.App.DeviceService.indexNode(Node);
        await this._indexEndpointsFromDatabase(Node);
    }

    async _handleNodeOffline(node_cid) {
        // The handler mutates the indexed Node and renders a user-facing name —
        // make sure the node is resolvable even mid-boot-sync.
        await this._ensureNodeIndexed(node_cid);

        // The device's importance sets both how loudly we log and how (or whether) the
        // user is notified. benign = INFO (offline is normal), non_critical =
        // WARN, critical = ERROR. The importance-driven offline alert fires below, so
        // suppress the generic system.error here — the user isn't told twice.
        const importance_row  = await this.App.Database.get(
            `SELECT importance FROM node WHERE node_cid = ?`, [node_cid]);
        const importance      = importance_row?.importance ?? 'non_critical';
        const log_level = importance === 'critical' ? 'ERROR' : importance === 'benign' ? 'INFO' : 'WARN';
        log(this.App, log_level, 'SyncService._handleNodeOffline', `Node went offline: ${node_cid}`,
            null, { suppress_alert: true });

        try {
            await NodeDef.setStatus(this.App.Database, node_cid, 2);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService._handleNodeOffline', `Failed to set node OFFLINE: ${node_cid}`, error);
        }

        const flagsFailed = await this._flagBrokenRecords(node_cid);

        this.App.DeviceService.removeClustersByNode(node_cid);

        const Node = this.App.DeviceService.getNode(node_cid);
        if (Node) {
            Node.status = 2;
            Node.needs_reconciliation = flagsFailed;
        }
        if (flagsFailed) this._pendingReconciliation.add(node_cid);

        this.App.EventLog.record({
            event_type:   'node_status',
            source:       'device',
            initiated_by: 'device',
            target_cid:   node_cid,
            old_value:    'online',
            new_value:    'offline',
        });

        this.App.broadcastEvent(EVENTS.DEVICE_UPDATED, { node_cid, status: 2, importance });

        // Derive the node's display label (service type + location) the same way
        // the UI and log scrubber do. device_service.name is NULL by design until
        // a user renames, so getName() would yield nothing here and the alert
        // would print the raw cid — cidName resolves to a real name instead.
        const offline_name = await cidName(this.App, node_cid);

        // Channels per importance come from the house offline_policy (config), not from
        // hard-coded rules. benign stays silent.
        await this.App.Notification?.fireOffline(importance, 'offline', {
            node_name: offline_name,
            node_cid,
        });
    }

    /**
     * Restore a node that has come back ONLINE after being OFFLINE.
     * Clears broken flags on all dependent routine and watch records,
     * then sets node status to ONLINE.
     *
     * Must be called BEFORE _syncNode() re-syncs the device data — this clears
     * the broken state first; the normal sync path then refreshes all values.
     *
     * @param {string} node_cid
     */
    async _handleNodeRestored(node_cid) {
        // Same mid-boot-sync guard as _handleNodeOffline.
        await this._ensureNodeIndexed(node_cid);

        log(this.App, 'INFO', 'SyncService._handleNodeRestored', `Restoring node: ${node_cid}`);

        this._restoringNodes.add(node_cid);

        const clearFailed = await this._clearBrokenRecords(node_cid);

        try {
            await NodeDef.setStatus(this.App.Database, node_cid, 1);
            // Clear any offline acknowledgement — this outage is over. Not needed
            // for correctness (a future outage stamps a new offline_since the old
            // ack can't match), but it keeps the row clean.
            await this.App.Database.run(
                `UPDATE node SET offline_acked_since = NULL WHERE node_cid = ?`, [node_cid]);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService._handleNodeRestored', `Failed to set node ONLINE: ${node_cid}`, error);
        }

        const Node = this.App.DeviceService.getNode(node_cid);
        if (Node) {
            Node.status = 1;
            Node.needs_reconciliation = clearFailed;
        }
        if (clearFailed) {
            this._pendingReconciliation.add(node_cid);
        } else {
            this._pendingReconciliation.delete(node_cid);
        }

        this.App.EventLog.record({
            event_type:   'node_status',
            source:       'device',
            initiated_by: 'device',
            target_cid:   node_cid,
            old_value:    'offline',
            new_value:    'online',
        });

        const importance_row = await this.App.Database.get(
            `SELECT importance FROM node WHERE node_cid = ?`, [node_cid]);
        const importance     = importance_row?.importance ?? 'non_critical';

        this.App.broadcastEvent(EVENTS.DEVICE_UPDATED, { node_cid, status: 1, importance });

        // Same derived-label resolution as the offline path (see _handleNodeOffline).
        const online_name = await cidName(this.App, node_cid);

        // Recovery notification follows the same importance policy as offline. Most
        // levels stay quiet on recovery (no "back online" ping); critical
        // announces it by default.
        await this.App.Notification?.fireOffline(importance, 'recovered', {
            node_name: online_name,
            node_cid,
        });
    }

    /**
     * Re-run broken-flag updates for any nodes that failed during a previous
     * offline/restore cycle (needs_reconciliation = 1).
     *
     * Called at startup and on a periodic interval by Server.js.
     */
    async reconcilePendingNodes() {
        if (this._pendingReconciliation.size === 0) return;

        log(this.App, 'INFO', 'SyncService.reconcilePendingNodes',
            `Reconciling ${this._pendingReconciliation.size} node(s)`);

        for (const node_cid of this._pendingReconciliation) {
            const Node = this.App.DeviceService.getNode(node_cid);
            if (!Node) {
                this._pendingReconciliation.delete(node_cid);
                continue;
            }

            let failed;
            if (Node.status === 2) {
                failed = await this._flagBrokenRecords(node_cid);
            } else if (Node.status === 1) {
                failed = await this._clearBrokenRecords(node_cid);
            } else {
                log(this.App, 'WARN', 'SyncService.reconcilePendingNodes',
                    `Node ${node_cid} has unexpected status ${Node.status} — skipping`);
                continue;
            }

            if (!failed) {
                Node.needs_reconciliation = false;
                this._pendingReconciliation.delete(node_cid);
                log(this.App, 'INFO', 'SyncService.reconcilePendingNodes', `Reconciled: ${node_cid}`);
            }
        }
    }

    // ========================================================================
    // BROKEN FLAG HELPERS
    // ========================================================================

    /**
     * Flag all action and watch records broken for this node.
     * Each call runs independently — partial success is preserved.
     * Returns true if any statement failed (caller sets needs_reconciliation).
     *
     * @param {string} node_cid
     * @returns {Promise<boolean>} failed
     */
    async _flagBrokenRecords(node_cid) {
        let failed = false;

        try {
            await this.App.Routine.flagActionsBrokenByNode(this.App.Database, node_cid);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService._flagBrokenRecords', `Failed to flag routine actions: ${node_cid}`, error);
            failed = true;
        }

        try {
            await this.App.Watch.flagBrokenByNode(this.App.Database, node_cid);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService._flagBrokenRecords', `Failed to flag watches: ${node_cid}`, error);
            failed = true;
        }

        return failed;
    }

    /**
     * Clear broken flags on all action and watch records for this node.
     * Each call runs independently — partial success is preserved.
     * Returns true if any statement failed (caller sets needs_reconciliation).
     *
     * @param {string} node_cid
     * @returns {Promise<boolean>} failed
     */
    async _clearBrokenRecords(node_cid) {
        let failed = false;

        try {
            await this.App.Routine.clearActionsBrokenByNode(this.App.Database, node_cid);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService._clearBrokenRecords', `Failed to clear routine action flags: ${node_cid}`, error);
            failed = true;
        }

        try {
            await this.App.Watch.clearBrokenByNode(this.App.Database, node_cid);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService._clearBrokenRecords', `Failed to clear watch flags: ${node_cid}`, error);
            failed = true;
        }

        return failed;
    }

    // ========================================================================
    // ENDPOINT / CLUSTER SYNC
    // ========================================================================

    async _syncEndpoints(Adapter, Node) {
        const Endpoint_List = await Adapter.getEndpointList(Node.node_id);

        // Detect whether this node is a bridge — an endpoint whose dict entry has
        // system_name 'Aggregator' indicates a bridge. Update DB and in-memory node if so.
        // Resolve the Aggregator type_id from the dict using Node.protocol; raw adapter
        // Endpoint_List items do not carry a protocol field, so ep.protocol is unavailable.
        const endpointTypeDict = this.App.Dictionaries?.ENDPOINT_TYPE_DICT;
        const aggregatorTypeId = Object.values(endpointTypeDict?.[Node.protocol] ?? {})
            .find(e => e.name === 'Aggregator')?.endpoint_type_id ?? null;
        const isBridge = aggregatorTypeId != null &&
            Endpoint_List.some(ep => ep.endpoint_type_id === aggregatorTypeId);
        if (isBridge && !Node.is_bridge) {
            await this.App.Database.run(
                'UPDATE node SET is_bridge = 1 WHERE node_cid = ?', [Node.node_cid]
            );
            Node.is_bridge = 1;
            log(this.App, 'INFO', 'SyncService._syncEndpoints', `Bridge detected: ${Node.node_cid}`);
        }

        for (const Ep_Info of Endpoint_List) {
            const endpoint_cid = buildId(Node.protocol, Node.fabric_id, Node.node_id, Ep_Info.endpoint_id);

            // Check for a known manufacturer quirk — some devices deliberately report
            // incorrect endpoint type IDs. The corrected value is transparent to all
            // downstream logic; nothing else in the system knows about the quirk.
            const quirked_type_id = this.App.Dictionaries?.NODE_QUIRK_MAP
                ?.[Node.protocol]?.[Node.vendor_id]?.[Node.product_id]?.[Ep_Info.endpoint_id];
            const effective_type_id = quirked_type_id ?? Ep_Info.endpoint_type_id;
            if (quirked_type_id != null) {
                log(this.App, 'INFO', 'SyncService._syncEndpoints',
                    `Quirk: ${endpoint_cid} type ${Ep_Info.endpoint_type_id} → ${quirked_type_id}`);
            }

            // Sync clusters for every endpoint — including root endpoint 0
            // which holds node-level attributes (WiFi RSSI etc.)
            // Pass effective_type_id so ValueResolver can select the correct
            // adapter row even before the endpoint is indexed into DeviceService.
            await this._syncClusters(Adapter, Node, Ep_Info.endpoint_id, effective_type_id ?? 0);

            if (effective_type_id == null) {
                log(this.App, 'WARN', 'SyncService', `Endpoint type missing for ${endpoint_cid} — skipped`);
                continue;
            }

            const Ep = EndpointDef.fromProtocolData(
                endpoint_cid,
                effective_type_id,
                Ep_Info.endpoint_type_revision,
            );

            // Resolve human-readable type name and category from the dictionary.
            const Dict_Entry = this.App.Dictionaries
                ?.ENDPOINT_TYPE_DICT?.[Node.protocol]
                ?.[effective_type_id];
            if (!Dict_Entry?.name) {
                log(this.App, 'MISSING_DATA', 'SyncService._syncEndpoints', `Dictionary endpoint_type_dict missing for protocol=${Node.protocol}, endpoint_type_id=${effective_type_id} — skipped`);
            }
            Ep.endpoint_type_name     = Dict_Entry?.name     || Ep.endpoint_type_name;
            Ep.endpoint_type_category = Dict_Entry?.category || Ep.endpoint_type_category;

            // Add to DeviceService flat index — no hierarchy wiring.
            // The endpoint's type is persisted by Device.syncNode() into
            // device_service (runs right after this walk); the endpoint domain
            // object itself is memory-only, like clusters and attributes.
            this.App.DeviceService.indexEndpoint(Ep);
        }
    }

    async _syncClusters(Adapter, Node, endpoint_id, endpoint_type_id = 0) {
        const Cluster_List = await Adapter.getClusterList(Node.node_id, endpoint_id);

        for (const Cluster_Info of Cluster_List) {
            const cluster_cid = buildId(Node.protocol, Node.fabric_id, Node.node_id, endpoint_id, Cluster_Info.cluster_id);

            const Cluster = ClusterDef.fromProtocolData(cluster_cid, Cluster_Info.revision, Cluster_Info.is_server);

            // Resolve each raw attribute value through ValueResolver — the same
            // path used by DeviceService.processAttributeChange() for live events.
            // endpoint_type_id is passed explicitly so the correct adapter row is
            // selected before the endpoint is indexed into DeviceService.
            for (const [attribute_id, raw_value] of Cluster_Info.attributes) {
                // Object/array values cannot be embedded in a dot-separated CID without
                // being coerced to "[object Object]". For those, build the CID only to
                // the attribute level and pass the real value directly to the resolver.
                // Primitive values continue to use the full event_cid as before.
                const is_object = raw_value !== null && raw_value !== undefined && typeof raw_value === 'object';
                const event_cid = is_object
                    ? buildId(cluster_cid, attribute_id)
                    : buildId(cluster_cid, attribute_id, raw_value);
                const result = await this.App.ValueResolver.resolve(
                    event_cid,
                    endpoint_type_id,
                    is_object ? raw_value : undefined
                );
                // Store resolved value if dict entry exists, otherwise store raw value.
                // Always store so every attribute is visible in console/UI.
                if (result !== null) {
                    Cluster.applyResolvedValue(attribute_id, result);
                } else {
                    Cluster.setAttribute(attribute_id, raw_value);
                }
            }

            // Derive active feature codes from FeatureMap (attribute 65532).
            // Stored on the cluster record so command handlers can filter
            // feature-gated commands without any live DB queries.
            const feature_map_value = Number(Cluster.getFeatureMap() ?? 0);
            const bit_dict_key      = `${Node.protocol}_${Cluster_Info.cluster_id}`;
            const bit_dict_rows     = this.App.Dictionaries?.CLUSTER_BIT_DICT?.[bit_dict_key] ?? [];
            Cluster.active_features = bit_dict_rows
                .filter(row => (feature_map_value & (1 << row.bit_position)) !== 0)
                .map(row => row.code);

            this.App.DeviceService.indexCluster(Cluster);

//            const stored_count = Cluster.getAttributeCount();
//            log(this.App, 'DEBUG', 'SyncService._syncClusters',
//                `Cluster: node=${Node.node_id} ep=${endpoint_id} cluster=${Cluster_Info.cluster_id} ` +
//                `(${stored_count}/${raw_count} attributes stored)`
//            );
        }
    }
}
