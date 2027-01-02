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
//   Full sync:        syncAdapter() — rebuilds every node of one fabric.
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
//           _buildClusters(Adapter, Node, endpoint_id) → Cluster[]
//
// Removal:
//   removeNode() — hard-deletes from the database, cascades broken flags to
//                  dependent action and watch records, then removes
//                  from DeviceService indexes.
//
// Availability:
//   _enqueueVerification() — THE way a node is suspected of being gone. Probes
//                            it VERIFY_MAX_ATTEMPTS times before anyone says so.
//   _handleNodeOffline()  — marks node OFFLINE, flags dependent records. Called
//                           only once the probes have actually failed.
//   _handleNodeRestored() — clears broken flags, marks node ONLINE.
//   recheckOfflineNodes() — periodic re-ping of OFFLINE nodes; restores any
//                           that answer. Without it, offline is permanent for
//                           any protocol that doesn't push a status event.
//
// ★ Two rules this file exists to keep, both learned the hard way:
//   1. Not being able to reach a node is not evidence about the node. An
//      adapter that cannot answer, and one that has not answered YET, are both
//      statements about the adapter — route them through the verification
//      queue, never straight to OFFLINE.
//   2. The index and the node table must never disagree about status. The
//      device list reads the index; the offline ack, the re-check and the
//      inventory read the table. When they diverge the product contradicts
//      itself and no repair path can see it. _reconcileIndexStatus() asserts it
//      after every full sync.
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

import { log, cidName, isEnabled, enabledFlag } from '../../../shared/Utils.js';
import { buildId }                  from '../../../shared/cid.js';
import { levelOfResponse, LEVEL } from '../../../shared/Severity.js';
import { EVENTS, ORIGIN, LOG_EVENT, OFFLINE_RECHECK_SECONDS_DEFAULT, OFFLINE_RECHECK_MIN_SECONDS } from '../../../shared/Shared.js';
import { Node as NodeDef }          from './Node.js';
import { Endpoint as EndpointDef }  from './Endpoint.js';
import { Cluster as ClusterDef }    from './Cluster.js';
import { sweepCidReferences }       from '../storage/CidReferences.js';
import { CATALOG_NAME }             from '../storage/Dictionaries.js';
import { REMOVED_HOW }              from '../managers/RemovedNames.js';
import { refreshNeighbor }          from '../host/Network.js';
import { Periodic }                 from '../Periodic.js';

// Startup verification: number of ping attempts before declaring a node offline.
// Interval between attempts gives slow-booting devices time to come up.
const VERIFY_MAX_ATTEMPTS  = 3;
const VERIFY_INTERVAL_MS   = 30_000;   // 30 seconds between attempts

// Full-sync retry. When the adapter's own device-list call fails, no node was
// synced and nothing else will re-run the sync: syncAdapter() is wired to
// onConnected, which does not fire again while the link stays up. Without this
// the fabric stays unsynced until someone restarts the server. Backoff is capped
// so a long cloud outage settles into a steady retry instead of hammering an API
// that is already refusing — the failure that motivated this was a rate limit.
const RESYNC_BASE_MS = 30_000;
const RESYNC_MAX_MS  = 300_000;

// How many consecutive fabric-wide verification failures are re-synced before
// the pings are taken at face value and the nodes are marked offline. Bounds the
// benefit of the doubt an unreachable adapter gets.
const FABRIC_WIDE_MAX_RESYNCS = 3;

export class SyncService {
    constructor(App) {
        this.App = App;

        // Startup verification state.
        // Maps node_cid -> { node_id, Adapter, attempts }
        // Nodes that failed the first ping are retried up to VERIFY_MAX_ATTEMPTS
        // times before being declared offline — this handles the common case where
        // the server boots faster than the devices (e.g. after a power outage).
        this._pendingVerification = new Map();

        // The retry loop. ★ A pass pings every queued node SERIALLY, so it can
        // outlive its own 30s interval — and when this was a setInterval, the
        // next tick started a second pass over the same queue: both spent an
        // attempt on each node, so a node could exhaust VERIFY_MAX_ATTEMPTS in
        // one interval and be declared offline after a single real round of
        // probes. It carried a hand-written _verificationRunning re-entrancy
        // guard for exactly that. Periodic re-arms only after a pass RETURNS,
        // which makes the overlap structurally impossible instead of guarded
        // against — the same reason the re-check below it already used Periodic.
        this._Verify = new Periodic(App, {
            name:            'Startup verification',
            run:             () => this._runVerificationPass(),
            default_seconds: VERIFY_INTERVAL_MS / 1000,
            min_seconds:     VERIFY_INTERVAL_MS / 1000,
        });

        // Periodic offline re-check. A pass is one live ping per offline node,
        // serially, so it can outlast its own cadence — Periodic re-arms only
        // after the pass returns, which is what stops two passes double-pinging
        // the same devices.
        this._Recheck = new Periodic(App, {
            name:            'Offline re-check',
            run:             () => this.recheckOfflineNodes(),
            default_seconds: OFFLINE_RECHECK_SECONDS_DEFAULT,
            min_seconds:     OFFLINE_RECHECK_MIN_SECONDS,
        });

        // Full-sync retry state, keyed by protocol so adapters back off
        // independently. Maps protocol -> { timer, delay_ms, fabric_wide_failures }.
        this._resyncRetries = new Map();

        // Nodes we have a row for that the protocol's own list did NOT include
        // on its last full sync — gone from the YoLink account, or unpaired from
        // the Matter fabric while we were not running to hear it. Memory only:
        // the first sync after a boot answers it again. See isUnlisted().
        this._unlisted = new Set();

        // node_cids currently mid-sync after a restore. Used by DeviceService to
        // distinguish transient "cluster not yet indexed" from genuine sync faults.
        this._restoringNodes = new Set();

        // Per-node sync serialization. Matter often emits a flurry of related
        // events (node_added + endpoint_added × N) back-to-back for newly
        // commissioned nodes. Each event fires syncNodeById fire-and-forget
        // from the protocol adapter's dispatchEvent. Without a lock these would
        // run concurrently and race on the DeviceService cluster index, an
        // older read replacing a newer one.
        //
        // Maps node_id (number) → currently-running sync promise. The next call
        // chains onto the existing promise via .then() so syncs on the same
        // node serialize while different nodes proceed in parallel.
        //
        // ★ The full sync must take this lock too. It used to call _syncNode()
        // directly, so the boot loop and an event-driven syncNodeById() could
        // run on the SAME node at once — see _lastApplied below for what that
        // cost.
        this._syncLocks = new Map();

        // Maps node_cid → the fetch timestamp of the newest node data already
        // applied to that node. A full sync reads the whole node list ONCE and
        // then spends ~20s applying it one node at a time; a node_updated event
        // arriving mid-loop carries strictly fresher data. Without this, the
        // loop's stale snapshot lands last and wins.
        //
        // That is not hypothetical. At boot the devices are still being reached,
        // so the list can say
        // available:false for nodes that simply have not been reached yet. The
        // thermostat was read as unavailable at T+0.0s, reported itself
        // available at T+1.9s (restoring the DB row to ONLINE), and then the
        // still-running loop re-indexed it from the T+0.0s snapshot as OFFLINE.
        // Database ONLINE, index OFFLINE — and nothing could ever repair it,
        // because recheckOfflineNodes() looks for status = 2 in the DATABASE.
        // The card read offline forever while Ack, reading the DB, correctly
        // answered "this node is online, nothing to acknowledge" and did
        // nothing. Stale data must never overwrite fresh.
        this._lastApplied = new Map();

        // Protocols whose FULL sync is in flight right now. A boot's fills the
        // fabric's index node by node, so anything that reads the index as a
        // whole — AutoName's name sweep is the one — has to wait.
        // A Set rather than a flag because two adapters can be syncing at once.
        this._fullSyncs = new Set();

        // Whether the Ranges and the timed states are running (startTimed). Until
        // then a sync leaves them alone: startTimed covers every node indexed.
        this._timed_started = false;
    }

    /** True while any adapter's full sync is rebuilding the device index. */
    isSyncing() {
        return this._fullSyncs.size > 0;
    }

    /**
     * True while THIS protocol's full sync is rebuilding its fabric's index.
     *
     * Per-protocol rather than the broad isSyncing() because callers use it to
     * decide whether an empty index entry is expected or is a fault. Answering
     * for every protocol at once would let a genuine fault on one adapter hide
     * behind an unrelated adapter's sync — the blind spot has to be exactly as
     * wide as the fabric whose entries were actually cleared.
     *
     * @param {string} protocol
     */
    isSyncingProtocol(protocol) {
        return this._fullSyncs.has(protocol);
    }

    /**
     * Did the protocol's last full list leave this node out? Not "offline": an
     * offline device is still LISTED (getNodeList returns every commissioned
     * node, reachable or not). Unlisted means the account or fabric no longer
     * has it, so the useful offer is Remove — which itself asks again before it
     * forgets anything (NODE_REMOVE's still_paired check).
     *
     * ⚠ Only a list that ARRIVED can leave something out. A failed list call
     * returns from _syncNodes before this set is touched, so an outage never
     * reads as every device being gone.
     *
     * @param {string} node_cid
     */
    isUnlisted(node_cid) {
        return this._unlisted.has(node_cid);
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

        this._fullSyncs.add(Adapter.protocol);
        try {
            await this._syncAdapter(Adapter);
        } finally {
            this._fullSyncs.delete(Adapter.protocol);
            // The index this fabric owns is whole again, so a sweep this sync
            // deferred can finally name what it created. Only one that was
            // actually asked for runs — a sync that changed no names owes none.
            if (!this.isSyncing()) this.App.AutoName?.sweepIfOwed();
        }
    }

    /** syncAdapter's body — see there for why it is bracketed. */
    async _syncAdapter(Adapter) {
        const Fabric_Result = await Adapter.Fabric.syncFabricToDatabase(this.App.Database);
        if (Fabric_Result === 'inserted') {
            log(this.App, 'INFO', 'SyncService', `New fabric registered: ${Adapter.Fabric.fabric_cid}`);
        }

        // A failed sync must not be followed by a verification pass. The two
        // failures are not the same kind: _syncNodes() failing means the ADAPTER
        // could not answer, which says nothing about any individual node, while
        // verifyOnlineNodes() pings nodes one at a time and marks each silent one
        // offline. Running it after an aborted sync converted one adapter-level
        // error into an entire fabric marked offline — and, because the adapter
        // had no device list to resolve pings against, every ping was guaranteed
        // to fail. Retry the sync instead; that is the only thing that can
        // actually recover the fabric.
        const Answered = await this._syncNodes(Adapter);
        if (!Answered) {
            log(this.App, 'WARN', 'SyncService',
                `Sync aborted for ${Adapter.protocol} — skipping node verification ` +
                `(an adapter that cannot answer is not evidence that any node is offline)`);
            this._scheduleResync(Adapter);
            return;
        }

        // Verification reports a fabric-wide failure separately from a per-node
        // one, because only the former means "ask the adapter again". Clearing
        // the retry state is deliberately left until after a verification that
        // did NOT fail fabric-wide: clearing it on the sync alone would reset the
        // backoff on every retry, and a fabric that keeps failing verification
        // would re-sync forever at the base interval.
        if (!await this.verifyOnlineNodes(Adapter, Answered)) {
            this._scheduleResync(Adapter);
            return;
        }

        this._cancelResync(Adapter);

        // Re-resolve the state that is keyed to the device index, now that this
        // fabric is actually in it. Boot restores override holds exactly once,
        // just after the adapter block, on the assumption that connect() has
        // already synced — an assumption that silently fails whenever the
        // adapter isn't up yet. The restore then ran against an index holding no Matter devices, and every
        // hold whose on/off cluster couldn't be resolved was dropped. Tying the
        // restore to the index being populated, rather than to boot ordering,
        // removes the race and covers reconnects for free.
        await this.App.UserOverride.load();

        // Who each lock's codes belong to, read before anyone opens the app.
        this.App.DeviceService.readCredentialNames(this.App.DeviceService.credentialServices(Adapter.protocol));

        // The mesh, the moment there is an index to place it on. The walk is
        // memory-only, so a restart forgot every Thread signal until the
        // telemetry poller's first pass — a minute after boot, and never on an
        // install with that poller switched off. Seeded from history first
        // (awaited: clients connect after the boot sync, and their device list
        // should carry the badge), then walked without holding up the sync — a
        // border router that is slow to answer is not a failed sync.
        const protocol = Adapter.protocol;
        if (this.App.DeviceService.hasMeshNodes(protocol)) {
            await this.App.DeviceService.seedMeshSignals(protocol).catch(err =>
                log(this.App, 'WARN', 'SyncService', `${protocol} mesh signal seed failed: ${err.message}`));
            this.App.DeviceService.walkMeshInBackground(protocol);
        }
    }

    /**
     * Get (creating if needed) an adapter's retry state. One entry per protocol
     * holds both the backoff and the fabric-wide strike count, so the two stay
     * in step and are cleared together by _cancelResync().
     *
     * @param {ProtocolAdapter} Adapter
     */
    _resyncEntry(Adapter) {
        let entry = this._resyncRetries.get(Adapter.protocol);
        if (!entry) {
            entry = { timer: null, delay_ms: RESYNC_BASE_MS, fabric_wide_failures: 0 };
            this._resyncRetries.set(Adapter.protocol, entry);
        }
        return entry;
    }

    /**
     * Arm a full-sync retry for an adapter whose device-list call failed.
     * Idempotent — an already-armed adapter keeps its pending timer and simply
     * lengthens its backoff, so repeated failures can't stack timers.
     *
     * @param {ProtocolAdapter} Adapter
     */
    _scheduleResync(Adapter) {
        const entry = this._resyncEntry(Adapter);
        if (entry.timer) return;

        log(this.App, 'INFO', 'SyncService._scheduleResync',
            `Retrying ${Adapter.protocol} sync in ${entry.delay_ms / 1000}s`);

        entry.timer = setTimeout(() => {
            entry.timer = null;
            // Double the backoff before re-running, so a retry that fails again
            // waits longer; a success clears the whole entry via _cancelResync.
            entry.delay_ms = Math.min(entry.delay_ms * 2, RESYNC_MAX_MS);
            this.syncAdapter(Adapter).catch(error =>
                log(this.App, 'ERROR', 'SyncService._scheduleResync',
                    `Retry of ${Adapter.protocol} sync threw`, error));
        }, entry.delay_ms);
    }

    /**
     * Clear an adapter's retry state once a sync AND its verification both come
     * back clean, so the next unrelated failure starts again at RESYNC_BASE_MS
     * with no strikes rather than inheriting an outage that is already over.
     *
     * @param {ProtocolAdapter} Adapter
     */
    _cancelResync(Adapter) {
        const entry = this._resyncRetries.get(Adapter.protocol);
        if (!entry) return;
        if (entry.timer) clearTimeout(entry.timer);
        this._resyncRetries.delete(Adapter.protocol);
    }

    /**
     * Drop every pending sync retry. Called on shutdown so a scheduled retry
     * can't hold the process open or fire against a torn-down adapter.
     */
    stopResync() {
        for (const entry of this._resyncRetries.values()) {
            if (entry.timer) clearTimeout(entry.timer);
        }
        this._resyncRetries.clear();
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
     * A node that already answered during the sync is not asked again, and one
     * the adapter could not ask (pingNode's null) is queued with no attempt
     * spent.
     *
     * @param {ProtocolAdapter} Adapter
     * @param {Set<string>}     Answered - node_cids that answered during the sync
     * @returns {Promise<boolean>} false only when the whole fabric failed to
     *   answer, which is an adapter-level fault the caller should re-sync rather
     *   than a set of offline nodes. Per-node failures return true — they are
     *   handled here by the retry queue.
     */
    async verifyOnlineNodes(Adapter, Answered) {
        const db_rows = await this.App.Database.all(
            `SELECT node_cid, node_id FROM node WHERE node_cid LIKE ? AND status = 1`,
            [`${Adapter.Fabric.fabric_cid}.%`]
        );

        if (db_rows.length === 0) return true;

        log(this.App, 'DEBUG', 'SyncService.verifyOnlineNodes',
            `Verifying ${db_rows.length} online node(s)...`);

        const failed  = [];
        const unasked = [];
        for (const row of db_rows) {
            if (Answered.has(row.node_cid)) continue;
            // The adapter refused the first of these, so the rest would only
            // add to what it is refusing.
            const reachable = unasked.length > 0 ? null : await Adapter.pingNode(row.node_id);
            if (reachable === null)  unasked.push(row);
            else if (!reachable)     failed.push(row);
        }

        if (unasked.length > 0) {
            log(this.App, 'WARN', 'SyncService.verifyOnlineNodes',
                `${unasked.length} node(s) could not be asked (${Adapter.pingFailure(unasked[0].node_id) ?? 'no reason given'}) — ` +
                `status unchanged, will ask again every ${VERIFY_INTERVAL_MS / 1000}s: ` +
                unasked.map(r => r.node_cid).join(', '));
            for (const row of unasked) this._enqueueVerification(row.node_cid, row.node_id, Adapter);
        }

        if (failed.length === 0) {
            if (unasked.length > 0) return true;
            log(this.App, 'DEBUG', 'SyncService.verifyOnlineNodes', 'All nodes reachable');
            return true;
        }

        // Every node in the fabric failing at once is a statement about the
        // adapter, not about the devices: a cloud API refusing calls (rate limit,
        // outage) or a dropped link fails every ping identically, and pingNode()
        // cannot tell "the device did not answer" from "I could not ask". Devices
        // do not all die on the same second, so trust the likelier explanation and
        // re-sync instead of condemning the whole fabric.
        //
        // Bounded on purpose. Re-syncing forever would leave a fabric that really
        // is dead (a downed hub) reporting every device online on stale state, so
        // after FABRIC_WIDE_MAX_RESYNCS consecutive fabric-wide failures we stop
        // second-guessing the pings and let the nodes be marked offline normally.
        // The count clears via _cancelResync() on the first verification that
        // isn't fabric-wide, so only a continuing outage accumulates.
        if (db_rows.length > 1 && failed.length === db_rows.length) {
            const entry   = this._resyncEntry(Adapter);
            const strikes = ++entry.fabric_wide_failures;

            if (strikes <= FABRIC_WIDE_MAX_RESYNCS) {
                log(this.App, 'WARN', 'SyncService.verifyOnlineNodes',
                    `All ${failed.length} node(s) failed to answer on ${Adapter.protocol} — treating as an ` +
                    `adapter-level failure, not ${failed.length} offline device(s) ` +
                    `(attempt ${strikes}/${FABRIC_WIDE_MAX_RESYNCS})`);
                return false;
            }

            log(this.App, 'WARN', 'SyncService.verifyOnlineNodes',
                `${Adapter.protocol} still failing fabric-wide after ${FABRIC_WIDE_MAX_RESYNCS} re-syncs — ` +
                `accepting the pings and marking nodes offline`);
        }

        // Name the nodes here rather than logging one line per failed ping: the
        // cids are scrubbed to device names on the way out, so this single line
        // says more than the per-node warnings it replaces.
        log(this.App, 'WARN', 'SyncService.verifyOnlineNodes',
            `${failed.length} node(s) did not respond — will retry up to ${VERIFY_MAX_ATTEMPTS - 1} more time(s) ` +
            `every ${VERIFY_INTERVAL_MS / 1000}s: ${SyncService._withReasons(Adapter, failed)}`);

        // attempts: 1 — the ping above was this node's first attempt.
        for (const row of failed) {
            this._enqueueVerification(row.node_cid, row.node_id, Adapter, 1);
        }

        // Per-node failures are owned by the retry queue above, not by the
        // caller — the sync itself succeeded.
        return true;
    }

    /** The rows' node_cids for a log line, each with why its ping failed where
     *  the protocol says. */
    static _withReasons(Adapter, rows) {
        return rows.map(({ node_cid, node_id }) => {
            const reason = Adapter.pingFailure(node_id);
            return reason ? `${node_cid} (${reason})` : node_cid;
        }).join(', ');
    }

    /**
     * Put a node on the verification queue: probe it up to VERIFY_MAX_ATTEMPTS
     * times, VERIFY_INTERVAL_MS apart, and only mark it offline if every probe
     * fails. THE single way a node is given the benefit of the doubt, used by
     * both callers that can suspect a node is gone:
     *
     *   verifyOnlineNodes()  — a post-sync ping came back silent
     *   _syncNode()          — the adapter's node list said "not available"
     *
     * The second used to skip the queue and mark the node offline immediately,
     * which is why a device that was merely not-yet-interviewed at boot got a
     * "Critical Device Offline" alert instead of a second look.
     *
     * A node already queued keeps its existing attempt count — re-queuing it
     * would restart the count and it could never reach the limit.
     *
     * @param {string}          node_cid
     * @param {number}          node_id
     * @param {ProtocolAdapter} Adapter
     * @param {number}          attempts  - probes already spent on this node
     */
    _enqueueVerification(node_cid, node_id, Adapter, attempts = 0) {
        if (this._pendingVerification.has(node_cid)) return;

        this._pendingVerification.set(node_cid, { node_id, Adapter, attempts });

        // Idempotent — a second call while armed is a no-op.
        this._Verify.start();
    }

    /** One retry pass over the pending verification queue. */
    async _runVerificationPass() {
        if (this._pendingVerification.size === 0) {
            this.stopVerification();
            return;
        }

        log(this.App, 'DEBUG', 'SyncService._runVerificationPass',
            `Retrying ${this._pendingVerification.size} unreachable node(s)...`);

        const Refusing = new Set();   // adapters that could not ask this pass
        for (const [node_cid, entry] of this._pendingVerification) {
            if (Refusing.has(entry.Adapter)) continue;

            // Same repair as recheckOfflineNodes, and here it is the LAST
            // chance: spend the attempts, and this node is declared offline and
            // NOTIFIES on its importance. A stale neighbour entry on this host
            // would otherwise wake somebody for a device that never left — the
            // kernel table survives a server restart, so a bad entry outlives
            // the process that first tripped over it. hardware_id is read here
            // rather than carried on the queue entry because both enqueue
            // callers would have to fetch and pass it, and the queue is a few
            // nodes for a couple of minutes.
            const Row = await this.App.Database.get(
                `SELECT hardware_id FROM node WHERE node_cid = ?`, [node_cid]);
            await refreshNeighbor(this.App, Row?.hardware_id);

            const reachable = await entry.Adapter.pingNode(entry.node_id);

            // Never asked, so no attempt was spent: it stays queued, and stays
            // whatever it was, until the adapter can put the question.
            if (reachable === null) {
                Refusing.add(entry.Adapter);
                log(this.App, 'DEBUG', 'SyncService._runVerificationPass',
                    `Could not ask ${SyncService._withReasons(entry.Adapter, [{ node_cid, node_id: entry.node_id }])}`);
                continue;
            }
            entry.attempts++;

            if (reachable) {
                log(this.App, 'DEBUG', 'SyncService._runVerificationPass',
                    `Node responded on attempt ${entry.attempts}: ${node_cid}`);
                this._pendingVerification.delete(node_cid);

                // The node answered, so whatever the adapter told us when it was
                // queued is now known to be wrong — re-read it. A node queued
                // straight off the node list was indexed from the adapter's
                // CACHED topology, and its live values were never read. Matter
                // usually pushes node_updated and beats us to this; YoLink has
                // no equivalent, and relying on an event only some protocols
                // send is what made offline permanent once before.
                try {
                    await this.syncNodeById(entry.Adapter, entry.node_id);
                } catch (error) {
                    log(this.App, 'ERROR', 'SyncService._runVerificationPass',
                        `Re-sync failed for recovered node ${node_cid}`, error);
                }
                continue;
            }

            if (entry.attempts >= VERIFY_MAX_ATTEMPTS) {
                log(this.App, 'WARN', 'SyncService._runVerificationPass',
                    `Node unreachable after ${entry.attempts} attempts — marking offline: ` +
                    SyncService._withReasons(entry.Adapter, [{ node_cid, node_id: entry.node_id }]));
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
        this._Verify.stop();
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
        const cfg = this.App.config?.offline_recheck ?? {};
        if (cfg.enabled === false) {
            log(this.App, 'INFO', 'SyncService.startOfflineRecheck',
                'Offline re-check disabled via config — offline nodes recover only on sync');
            return;
        }

        this._Recheck.setSeconds(cfg.interval_seconds);
        this._Recheck.start();
        log(this.App, 'INFO', 'SyncService.startOfflineRecheck',
            `Started — re-pinging offline nodes every ${this._Recheck.seconds}s`);
    }

    stopOfflineRecheck() {
        this._Recheck.stop();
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
     * the library's node events; YoLink has no equivalent, so a device that
     * failed its startup ping stayed offline until the next server restart.
     *
     * Adapters are resolved per row through App.adapterFor(protocol) — the same convention
     * Event.onNodeChange() uses — so a protocol added later is covered here
     * with no change.
     */
    async recheckOfflineNodes() {
        const rows = await this.App.Database.all(
            `SELECT node_cid, node_id, protocol, hardware_id FROM node WHERE status = 2`
        );
        if (rows.length === 0) return;

        let restored = 0;

        for (const row of rows) {
            // Startup verification already owns this node — it has its own
            // retry schedule and hasn't given up on it yet.
            if (this._pendingVerification.has(row.node_cid)) continue;

            // No adapter mounted at all — the protocol is disabled.
            const Adapter = this.App.adapterFor(row.protocol);
            if (!Adapter) continue;

            let reachable = false;
            try {
                // A ping while the adapter's own transport is down would
                // fail for a reason that has nothing to do with the node —
                // and on a cloud protocol it would spend an API call to
                // learn that.
                if (!Adapter.isConnected()) continue;

                // ★★ REPAIR THE PATH BEFORE ASKING DOWN IT. pingNode()
                // rides the protocol transport, so when the reason a node
                // is unreachable is a FAILED neighbour entry on THIS host,
                // every probe is dropped by our own kernel and this loop
                // can never recover it — measured at 4h45m and ~57 futile
                // re-checks on a plug that was answering ICMP the whole
                // time. One packet at the IP layer drives the entry back
                // through resolution first. See Network.js.
                //
                // ⚠ ITS ANSWER IS DELIBERATELY DISCARDED. An IP stack
                // replying is a weaker claim than the protocol one, and
                // treating it as liveness would mark a node online that
                // cannot hold a session. pingNode() stays the only verdict,
                // so this can heal a node and never falsely restore one.
                await refreshNeighbor(this.App, row.hardware_id);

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
     * @returns {Promise<Set<string>|null>} the node_cids whose device answered
     *   while the list was read (Node_Info.answered); null if the adapter could
     *   not be read at all, in which case no node was touched and the caller must
     *   not draw any conclusion about node availability from the failure.
     */
    async _syncNodes(Adapter) {
        let node_list;
        let fetched_at;
        try {
            node_list = await Adapter.getNodeList();
            // One timestamp for the whole list, taken when the read resolved.
            // Applying it takes far longer than reading it, so every entry below
            // is data "as of" this instant and ages the whole time the loop runs.
            fetched_at = Date.now();
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService', 'Failed to retrieve nodes from adapter', error);
            return null;
        }

        // Query DB for nodes currently ONLINE or OFFLINE for this fabric.
        // We track which ones appear in the adapter list to detect transitions.
        const db_rows = await this.App.Database.all(`
            SELECT node_cid, status FROM node
            WHERE node_cid LIKE ? AND status IN (1, 2)
        `, [`${Adapter.Fabric.fabric_cid}.%`]);
        const tracked_nodes = new Map(db_rows.map(r => [r.node_cid, r.status]));

        this.App.DeviceService.clearUnlisted(Adapter.Fabric.fabric_cid, new Set(node_list.map(
            Node_Info => buildId(Adapter.protocol, Adapter.Fabric.fabric_id, Node_Info.node_id))));

        const Answered = new Set();
        for (const Node_Info of node_list) {
            const node_cid = buildId(Adapter.protocol, Adapter.Fabric.fabric_id, Node_Info.node_id);
            if (Node_Info.answered) Answered.add(node_cid);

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
                // call getEndpointList/getClusterList directly.
                //
                // Through the SAME per-node lock syncNodeById() uses. This loop
                // used to call _syncNode() directly, which meant a node_updated
                // event arriving mid-loop ran a second, concurrent sync on the
                // same node and the two interleaved their index writes.
                await this._withNodeLock(Node_Info.node_id,
                    () => this._syncNode(Adapter, Node_Info, fetched_at));
            } catch (error) {
                log(this.App, 'ERROR', 'SyncService', `Failed to sync node ${Node_Info.node_id}`, error);
            }
        }

        // What this fabric's list left out is exactly what remains in
        // tracked_nodes. Replaced, never added to: a node the next list
        // includes again is listed again. A device already offline changes no
        // status when it drops out, so nothing else would tell the clients.
        const was_unlisted = [...this._unlisted]
            .filter(node_cid => node_cid.startsWith(`${Adapter.Fabric.fabric_cid}.`));
        for (const node_cid of was_unlisted) this._unlisted.delete(node_cid);
        for (const node_cid of tracked_nodes.keys()) this._unlisted.add(node_cid);
        const unlisted_changed = was_unlisted.length !== tracked_nodes.size
            || was_unlisted.some(node_cid => !tracked_nodes.has(node_cid));

        // Any nodes remaining in tracked_nodes were not found this sync pass.
        for (const [node_cid, status] of tracked_nodes) {
            if (Adapter.lists_every_node) {
                await this.removeNodeByCid(node_cid, REMOVED_HOW.DELETED);
                this.App.broadcastEvent(EVENTS.DEVICE_REMOVED, { node_cid });
            } else if (status === 1) {
                log(this.App, 'INFO', 'SyncService._syncNodes', `Node not found in sync — marking offline: ${node_cid}`);
                await this._handleNodeOffline(node_cid);
            } else {
                log(this.App, 'DEBUG', 'SyncService._syncNodes', `Node still offline: ${node_cid}`);
            }
        }

        await this._reconcileIndexStatus(Adapter);
        if (unlisted_changed) this.App.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});

        log(this.App, 'INFO', 'SyncService',
            `Sync complete — ${node_list.length} node(s) synced from fabric ${Adapter.Fabric.fabric_cid}`
        );
        return Answered;
    }

    /**
     * Make the in-memory index agree with the database about who is online.
     *
     * The device list answers `status` from the INDEX
     * (Device.buildDeviceList → DeviceService.getNode), while the offline ack,
     * the offline re-check and the Monitor inventory all read the node TABLE.
     * When those two disagree the product contradicts itself in a way no user
     * can act on and no repair path can see: the card reads Offline, Ack reads
     * the row, finds it online, and returns ok:false without a word.
     *
     * The write ordering that caused it is fixed above (one lock, newest data
     * wins). This is the assertion that it stayed fixed — it repairs rather
     * than throws, because a wrong card is worse than a stale one, but it logs
     * WARN so the next divergence is found by reading the log instead of by
     * noticing a thermostat that has been dark for a week.
     *
     * @param {ProtocolAdapter} Adapter
     */
    async _reconcileIndexStatus(Adapter) {
        const rows = await this.App.Database.all(
            `SELECT node_cid, status FROM node WHERE node_cid LIKE ? AND status IN (1, 2)`,
            [`${Adapter.Fabric.fabric_cid}.%`]
        );

        const repaired = [];
        for (const row of rows) {
            const Node = this.App.DeviceService.getNode(row.node_cid);
            // Absent from the index reads as offline downstream (`node?.status ?? 2`),
            // so it is a disagreement too whenever the row says online.
            if (!Node) {
                if (row.status === 1) repaired.push(`${row.node_cid} (missing from index)`);
                continue;
            }
            if (Node.status !== row.status) {
                repaired.push(`${row.node_cid} (index ${Node.status} → db ${row.status})`);
                Node.status = row.status;
            }
        }

        if (repaired.length > 0) {
            log(this.App, 'WARN', 'SyncService._reconcileIndexStatus',
                `Index disagreed with the database about ${repaired.length} node(s) — repaired: ${repaired.join(', ')}`);
            this.App.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
        }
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
        return this._withNodeLock(node_id, async () => {
            const node_info = await Adapter.getNodeInfo(node_id);
            // Stamp AFTER the read resolves: this is when the data is true as-of.
            const fetched_at = Date.now();

            if (!node_info) {
                log(this.App, 'WARN', 'SyncService.syncNodeById', `Node ${node_id} not found on adapter`);
                return;
            }

            try {
                await this._syncNode(Adapter, node_info, fetched_at);
            } catch (error) {
                log(this.App, 'ERROR', 'SyncService.syncNodeById', `Failed to sync node ${node_id}`, error);
            }
        });
    }

    /**
     * Run `work` with exclusive access to one node's sync, chaining onto any
     * sync already running for it. THE one place that serialization is
     * expressed — both the full sync and the event-driven single-node sync go
     * through here, because a lock only one of two callers takes is not a lock.
     *
     * @param {number}   node_id
     * @param {Function} work     - async thunk; its rejection is the caller's
     * @returns {Promise} settles when this node's turn has run
     */
    _withNodeLock(node_id, work) {
        // Swallow the PREVIOUS run's failure before chaining: a rejected tail
        // would otherwise skip every sync queued behind it. Each run reports its
        // own errors; none of them are this run's problem.
        const previous = this._syncLocks.get(node_id) ?? Promise.resolve();
        const next     = previous.catch(() => {}).then(work);

        // Store the new tail of the chain. Clean up when it settles so the Map
        // doesn't grow unbounded — only the currently-pending sync (if any)
        // stays referenced. The identity check keeps a stale entry from being
        // deleted out from under a freshly-queued follow-up.
        this._syncLocks.set(node_id, next);
        // Use then(cleanup, cleanup) rather than finally() so a rejection on
        // `next` is consumed on this branch — finally() re-throws, which would
        // surface as an unhandled rejection on this orphaned branch (the
        // returned `next` is awaited/caught separately).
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
     * The node's endpoints and clusters replace the ones it had in one step
     * (DeviceService.replaceStructure), so none lingers and none goes missing.
     *
     * If the adapter reports the node as not available, the node is handed to
     * the verification queue rather than declared offline on the spot, and the
     * method returns early. If the node was OFFLINE and is now available,
     * _handleNodeRestored() clears broken flags before the sync proceeds.
     *
     * @param {ProtocolAdapter} Adapter
     * @param {object}          Node_Info   - Clean node info from ProtocolAdapter
     * @param {number}          fetched_at  - When Node_Info was read from the
     *   adapter. Data older than what has already been applied is discarded.
     */
    async _syncNode(Adapter, Node_Info, fetched_at = Date.now()) {
        const Node = NodeDef.fromProtocolData(Node_Info);

        // The protocol just reported it, so it is listed — however it arrived.
        this._unlisted.delete(Node.node_cid);

        // Never let older data overwrite newer. The full sync applies a list it
        // read up to ~20s ago, one node at a time; anything that arrived in the
        // meantime — a node_updated event, a re-check restore — is fresher by
        // definition and must stand. See _lastApplied in the constructor.
        const applied_at = this._lastApplied.get(Node.node_cid) ?? 0;
        if (fetched_at < applied_at) {
            log(this.App, 'DEBUG', 'SyncService._syncNode',
                `Discarding stale read for ${Node.node_cid} (${applied_at - fetched_at}ms older than what is applied)`);
            return;
        }
        this._lastApplied.set(Node.node_cid, fetched_at);

        // null/undefined means the adapter didn't report availability — assume online.
        const node_available = Node_Info.available == null ? true : !!Node_Info.available;

        // Check current DB status before syncing.
        const existing_row = await this.App.Database.get(
            'SELECT status, enabled FROM node WHERE node_cid = ?', [Node.node_cid]
        );
        const current_status = existing_row?.status;

        // Carry the user's in-service decision back onto the freshly built Node.
        // fromProtocolData() cannot know it — `enabled` is intent, and no protocol
        // reports it — so every sync mints a Node that defaults to in-service. It
        // is the INDEX that every reader consults (both device projections, Event's
        // inbound gate, DeviceService's outbound one), so without this line the
        // database quietly keeps the 0 while the running system puts the device
        // straight back into service at the next sync. Same shape as the status
        // restore below: protocol data supplies what the device says, the row
        // supplies what the user said.
        Node.enabled = enabledFlag(existing_row?.enabled);

        // If the adapter says the node is not reachable, hand it to the
        // verification queue — do NOT conclude offline here.
        // Still index its full structure: adapters serve a node's last-known
        // topology and attribute values from their sync cache even when the
        // node is unreachable (@matter/main persists the attribute cache; YoLink
        // declares topology from its device map). Indexing endpoints AND
        // clusters keeps an offline node fully visible to pickers, groups and
        // watches — its values are just stale/absent until it returns. Fall
        // back to the DB endpoint rows when the adapter has nothing cached.
        if (!node_available) {
            // "The adapter has not reached this node" is not "the device is
            // down" — the same distinction pingNode() cannot make, one level up.
            // At boot it is usually the former: devices are still being reached, so
            // the node list reports available:false for devices that answer seconds later. Ask
            // the device itself, a few times, before saying anything: that is
            // exactly what the startup verification queue already exists to do,
            // and its 3 × 30s covers the settle window with room to spare.
            //
            // The status is left ALONE meanwhile. A node that really is gone
            // gets marked offline by _runVerificationPass() once the probes have
            // actually failed, which is also where the offline alert belongs —
            // firing it from here emailed "Critical Device Offline" on every
            // boot, followed 2s later by "Device Online".
            if (current_status === 1) {
                log(this.App, 'DEBUG', 'SyncService._syncNode',
                    `Node not reachable in adapter list — verifying before concluding: ${Node.node_cid}`);
                this._enqueueVerification(Node.node_cid, Node.node_id, Adapter);
            }

            // The index must carry whatever the DATABASE says, never a status
            // inferred from this snapshot. Writing 2 here while the row said 1
            // is what left the thermostat online in the DB and offline on the
            // card, unreachable by every repair path. Default only when there is
            // no row at all (a node seen for the first time, unreachable).
            Node.status = current_status ?? 2;

            let endpoint_list = [];
            try {
                endpoint_list = await Adapter.getEndpointList(Node.node_id);
            } catch (error) {
                log(this.App, 'WARN', 'SyncService._syncNode',
                    `Offline-node structure read failed for ${Node.node_cid} — using DB endpoints`, error);
            }

            if (endpoint_list.length > 0) {
                this.App.DeviceService.indexNode(Node);
                await this._syncEndpoints(Adapter, Node, endpoint_list);
            } else {
                this.App.DeviceService.indexNode(Node);
                await this._indexEndpointsFromDatabase(Node);
            }
            await this._nodeSynced(Node);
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

        // Mark restoring for the whole index-rebuild window. @matter/main can push
        // attribute_updated events the moment start_listening completes — if one
        // lands before a new node is indexed, DeviceService.processAttributeChange
        // uses this flag to log DEBUG instead of ERROR (which would fire the
        // system error alert on every boot).
        this._restoringNodes.add(Node.node_cid);

        try {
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

            // A pairing here is written down by App.Pairing, with who did it.
            if (result === 'inserted' && !Adapter.can_pair_with_code) {
                this.App.ServerEvents?.presence('appeared', Node.node_cid, await cidName(this.App, Node.node_cid));
            }

            // The calculated readings its services are capable of — after the
            // index (what it measures) and the service rows (what hosts them).
            try {
                await this.App.Calc?.syncNode(Node.node_cid);
            } catch (error) {
                log(this.App, 'ERROR', 'SyncService._syncNode', `Calculated readings failed for ${Node.node_cid}`, error);
            }

            // A restored node's clusters/attributes are only in the index as of
            // now. The earlier node.online broadcast made clients refetch the
            // device list BEFORE this re-index, so their summary cards cached
            // blank attribute values. Tell them to refetch now that the data is
            // complete.
            if (wasOffline) {
                // Its readings back in their bands, and its states timed again
                // — a door that stayed open sends no value to say so — BEFORE
                // the refetch, so its bands come back with them.
                await this._refreshTimedNode(Node.node_cid);
                this.App.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            } else {
                await this._nodeSynced(Node);
            }

            // A node that has just appeared for the first time may be a device
            // the server already knows, factory-reset and back under a new id.
            // Asked HERE rather than where commissioning returns, because that
            // returns before this sync has written the row the question is about.
            //
            // Only on 'inserted'. An existing node being re-synced cannot have
            // become a different unit, and asking on every sync would re-offer
            // at every boot.
            if (result === 'inserted') {
                try {
                    const Offer = await this.App.Remap?.offerFor(Node.node_cid);
                    if (Offer?.direction === 'adopt' && Offer.can_remap) {
                        log(this.App, 'INFO', 'SyncService._syncNode',
                            `${Node.node_cid} carries the identity of ${Offer.node_cid} — offering re-pair`);
                        this.App.broadcastEvent(EVENTS.REMAP_OFFERED, {
                            new_node_cid: Node.node_cid,
                            old_node_cid: Offer.node_cid,
                            name:         Offer.name,
                            // What adopting would CLEAR on the newcomer. Nearly
                            // always empty here — the node is seconds old — but
                            // the prompt outlives the commission modal, so it
                            // must be able to say so rather than assume.
                            discards:     Offer.discards,
                        });
                    }
                } catch (error) {
                    // Never let a courtesy break a sync.
                    log(this.App, 'WARN', 'SyncService._syncNode',
                        `Re-pair check failed for ${Node.node_cid}`, error);
                }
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
     * @param {'deleted'|'missing'} [how] - RemovedNames: 'deleted' only when a
     *        person removed it here (NODE_REMOVE); a protocol event is 'missing'
     */
    async removeNode(Adapter, node_id, how = REMOVED_HOW.MISSING) {
        await this.removeNodeByCid(buildId(Adapter.protocol, Adapter.Fabric.fabric_id, node_id), how);
    }

    /**
     * removeNode() for a node whose protocol has no adapter running — a
     * protocol switched off has nothing to build the cid from, and forgetting
     * its devices (managers/ProtocolSwitch.js) is the same removal.
     *
     * @param {string} node_cid
     * @param {'deleted'|'missing'} [how]
     */
    async removeNodeByCid(node_cid, how = REMOVED_HOW.MISSING) {
        log(this.App, 'INFO', 'SyncService.removeNode', `Removing node: ${node_cid}`);

        const db = this.App.Database;

        // A routine step or a watch aimed at this node is flagged by the
        // reference sweep at the end of this function (CidReferences, and
        // deriveWatchDangling for watches) — the one rule for what a removal
        // leaves dangling. A group watch is NOT flagged for losing one member:
        // the group is still there, and only the member is gone from it.
        try {
            await this.App.Device.deleteByNode(node_cid, how);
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

        // Drop the freshness stamp with the node. A cid that comes back — the
        // same device re-commissioned — must not be measured against the clock
        // of the node that used to hold it, or its first sync looks stale and
        // is discarded.
        this._lastApplied.delete(node_cid);
        this._pendingVerification.delete(node_cid);
        this._unlisted.delete(node_cid);

        log(this.App, 'INFO', 'SyncService.removeNode', `Node removed from indexes: ${node_cid}`);
    }

    // ========================================================================
    // AVAILABILITY MANAGEMENT
    // ========================================================================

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
     * handlers can fire while the index is empty or partial — while the boot
     * full sync is still filling it — and everything downstream that renders a user-facing name (cidName, scrubCids)
     * resolves through the index. Without this, those alerts show the raw cid.
     *
     * ★ PUBLIC because the index is a cache of what the adapter currently
     * reports, while the node TABLE is the durable record — so any caller
     * asking "which node is this?" has to be able to fall back to the table.
     * NODE_REMOVE is the second such caller, and its case is not a transient
     * window but a permanent one: a node the adapter has stopped listing is
     * dropped by clearUnlisted on every later sync and never re-indexed,
     * because _syncNodes only hydrates leftovers whose row still reads ONLINE.
     * Without this the one device that most needs removing is the one the
     * remove command cannot name.
     *
     * @param {string} node_cid
     */
    async ensureNodeIndexed(node_cid) {
        if (this.App.DeviceService.getNode(node_cid)) return;

        const row = await this.App.Database.get(
            'SELECT * FROM node WHERE node_cid = ?', [node_cid]);
        if (!row) return;   // unknown node — nothing to hydrate

        const Node = new NodeDef(row);
        this.App.DeviceService.indexNode(Node);
        await this._indexEndpointsFromDatabase(Node);
    }

    /**
     * The RESPONSE the user chose for this device ("if this goes offline:
     * Ignore / Just show it / Notify me / Wake me"), defaulting to notify.
     *
     * Both status handlers read it and both had this query written out — one
     * early, because the log LEVEL is derived from it, and one late. Reading it
     * in one place is what stops the two answering differently about the same
     * device on the way down and on the way back.
     */
    async _nodeImportance(node_cid) {
        const row = await this.App.Database.get(
            `SELECT importance FROM node WHERE node_cid = ?`, [node_cid]);
        return row?.importance ?? 'notify';
    }

    /**
     * Persist a node's reachability, tolerating a write that fails.
     *
     * A failed status write is logged and swallowed on purpose: the in-memory
     * index is what every gate reads, and refusing to carry on would leave the
     * node marked one way in memory and the other in the table.
     */
    async _writeNodeStatus(node_cid, status, where) {
        try {
            await NodeDef.setStatus(this.App.Database, node_cid, status);
        } catch (error) {
            log(this.App, 'ERROR', where,
                `Failed to set node ${status === 1 ? 'ONLINE' : 'OFFLINE'}: ${node_cid}`, error);
        }
    }

    /**
     * Everything that happens once a node's reachability has actually changed:
     * the in-memory status, the audit row, the client broadcast, and the
     * decision to tell a person.
     *
     * ★ THE TWO PHASES ARE ONE SEQUENCE, and that is why this is one function.
     * Going dark and coming back were written out separately and had already
     * started to drift — the offline path read `Node?.enabled` from a local it
     * already held, the restore path re-fetched the node to ask the same
     * question. Same rule, two spellings, and nothing to stop a third.
     *
     * ⚠ THE BROADCAST IS NOT GATED, ONLY THE ALERT IS. A device the user has
     * taken OUT OF SERVICE says nothing when it stops answering — it stopping is
     * the expected consequence of the switch, not news; without this, disabling
     * a faulty sensor to stop it alarming would fire the very alert it was
     * disabled to silence. But the status write, the log row and the broadcast
     * all still happen, so the UI stays honest about the device being dark and
     * only the decision to WAKE somebody is suppressed. This is the alerting
     * twin of the situation gate in shared/Severity.js — the same rule, stated
     * at both places that can act on it, because neither routes through the
     * other.
     *
     * @param {string} node_cid
     * @param {number} status      1 = online, 2 = offline
     * @param {string} phase       'offline' | 'recovered' — which alert to fire
     * @param {string} importance  the device's response, already read
     */
    async _announceNodeStatus(node_cid, status, phase, importance) {
        const online = status === 1;

        const Node = this.App.DeviceService.getNode(node_cid);
        if (Node) Node.status = status;

        this.App.EventLog.record({
            event_type:   LOG_EVENT.NODE_STATUS,
            source:       'device',
            initiated_by: ORIGIN.DEVICE,
            target_cid:   node_cid,
            old_value:    online ? 'offline' : 'online',
            new_value:    online ? 'online'  : 'offline',
        });

        this.App.broadcastEvent(EVENTS.DEVICE_UPDATED, { node_cid, status, importance });

        // Derive the node's display label (service type + location) the same way
        // the UI and log scrubber do. device_service.name is NULL by design until
        // a user renames, so getName() would yield nothing here and the alert
        // would print the raw cid — cidName resolves to a real name instead.
        const node_name = await cidName(this.App, node_cid);

        if (!isEnabled(Node?.enabled)) return;

        // The RESPONSE decides WHETHER to speak ("Ignore" and "Just show it"
        // stay silent) and which alert to fire. What that alert then does is the
        // alert's own business. Recovery is gated by the SAME response as the
        // outage and announced by that response's OWN recovery routine — Notify
        // me and Wake me each have one (migration 2057).
        await this.App.Notification?.fireOffline(importance, phase, { node_name, node_cid });
    }

    /**
     * A device went offline or came back: how long each of its states has
     * lasted is not known any more (it may have changed while nobody could
     * see), so the clock times them again — from the log, back online; as
     * nothing, offline — and the Ranges and timed Whens are worked out again.
     */
    async _refreshTimedNode(node_cid) {
        if (!this._timed_started) return;
        await this.App.StateClock?.refreshNode(node_cid);
        await this.App.Range?.refreshNode(node_cid);
        await this.App.Watch?.refreshHeld(node_cid);
    }

    /**
     * A node was read again without having been offline. Whatever has no band
     * or no start time — its device came after boot, or the reading was missed
     * — gets one now; what is already running is left running.
     */
    async _nodeSynced(Node) {
        if (!this._timed_started || Node.status !== 1) return;
        try {
            await this.App.StateClock?.nodeSynced(Node.node_cid);
            await this.App.Range?.nodeSynced(Node.node_cid);
            await this.App.Watch?.refreshHeld(Node.node_cid, { keep: true });
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService._nodeSynced',
                `Ranges and timed states could not be refreshed for ${Node.node_cid}`, error);
        }
    }

    /**
     * Boot, once the index holds current values: since when each service has
     * been in its state, every reading wearing a Range put in its band
     * (silently — the server started, nothing changed), and every When that
     * waits on how long a state lasts timed from the log — one whose time
     * passed while the server was down fires once.
     */
    async startTimed() {
        // First, so a node synced from here on is not missed by both.
        this._timed_started = true;
        await this.App.StateClock.start();
        await this.App.Range.start();
        await this.App.Watch.refreshHeld();
    }

    async _handleNodeOffline(node_cid) {
        // The handler mutates the indexed Node and renders a user-facing name —
        // make sure the node is resolvable even mid-boot-sync.
        await this.ensureNodeIndexed(node_cid);

        // The device's importance sets how loudly we LOG: benign = INFO (offline
        // is normal), non_critical = WARN, critical = ERROR. Telling the USER is
        // a separate decision, made by the response-driven alert
        // _announceNodeStatus fires — these two axes are deliberately not wired
        // together (see the note in shared/Utils.js _emitLog). It is read here
        // rather than inside the announce because the log line needs it first.
        const importance = await this._nodeImportance(node_cid);
        const _lvl       = levelOfResponse(importance);
        const log_level  = _lvl >= LEVEL.EMERGENCY ? 'ERROR' : _lvl <= LEVEL.NOTICE ? 'INFO' : 'WARN';
        log(this.App, log_level, 'SyncService._handleNodeOffline', `Node went offline: ${node_cid}`);

        await this._writeNodeStatus(node_cid, 2, 'SyncService._handleNodeOffline');

        // A dark node's clusters are dropped from the index: their values are
        // last-known, not current, and a gate reading them would act on a state
        // nobody can confirm. The restore path re-indexes them.
        this.App.DeviceService.removeClustersByNode(node_cid);
        // …so its readings are in no band, and nothing on it is counting.
        await this._refreshTimedNode(node_cid);

        await this._announceNodeStatus(node_cid, 2, 'offline', importance);
    }

    /**
     * Restore a node that has come back ONLINE after being OFFLINE.
     *
     * Nothing here has to un-flag dependent routines and watches any more:
     * "target unavailable" is derived from live node status at read time rather
     * than written to a column, so setting the status below IS the restore (see
     * migration 0015). What used to live here was a pair of UPDATEs that matched
     * on broken_cid alone and could wipe a genuine dangling flag set by an
     * unrelated deletion.
     *
     * @param {string} node_cid
     */
    async _handleNodeRestored(node_cid) {
        // Same mid-boot-sync guard as _handleNodeOffline.
        await this.ensureNodeIndexed(node_cid);

        log(this.App, 'INFO', 'SyncService._handleNodeRestored', `Restoring node: ${node_cid}`);

        this._restoringNodes.add(node_cid);

        await this._writeNodeStatus(node_cid, 1, 'SyncService._handleNodeRestored');

        // Clear any offline acknowledgement — this outage is over. Not needed for
        // correctness (a future outage stamps a new offline_since the old ack
        // cannot match), but it keeps the row clean.
        try {
            await this.App.Database.run(
                `UPDATE node SET offline_acked_since = NULL WHERE node_cid = ?`, [node_cid]);
        } catch (error) {
            log(this.App, 'ERROR', 'SyncService._handleNodeRestored',
                `Failed to clear offline acknowledgement: ${node_cid}`, error);
        }

        await this._announceNodeStatus(node_cid, 1, 'recovered', await this._nodeImportance(node_cid));
    }

    // ========================================================================
    // ENDPOINT / CLUSTER SYNC
    // ========================================================================

    // Endpoint_List is accepted rather than always fetched because the offline
    // branch of _syncNode() has already read it — it has to, to decide between
    // the adapter's cached topology and the DB fallback. Fetching again here
    // walked the sync cache twice and logged every endpoint's type resolution
    // twice for one sync.
    async _syncEndpoints(Adapter, Node, Endpoint_List = null) {
        const Before    = this.App.DeviceService.attributeValues(Node.node_cid);
        const Endpoints = [];
        const Clusters  = [];

        Endpoint_List ??= await Adapter.getEndpointList(Node.node_id);

        // Detect whether this node is a bridge — an Aggregator endpoint says so.
        // Update DB and in-memory node if so. Resolved with Node.protocol: raw
        // adapter Endpoint_List items carry no protocol field.
        const aggregatorTypeId = this.App.Dictionaries?.endpointTypeId(Node.protocol, CATALOG_NAME.AGGREGATOR) ?? null;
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

            const endpoint_type_id = Ep_Info.endpoint_type_id;

            // Build clusters for every endpoint — including root endpoint 0
            // which holds node-level attributes (WiFi RSSI etc.)
            // Pass endpoint_type_id so ValueResolver can select the correct
            // adapter row even before the endpoint is indexed into DeviceService.
            Clusters.push(...await this._buildClusters(Adapter, Node, Ep_Info.endpoint_id, endpoint_type_id ?? 0));

            if (endpoint_type_id == null) {
                log(this.App, 'WARN', 'SyncService', `Endpoint type missing for ${endpoint_cid} — skipped`);
                continue;
            }

            const Ep = EndpointDef.fromProtocolData(
                endpoint_cid,
                endpoint_type_id,
                Ep_Info.endpoint_type_revision,
            );

            // Resolve human-readable type name and category from the dictionary.
            const Dict_Entry = this.App.Dictionaries
                ?.ENDPOINT_TYPE_DICT?.[Node.protocol]
                ?.[endpoint_type_id];
            if (!Dict_Entry?.name) {
                log(this.App, 'MISSING_DATA', 'SyncService._syncEndpoints', `Dictionary endpoint_type_dict missing for protocol=${Node.protocol}, endpoint_type_id=${endpoint_type_id} — skipped`);
            }
            Ep.endpoint_type_name     = Dict_Entry?.name     || Ep.endpoint_type_name;
            Ep.endpoint_type_category = Dict_Entry?.category || Ep.endpoint_type_category;

            // The endpoint's type is persisted by Device.syncNode() into
            // device_service (runs right after this walk); the endpoint domain
            // object itself is memory-only, like clusters and attributes.
            Endpoints.push(Ep);
        }

        this.App.DeviceService.replaceStructure(Node.node_cid, Endpoints, Clusters, Before);
    }

    /** One endpoint's clusters, resolved but not indexed (_syncEndpoints indexes a whole node). */
    async _buildClusters(Adapter, Node, endpoint_id, endpoint_type_id = 0) {
        const Clusters     = [];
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

            // Derive active feature codes from the FeatureMap.
            // Stored on the cluster record so command handlers can filter
            // feature-gated commands without any live DB queries.
            const feature_map_value = Number(Cluster.getFeatureMap() ?? 0);
            const bit_dict_key      = `${Node.protocol}_${Cluster_Info.cluster_id}`;
            const bit_dict_rows     = this.App.Dictionaries?.CLUSTER_BIT_DICT?.[bit_dict_key] ?? [];
            Cluster.active_features = bit_dict_rows
                .filter(row => (feature_map_value & (1 << row.bit_position)) !== 0)
                .map(row => row.code);

            Clusters.push(Cluster);
        }
        return Clusters;
    }
}
