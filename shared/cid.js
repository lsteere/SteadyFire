// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// COMPOSITE ID UTILITIES
// ============================================================================
// Browser-safe CID functions — no Node.js dependencies.
// Used by both server and client code.
// Import directly: import { buildId, parseId } from '../shared/cid.js';
// ============================================================================

/**
 * Build a composite dot-separated ID from parts.
 *
 * Examples:
 *   buildId('matter', '12870094331232977000')           → "matter.12870094331232977000"
 *   buildId('matter', '12870094331232977000', 1, 1)     → "matter.12870094331232977000.1.1"
 *   buildId(fabric_id, node_id, endpoint_id)            → "matter.12870094331232977000.1.1"
 *
 * @param {...(string|number)} parts - ID components
 * @returns {string} Dot-separated composite ID
 */
export function buildId(...parts) {
    return parts.join('.');
}

/**
 * Parse a composite dot-separated ID into its components.
 * Returns snake_case field names to match database column naming convention.
 *
 * Depth determines what level the ID represents:
 *   2 = fabric:    "matter.12870094331232977000"
 *   3 = node:      "matter.12870094331232977000.1"
 *   4 = endpoint:  "matter.12870094331232977000.1.1"
 *   5 = cluster:   "matter.12870094331232977000.1.1.6"
 *   6 = attribute: "matter.12870094331232977000.1.1.6.0"
 *
 * @param {string} cid - Composite dot-separated ID
 * @returns {Object} Parsed components
 */
export function parseId(cid) {
    const parts = cid.split('.');
    return {
        protocol:       parts[0],
        type_id:        parts[0],
        fabric_id:      parts[1],
        // node_id is an OPAQUE, protocol-assigned identifier — kept as a string.
        // Matter node ids happen to be numeric, but YoLink device ids are hex
        // strings; treating node_id as numeric here would bake a Matter-ism into
        // the shared contract. Adapters that need a numeric node id coerce at
        // their own wire boundary. endpoint/cluster/attribute IDs stay numeric —
        // they are dictionary keys and compared against spec IDs.
        node_id:        parts[2] ? parts[2] : undefined,
        endpoint_id:    parts[3] ? parseInt(parts[3]) : undefined,
        cluster_id:     parts[4] ? parseInt(parts[4]) : undefined,
        attribute_id:   parts[5] ? parseInt(parts[5]) : undefined,
        event_id:       parts[5] ? parseInt(parts[5]) : undefined,
        raw_value:      parts[6] ? parts[6] : undefined,
        depth:          parts.length,
        parent_id:      parts.length > 2 ? parts.slice(0, -1).join('.') : null,
        grandparent_id: parts.length > 3 ? parts.slice(0, -2).join('.') : null,
        fabric_cid:     parts.length >= 2 ? parts.slice(0, 2).join('.') : undefined,
        node_cid:       parts.length >= 3 ? parts.slice(0, 3).join('.') : undefined,
        endpoint_cid:   parts.length >= 4 ? parts.slice(0, 4).join('.') : undefined,
        cluster_cid:    parts.length >= 5 ? parts.slice(0, 5).join('.') : undefined,
        attribute_cid:  parts.length >= 6 ? parts.slice(0, 6).join('.') : undefined,
    };
}
