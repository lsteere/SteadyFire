// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// FABRIC - Domain Object
// ============================================================================
// Represents a protocol fabric (Matter, Zigbee, Z-Wave, etc.)
//
// Responsibilities:
//   - Knows its protocol and identity
//   - Handles its own database persistence (syncFabricToDatabase)
//
// Nodes are NOT stored here. DeviceService owns the flat node index.
// Use DeviceService.getNode() / getAllNodes() for node lookups.
//
// Sync orchestration has moved to SyncService — Fabric is pure data.
//
// Does NOT know about:
//   - Protocol-specific wire formats (that's the adapter)
//   - WebSocket clients or commands
//   - Routine watches or events
//   - Sync traversal (that's SyncService)
// ============================================================================

import { parseId } from '../../../shared/cid.js';

export class Fabric {
    constructor(Data = {}) {
        // Identity
        this.protocol = Data.protocol;    // "matter"
        this.fabric_id = Data.fabric_id;   // "12345678901234567890"
        this.fabric_cid = Data.fabric_cid;  // "matter.12345678901234567890"
        this.created_at = Data.created_at || null;
    }

    // ========================================================================
    // DATABASE PERSISTENCE
    // ========================================================================

    /**
     * Sync this fabric to the database.
     * INSERT if new, skip if already present.
     *
     * @param {object} db - Database instance
     * @returns {Promise<string>} 'inserted' or 'unchanged'
     */
    async syncFabricToDatabase(db) {
        const existing = await db.get(
            'SELECT fabric_cid FROM fabric WHERE fabric_cid = ?',
            [this.fabric_cid]
        );

        if (!existing) {
            this.created_at = new Date().toISOString();
            await db.run(`
                INSERT INTO fabric (fabric_cid, protocol, fabric_id, created_at)
                VALUES (?, ?, ?, ?)
            `, [
                this.fabric_cid,
                this.protocol,
                this.fabric_id,
                this.created_at
            ]);
            return 'inserted';
        }

        return 'unchanged';
    }

    // ========================================================================
    // FACTORY
    // ========================================================================

    /**
     * Create a Fabric instance from a composite ID.
     * @param {string} fabric_cid - e.g. "matter.12345678901234567890"
     * @returns {Fabric}
     */
/*     static fromId(fabric_cid) {
        const parsed = parseId(fabric_cid);
        return new Fabric({
            fabric_cid,
            protocol: parsed.protocol,
            fabric_id: parsed.fabric_id
        });
    } */
}