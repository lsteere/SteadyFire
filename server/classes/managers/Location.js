// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// LOCATION
// ============================================================================
// Manages the location hierarchy (e.g. House → Floor → Room).
// Locations are assigned to nodes to group them by physical space.
// Hierarchy is unlimited depth via self-referencing parent_id.
//
// Responsibilities:
// - Location CRUD operations
// - Hierarchy traversal and circular-move prevention
// - Enforcing unique names within a parent
// - Preventing deletion of locations that have children or assigned nodes
//
// Does NOT know about:
// - Protocol-specific anything
// - Routine execution or watch evaluation
// - WebSocket transport
// ============================================================================

import { log, buildCid, stripAutoName } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';

export class Location {
    constructor(app) {
        this.App = app;
    }

    // ========================================================================
    // QUERIES
    // ========================================================================

    async getAll() {
        return await this.App.Database.all(
            `SELECT * FROM location ORDER BY parent_id NULLS FIRST, name`
        );
    }

    async getById(location_id) {
        return await this.App.Database.get(
            `SELECT * FROM location WHERE location_id = ?`, [location_id]
        );
    }

    async getChildren(parent_id) {
        return await this.App.Database.all(
            `SELECT * FROM location WHERE parent_id = ? ORDER BY name`, [parent_id]
        );
    }

    /**
     * Resolve a node's location name — the location of the node's representative
     * device (bridge_cid IS NULL: the device itself for a plain node, the bridge
     * for a bridge node). Returns null when the node has no device or no location.
     * Used by the centralized cid name resolver (see cidName in shared/Utils.js).
     */
    async labelForNode(node_cid) {
        const row = await this.App.Database.get(
            `SELECT l.name
               FROM device d
               JOIN location l ON l.location_id = d.location_id
              WHERE d.node_cid = ? AND d.bridge_cid IS NULL
              LIMIT 1`,
            [node_cid]
        );
        return row?.name ?? null;
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    async create(name, parent_id = null) {
        await this._validateName(name, parent_id);

        if (parent_id != null) {
            const parent = await this.getById(parent_id);
            if (!parent) throw new Error(`Parent location not found: ${parent_id}`);
        }

        const location_id = buildCid(ENTITY.LOCATION);
        const created_at  = new Date().toISOString();

        await this.App.Database.run(
            `INSERT INTO location (location_id, name, parent_id, created_at) VALUES (?, ?, ?, ?)`,
            [location_id, name, parent_id, created_at]
        );

        log(this.App, 'INFO', 'Location', `Location created: ${name}`);
        return { location_id, name, parent_id, created_at };
    }

    async update(location_id, name) {
        const location = await this.getById(location_id);
        if (!location) throw new Error(`Location not found: ${location_id}`);

        await this._validateName(name, location.parent_id, location_id);

        await this.App.Database.run(
            `UPDATE location SET name = ? WHERE location_id = ?`, [name, location_id]
        );

        log(this.App, 'INFO', 'Location', `Location renamed to: ${name}`);
        return { ...location, name };
    }

    async delete(location_id, force = false) {
        const location = await this.getById(location_id);
        if (!location) throw new Error(`Location not found: ${location_id}`);

        const assignedRows = await this.App.Database.all(
            `SELECT d.node_cid, ds.name
             FROM device d
             LEFT JOIN device_service ds ON ds.device_cid = d.device_cid
                  AND ds.sort = (SELECT MIN(x.sort) FROM device_service x WHERE x.device_cid = d.device_cid)
             WHERE d.location_id = ?`,
            [location_id]
        );
        const nodes = assignedRows.map(row => ({
            node_cid:     row.node_cid,
            display_name: stripAutoName(row.name) || row.node_cid,
        }));

        // Probe only — return info without modifying anything
        if (!force) {
            return { confirm_required: true, nodes };
        }

        // Promote any sub-locations up to this location's parent
        await this.App.Database.run(
            `UPDATE location SET parent_id = ? WHERE parent_id = ?`,
            [location.parent_id, location_id]
        );

        // Clear location from all assigned devices (DB + memory)
        for (const row of assignedRows) {
            await this.App.Database.run(
                `UPDATE device SET location_id = NULL WHERE node_cid = ?`, [row.node_cid]
            );
        }

        await this.App.Database.run(
            `DELETE FROM location WHERE location_id = ?`, [location_id]
        );

        log(this.App, 'INFO', 'Location', `Location deleted: ${location.name}`);
        return { location_id, promoted_to: location.parent_id ?? null };
    }

    async move(location_id, new_parent_id = null) {
        const location = await this.getById(location_id);
        if (!location) throw new Error(`Location not found: ${location_id}`);

        if (location_id === new_parent_id) throw new Error('Cannot move a location under itself');

        if (new_parent_id != null) {
            const newParent = await this.getById(new_parent_id);
            if (!newParent) throw new Error(`Parent location not found: ${new_parent_id}`);

            // If the target is a descendant, promote the bridge child to X's old position
            if (await this._isDescendant(new_parent_id, location_id)) {
                const bridgeChildId = await this._findBridgeChild(location_id, new_parent_id);
                const bridgeChild   = await this.getById(bridgeChildId);

                await this._validateName(location.name,   new_parent_id,     location_id);
                await this._validateName(bridgeChild.name, location.parent_id, bridgeChildId);

                await this.App.Database.run(
                    `UPDATE location SET parent_id = ? WHERE location_id = ?`,
                    [location.parent_id, bridgeChildId]
                );
                await this.App.Database.run(
                    `UPDATE location SET parent_id = ? WHERE location_id = ?`,
                    [new_parent_id, location_id]
                );

                log(this.App, 'INFO', 'Location', `Location "${location.name}" moved under descendant; "${bridgeChild.name}" promoted`);
                return {
                    updated: [
                        await this.getById(location_id),
                        await this.getById(bridgeChildId),
                    ]
                };
            }
        }

        await this._validateName(location.name, new_parent_id, location_id);

        await this.App.Database.run(
            `UPDATE location SET parent_id = ? WHERE location_id = ?`, [new_parent_id, location_id]
        );

        log(this.App, 'INFO', 'Location', `Location "${location.name}" moved`);
        return { updated: [await this.getById(location_id)] };
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    async _validateName(name, parent_id, exclude_id = null) {
        if (!name?.trim()) throw new Error('Location name cannot be empty');
        if (name.length > 100) throw new Error('Location name too long (max 100 characters)');

        const sql = exclude_id != null
            ? `SELECT 1 FROM location WHERE parent_id IS NOT DISTINCT FROM ? AND name = ? AND location_id != ?`
            : `SELECT 1 FROM location WHERE parent_id IS NOT DISTINCT FROM ? AND name = ?`;
        const params = exclude_id != null ? [parent_id, name, exclude_id] : [parent_id, name];

        const existing = await this.App.Database.get(sql, params);
        if (existing) throw new Error(`A location named "${name}" already exists here`);
    }

    /**
     * Returns the direct child of ancestor_id that is on the path to descendant_id.
     */
    async _findBridgeChild(ancestor_id, descendant_id) {
        let current_id = descendant_id;
        while (current_id != null) {
            const row = await this.App.Database.get(
                `SELECT location_id, parent_id FROM location WHERE location_id = ?`, [current_id]
            );
            if (!row) break;
            if (row.parent_id === ancestor_id) return row.location_id;
            current_id = row.parent_id;
        }
        return null;
    }

    /**
     * Returns true if candidate_id is a descendant of ancestor_id.
     */
    async _isDescendant(candidate_id, ancestor_id) {
        let current_id = candidate_id;
        while (current_id != null) {
            if (current_id === ancestor_id) return true;
            const row = await this.App.Database.get(
                `SELECT parent_id FROM location WHERE location_id = ?`, [current_id]
            );
            current_id = row?.parent_id ?? null;
        }
        return false;
    }

}
