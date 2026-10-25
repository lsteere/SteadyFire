// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ENDPOINT - Domain Object
// ============================================================================
// Represents a single functional endpoint within a node — a capability
// like an on/off plug, dimmer, sensor, or lock.
//
// Responsibilities:
//   - Owns identity, type info, and runtime state
//   - toJSON() for safe serialization at the wire boundary
//
// Memory-only, like Cluster and attribute state — the endpoint domain object is
// never persisted on its own. Its type (endpoint_type_id / revision) rides on
// device_service, written by Device.syncNode(); an offline node is re-indexed
// from there. There is no `endpoint` table.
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
//   - Routine watches or events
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

        // Protocol — used to route to the correct adapter (app.adapterFor(ep.protocol))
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
