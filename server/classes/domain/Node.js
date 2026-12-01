// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// NODE - Domain Object
// ============================================================================
// Represents a physical device node within a fabric.
//
// Responsibilities:
//   - Knows its identity (vendor, product, serial number)
//   - Tracks status and last seen time
//   - Handles its own database persistence (syncToDatabase)
//
// Endpoints are NOT stored here. DeviceService owns the flat endpoint index.
// Use DeviceService.getEndpoint() / getAllEndpoints() for endpoint lookups.
//
// IMPORTANT NOTE: User-facing display term for a node is "device" (mobile app / end-user UI).
// "node" is the developer/protocol term used everywhere in code, database, and console.
//
// Does NOT know about:
//   - Protocol-specific wire formats (that's the adapter)
//   - WebSocket clients or commands
//   - Routine watches or events
//   - Sync traversal (that's SyncService)
// ============================================================================

import { buildId } from '../../../shared/cid.js';
import { enabledFlag } from '../../../shared/Utils.js';

export class Node {
    constructor(Data = {}) {
        // Identity (composite ID: "matter.12345678901234567890.1")
        this.node_cid   = Data.node_cid;
        this.protocol   = Data.protocol;
        this.fabric_id  = Data.fabric_id;  // "12345678901234567890"
        this.node_id    = Data.node_id;    // raw protocol node ID (integer)

        // Device info (from protocol discovery)
        this.vendor_name   = Data.vendor_name   || null;
        this.vendor_id     = Data.vendor_id     || null;
        this.product_name  = Data.product_name  || null;
        this.product_id    = Data.product_id    || null;
        this.part_number   = Data.part_number   || null;
        this.is_bridge     = Data.is_bridge     || 0;

        // WHICH UNIT this is, as opposed to which model. Three questions, three
        // fields — see the adapter contract and migration 2074 for why they are
        // never folded into one key. No protocol fills all three.
        this.serial_number = Data.serial_number || null;   // what the label says
        this.unique_id     = Data.unique_id     || null;   // what the vendor calls it
        this.hardware_id   = Data.hardware_id   || null;   // which radio it is

        // Timestamps
        this.date_commissioned = Data.date_commissioned || null;

        // Status: 1=ONLINE, 2=OFFLINE, 3=REMOVED, 4=PENDING
        // What the DEVICE says. Written by the adapters, overwritten on every
        // reconnect — see `enabled` below for why it is not also the user's say.
        this.status = Data.status ?? 4;

        // Whether the user has this device IN SERVICE (0 = taken out of it).
        // Deliberately a separate field from `status`: that one is protocol
        // truth and this one is intent, and folding them together would let the
        // next reconnect erase the user's decision. Migration 0030 has the full
        // argument. Defaults to in-service — every device is, until said
        // otherwise.
        this.enabled = enabledFlag(Data.enabled);

    }

    // ========================================================================
    // IDENTITY
    // ========================================================================

    /**
     * Whether this node is currently online and reachable.
     * @returns {boolean}
     */
    isAvailable() {
        return this.status === 1;
    }

    // ========================================================================
    // DATABASE PERSISTENCE
    // ========================================================================

    /**
     * Sync this node to the database.
     *
     * Cases handled:
     *   New node:    INSERT with status = 1 (ONLINE) — only called for reachable nodes
     *   Active node: UPDATE sets status = 1 (ONLINE)
     *   Unchanged:   no write
     *
     * @param {object} Database - Database instance
     * @returns {Promise<string>} 'inserted', 'updated', or 'unchanged'
     */
    async syncToDatabase(Database) {
        const existing = await Database.get(
            `SELECT status, serial_number, unique_id, hardware_id
               FROM node WHERE node_cid = ?`,
            [this.node_cid]
        );

        if (!existing) {
            // date_commissioned doubles as "first known to the system". Protocols
            // with a commission flow (Matter) supply the precise moment; protocols
            // whose nodes simply appear (YoLink, and future ones) arrive with null,
            // so first-insert time IS the first time we knew of the device. This is
            // the one place every protocol's first persist funnels through, so the
            // fallback lives here — no per-adapter logic.
            this.date_commissioned = this.date_commissioned || new Date().toISOString();
            await Database.run(`
                INSERT INTO node (
                    node_cid, protocol, fabric_id, node_id, vendor_id, product_id,
                    serial_number, unique_id, hardware_id,
                    date_commissioned, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            `, [
                this.node_cid,
                this.protocol,
                this.fabric_id,
                this.node_id,
                this.vendor_id,
                this.product_id,
                this.serial_number,
                this.unique_id,
                this.hardware_id,
                this.date_commissioned
            ]);
            this.status = 1;
            return 'inserted';
        }

        await this._captureIdentity(Database, existing);

        // Drive status to ONLINE — this is a meaningful change worth logging.
        if (existing.status !== 1) {
            await Database.run(
                'UPDATE node SET status = 1 WHERE node_cid = ?',
                [this.node_cid]
            );
            this.status = 1;
            return 'updated';
        }

        this.status = 1;
        return 'unchanged';
    }

    /**
     * Fill in any identity column the stored row is still missing.
     *
     * This is what backfills every node that existed before migration 2074: the
     * values live on the devices, never in this database, so the only way to
     * capture them is to notice they are absent while the device is right there
     * answering. Every sync is an opportunity, and the first one after the
     * migration takes it.
     *
     * ★ FILLS NULLS ONLY — NEVER OVERWRITES, AND NEVER WRITES A NULL.
     * Both halves matter and they fail in opposite directions:
     *
     * - Writing a null erases a good record on a bad read. These attributes are
     *   not reliably present in every response: measured on this server, one
     *   sleepy Thread node served its serial from the subscription cache and
     *   timed out on a live read of the very same attribute minutes later. An
     *   identity that survives only until the device next answers slowly is not
     *   an identity.
     * - Overwriting a stored value would silently discard the one recording that
     *   proves which physical unit this row has been about. If a device starts
     *   reporting a different serial under the same node_cid, that is a fact
     *   worth acting on, not a fact to absorb — so the old value stands and
     *   deciding what a divergence MEANS is left to whoever compares them.
     *
     * @param {object} Database
     * @param {object} existing - the stored row's identity columns
     * @returns {Promise<void>}
     */
    async _captureIdentity(Database, existing) {
        const sets   = [];
        const values = [];

        for (const field of ['serial_number', 'unique_id', 'hardware_id']) {
            if (existing[field]) continue;   // already recorded — leave it alone
            if (!this[field])    continue;   // nothing to record this time round
            sets.push(`${field} = ?`);
            values.push(this[field]);
        }

        if (sets.length === 0) return;

        await Database.run(
            `UPDATE node SET ${sets.join(', ')} WHERE node_cid = ?`,
            [...values, this.node_cid]
        );
    }

    // ========================================================================
    // STATIC DATABASE OPERATIONS
    // ========================================================================

    /**
     * Update the status of a node record in the database.
     *
     * @param {object} db       - Database or transaction object
     * @param {string} node_cid
     * @param {number} status   - 1=ONLINE, 2=OFFLINE, 3=REMOVED
     */
    static async setStatus(db, node_cid, status) {
        await db.run(
            `UPDATE node SET status = ? WHERE node_cid = ?`,
            [status, node_cid]
        );
    }

    /**
     * Persist a node's last-known Wi-Fi/LoRa RSSI. For protocols that only
     * deliver signal on asynchronous reports and can't re-read it on demand
     * (e.g. YoLink's loraInfo), this lets the adapter stash the value so the
     * signal indicator survives a reboot (backfilled at the next sync).
     *
     * @param {object} db       - Database or transaction object
     * @param {string} node_cid
     * @param {number} rssi     - RSSI in dBm (negative)
     */
    static async setWifiRssi(db, node_cid, rssi) {
        await db.run(
            `UPDATE node SET last_wifi_rssi = ? WHERE node_cid = ?`,
            [rssi, node_cid]
        );
    }

    /**
     * Persist the hub that last heard a node (network map placement).
     *
     * @param {object} db
     * @param {string} node_cid
     * @param {string} gateway_id  the hub's node_id
     */
    static async setLastGateway(db, node_cid, gateway_id) {
        await db.run(
            `UPDATE node SET last_gateway_id = ? WHERE node_cid = ?`,
            [gateway_id, node_cid]
        );
    }

    /**
     * Hard-delete a node record from the database.
     *
     * @param {object} db       - Database or transaction object
     * @param {string} node_cid
     */
    static async deleteRecord(db, node_cid) {
        // removed-names: named by Device.recordNodeRemoval, which SyncService
        // .removeNode reaches before this.
        await db.run(
            `DELETE FROM node WHERE node_cid = ?`,
            [node_cid]
        );
    }

    // ========================================================================
    // FACTORIES
    // ========================================================================

    /**
     * Create a Node from a clean node info object returned by adapter.getNodeList()
     * or adapter.getNodeInfo(). This is the only translation boundary between
     * adapter and domain layer.
     *
     * Status is set to 4 (PENDING) — syncToDatabase() will write 1 (ONLINE)
     * on INSERT since this factory is only called for reachable nodes.
     *
     * @param {object} Data - Clean node info from ProtocolAdapter
     * @returns {Node}
     */
    static fromProtocolData(Data) {
        const node_cid = buildId(Data.protocol, Data.fabric_id, Data.node_id);
        return new Node({
            node_cid,
            protocol:          Data.protocol,
            fabric_id:         Data.fabric_id,
            node_id:           Data.node_id,
            vendor_name:       Data.vendor_name       || null,
            vendor_id:         Data.vendor_id         || null,
            product_name:      Data.product_name      || null,
            product_id:        Data.product_id        || null,
            part_number:       Data.part_number       || null,
            serial_number:     Data.serial_number     || null,
            unique_id:         Data.unique_id         || null,
            hardware_id:       Data.hardware_id       || null,
            is_bridge:         Data.is_bridge         || 0,
            date_commissioned: Data.date_commissioned || null,
            status:            4
        });
    }
}
