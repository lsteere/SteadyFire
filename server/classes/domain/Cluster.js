// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CLUSTER - Domain Object
// ============================================================================
// Represents a single cluster within an endpoint.
// A cluster owns Attributes and knows its own identity and revision.
//
// Hierarchy: Fabric → Node → Endpoint → Cluster → Attribute
//
// Responsibilities:
//   - Owns its collection of Attributes (attribute_id → value)
//   - Knows its identity (cluster_cid, cluster_id, revision, is_server)
//   - Provides attribute read/write and count access
//
// Does NOT know about:
//   - Protocol-specific wire formats (that's the adapter)
//   - WebSocket clients or commands
//   - Routine watches or events
//   - Dictionary lookups (that's Dictionaries)
// ============================================================================

import { parseId } from '../../../shared/cid.js';
import { GLOBAL_ATTRIBUTE } from '../../../shared/GlobalAttributes.js';

export class Cluster {
    constructor(Data = {}) {
        // Identity — composite ID is canonical
        this.cluster_cid = Data.cluster_cid;    // "matter.12345678901234567890.1.1.6"
        this.cluster_id  = Data.cluster_id;     // raw cluster ID (integer, e.g. 6)
        this.revision    = Data.revision;       // cluster spec revision
        this.is_server   = Data.is_server ?? 1; // server-side cluster flag

        // Parent identity (derived from cluster_cid at construction)
        this.fabric_cid  = Data.fabric_cid;     // "matter.12345678901234567890"
        this.node_id     = Data.node_id;        // raw node ID (integer)
        this.endpoint_id = Data.endpoint_id;    // raw endpoint ID (integer)

        // Attributes: attribute_id (integer) → value
        this.Attributes = new Map(
            Data.Attributes instanceof Map ? Data.Attributes : undefined
        );

        // Human-readable display strings for attributes, keyed by attribute_id.
        // Populated by ValueResolver at sync time and on live attribute changes.
        this._displayNames = new Map();

        // Hot state values for attributes, keyed by attribute_id.
        // null = cluster doesn't drive icon state; 1 = hot; 0 = cold.
        // VISUAL ONLY — see _activeStates for the logical on/off.
        // Populated by ValueResolver at sync time and on live attribute changes.
        this._hotValues = new Map();

        // Logical active states for attributes, keyed by attribute_id.
        // true = on/open/engaged; false = off/closed; null = not a toggle.
        // This — never _hotValues — answers "is this service on?".
        // Populated by ValueResolver at sync time and on live attribute changes.
        this._activeStates = new Map();
    }

    // ========================================================================
    // IDENTITY
    // ========================================================================

    // ========================================================================
    // ATTRIBUTES
    // ========================================================================

    /**
     * Set an attribute value on this cluster.
     * @param {number} attribute_id - Raw attribute ID
     * @param {*}      value        - Attribute value
     */
    setAttribute(attribute_id, value) {
        this.Attributes.set(attribute_id, value);
    }

    /**
     * Get an attribute value from this cluster.
     * @param {number} attribute_id - Raw attribute ID
     * @returns {*} Attribute value or undefined
     */
    getAttribute(attribute_id) {
        return this.Attributes.get(attribute_id);
    }

    /**
     * Apply a fully-resolved attribute value in one call.
     * Used by both the startup sync path (SyncService) and the live update
     * path (DeviceService) so the four stores stay in sync.
     *
     * Takes the ValueResolver result whole rather than field by field, so a new
     * resolved facet costs nothing at the call sites.
     *
     * @param {number} attribute_id
     * @param {object} Resolved_               - ValueResolver.resolve() result
     * @param {*}            Resolved_.new_value    - Resolved internal value
     * @param {string|null}  Resolved_.display_name - Human-readable label (null = leave unchanged)
     * @param {number|null}  Resolved_.hot_value    - Icon state (1 = hot, 0 = cold, null = stateless)
     * @param {boolean|null} Resolved_.is_active    - Logical on/off (null = not a toggle)
     */
    applyResolvedValue(attribute_id, Resolved_ = {}) {
        const { new_value, display_name, hot_value, is_active } = Resolved_;
        this.Attributes.set(attribute_id, new_value);
        if (display_name != null) this._displayNames.set(attribute_id, display_name);
        this._hotValues.set(attribute_id, hot_value ?? null);
        this._activeStates.set(attribute_id, is_active ?? null);
    }

    /**
     * Take one attribute, every resolved facet of it, from another copy of this
     * cluster.
     * @param {number}  attribute_id
     * @param {Cluster} Other
     */
    copyAttribute(attribute_id, Other) {
        this.applyResolvedValue(attribute_id, {
            new_value:    Other.getAttribute(attribute_id),
            display_name: Other.getDisplayName(attribute_id),
            hot_value:    Other.getHotValue(attribute_id),
            is_active:    Other.getActiveState(attribute_id),
        });
    }

    /**
     * Get the human-readable display string for an attribute.
     * Returns undefined if no display name has been stored.
     * @param {number} attribute_id
     * @returns {string|undefined}
     */
    getDisplayName(attribute_id) {
        return this._displayNames.get(attribute_id);
    }

    /**
     * Get the hot state value for an attribute.
     * Returns null if no hot value has been stored.
     * @param {number} attribute_id
     * @returns {number|null}
     */
    getHotValue(attribute_id) {
        return this._hotValues.has(attribute_id)
            ? this._hotValues.get(attribute_id)
            : null;
    }

    /**
     * Get the logical active state for an attribute — the answer to "is this
     * on?". Returns null when the attribute is not a toggle, or has not been
     * resolved yet.
     * @param {number} attribute_id
     * @returns {boolean|null} true = on/open, false = off/closed, null = not a toggle
     */
    getActiveState(attribute_id) {
        return this._activeStates.has(attribute_id)
            ? this._activeStates.get(attribute_id)
            : null;
    }

    /**
     * Check if this cluster has a specific attribute.
     * @param {number} attribute_id - Raw attribute ID
     * @returns {boolean}
     */
    hasAttribute(attribute_id) {
        return this.Attributes.has(attribute_id);
    }

    /**
     * Get all attribute IDs on this cluster.
     * @returns {number[]}
     */
    getAttributeIds() {
        return Array.from(this.Attributes.keys());
    }

    // ── Named attribute accessors (encapsulates Matter attribute ID conventions)

    /** attribute_id 0 — the primary/main state attribute for a cluster */
    getPrimaryAttribute()   { return this.getAttribute(0); }
    getPrimaryDisplayName() { return this.getDisplayName(0); }
    getPrimaryHotValue()    { return this.getHotValue(0); }
    getPrimaryActive()      { return this.getActiveState(0); }
    hasPrimaryAttribute()   { return this.hasAttribute(0); }

    /** FeatureMap — the bitmap of features this cluster supports */
    getFeatureMap()         { return this.getAttribute(GLOBAL_ATTRIBUTE.FEATURE_MAP); }

    /**
     * AcceptedCommandList: the command ids THIS DEVICE says
     * it accepts on this cluster, as opposed to the ones its endpoint type
     * declares in the catalog. The device's own answer, and the more specific of
     * the two.
     *
     * null when the protocol publishes no such list (YoLink, Local), which every
     * caller must read as "no opinion" rather than "accepts nothing".
     */
    getAcceptedCommandIds() {
        const ids = this.getAttribute(GLOBAL_ATTRIBUTE.ACCEPTED_COMMAND_LIST);
        return Array.isArray(ids) ? ids : null;
    }

    // ========================================================================
    // FACTORY
    // ========================================================================

    /**
     * Create a Cluster from raw protocol sync data.
     * Used by SyncService during node discovery and sync.
     *
     * @param {string} cluster_cid - Composite cluster ID
     * @param {number} revision    - Cluster revision
     * @param {number} is_server   - Server cluster flag (1 or 0)
     * @returns {Cluster}
     */
    static fromProtocolData(cluster_cid, revision, is_server = 1) {
        const { fabric_cid, node_id, endpoint_id, cluster_id } = parseId(cluster_cid);
        return new Cluster({
            cluster_cid,
            cluster_id,
            revision,
            is_server,
            fabric_cid,
            node_id,
            endpoint_id
        });
    }
}