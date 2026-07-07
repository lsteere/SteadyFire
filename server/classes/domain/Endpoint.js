// ============================================================================
// ENDPOINT - Domain Object
// ============================================================================
// Represents a single functional endpoint within a node — a capability
// like an on/off plug, dimmer, sensor, or lock.
//
// Responsibilities:
//   - Owns identity, type info, and runtime state
//   - Handles its own database persistence (syncToDatabase)
//   - toJSON() for safe serialization at the wire boundary
//
// Clusters are NOT stored here. cluster_ids is a plain int array used
// by DeviceService.getAttributeMappings() during state loading.
// No parent Node reference.
//
// Design notes:
//   - The composite ID is the single source of truth. Components (fabric_cid,
//     node_id, endpoint_id, protocol) are parsed from it at construction and
//     stored directly to avoid repeated parsing on every access.
//   - State is runtime-only (not persisted). Populated by reading from the
//     protocol adapter during DeviceService.loadEndpointState().
//
// IMPORTANT NOTE: User-facing display term for an endpoint is "service" (mobile app / end-user UI).
// "Endpoint" is the developer/protocol term used everywhere in code, database, and console.
//
// Does NOT know about:
//   - Protocol-specific wire formats (that's the adapter)
//   - WebSocket clients or commands
//   - Automation triggers or events
//   - Sync traversal (that's SyncService)
// ============================================================================

import { parseId } from '../../../shared/cid.js';

export class Endpoint {
    constructor(Data = {}) {
        const { protocol, fabric_cid, fabric_id, node_id, endpoint_id } = parseId(Data.endpoint_cid);

        // Identity — composite ID is canonical, components stored at construction
        this.endpoint_cid = Data.endpoint_cid;  // "matter.12870094331232977000.1.1"
        this.fabric_cid   = fabric_cid;
        this.fabric_id    = fabric_id;
        this.node_id      = node_id;
        this.endpoint_id  = endpoint_id;

        // Protocol — used to route to the correct adapter (app[ep.protocol])
        // without hardcoding adapter names anywhere in the system.
        this.protocol = protocol;  // 'matter', 'zigbee', etc.

        // Type info (from endpoint_type_dict)
        this.endpoint_type_id       = Data.endpoint_type_id;
        this.endpoint_type_revision = Data.endpoint_type_revision;
        this.endpoint_type_name     = Data.endpoint_type_name     || null;
        this.endpoint_type_category = Data.endpoint_type_category || null;
    }

    // ========================================================================
    // SERIALIZATION
    // ========================================================================

    /**
     * Safe serialization for JSON.stringify and wire transmission.
     * Called automatically by JSON.stringify.
     * @returns {object}
     */
    toJSON() {
        return {
            endpoint_cid:           this.endpoint_cid,
            fabric_id:              this.fabric_id,
            node_id:                this.node_id,
            endpoint_id:            this.endpoint_id,
            protocol:               this.protocol,
            endpoint_type_id:       this.endpoint_type_id,
            endpoint_type_revision: this.endpoint_type_revision,
            endpoint_type_name:     this.endpoint_type_name,
            endpoint_type_category: this.endpoint_type_category,
        };
    }

    // ========================================================================
    // DATABASE PERSISTENCE
    // ========================================================================

    /**
     * Sync this endpoint to the database.
     * INSERT if new, UPDATE if type/revision changed, skip if unchanged.
     *
     * @param {object} db - Database instance
     * @returns {Promise<string>} 'inserted', 'updated', or 'unchanged'
     */
    async syncToDatabase(db) {
        const existing = await db.get(
            'SELECT endpoint_type_id, endpoint_type_revision FROM endpoint WHERE endpoint_cid = ?',
            [this.endpoint_cid]
        );

        if (!existing) {
            await db.run(`
                INSERT INTO endpoint
                    (endpoint_cid, protocol, fabric_id, node_id, endpoint_id, endpoint_type_id, endpoint_type_revision)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `, [
                this.endpoint_cid,
                this.protocol,
                this.fabric_id,
                this.node_id,
                this.endpoint_id,
                this.endpoint_type_id,
                this.endpoint_type_revision,
            ]);
            return 'inserted';
        }

        if (existing.endpoint_type_id       !== this.endpoint_type_id       ||
            existing.endpoint_type_revision  !== this.endpoint_type_revision)
        {
            await db.run(`
                UPDATE endpoint
                SET endpoint_type_id = ?, endpoint_type_revision = ?
                WHERE endpoint_cid = ?
            `, [this.endpoint_type_id, this.endpoint_type_revision, this.endpoint_cid]);
            return 'updated';
        }

        return 'unchanged';
    }

    // ========================================================================
    // STATIC DATABASE OPERATIONS
    // ========================================================================

    /**
     * Hard-delete all endpoint records belonging to a node.
     *
     * @param {object} db       - Database or transaction object
     * @param {string} node_cid - All endpoints whose cid starts with this prefix are deleted
     */
    static async deleteByNode(db, node_cid) {
        await db.run(
            `DELETE FROM endpoint WHERE endpoint_cid LIKE ?`,
            [`${node_cid}.%`]
        );
    }

    // ========================================================================
    // FACTORIES
    // ========================================================================

    /**
     * Create an Endpoint from protocol sync data.
     * Used by SyncService during sync.
     *
     * @param {string}   endpoint_cid
     * @param {number}   endpoint_type_id
     * @param {number}   endpoint_type_revision
     * @returns {Endpoint}
     */
    static fromProtocolData(endpoint_cid, endpoint_type_id, endpoint_type_revision) {
        return new Endpoint({
            endpoint_cid,
            endpoint_type_id,
            endpoint_type_revision,
        });
    }
}
