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

import { log, buildCid, stripAutoName, locationPathFull } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';

export class Location {
    constructor(app) {
        this.App = app;

        // The rows pathOf walks. cidName names a device on every log line, so
        // the path is read from memory; every write below forgets it, and only
        // this file writes the location table.
        this._rows = null;
    }

    // ========================================================================
    // QUERIES
    // ========================================================================

    async getAll() {
        return await this.App.Database.all(
            `SELECT * FROM location ORDER BY parent_id NULLS FIRST, name`
        );
    }

    /**
     * The FULL path of a location, root → leaf ("House › Upstairs › Bedroom") —
     * how every surface names a location, server and client alike (shared
     * locationPathFull). null when there is no location.
     */
    async pathOf(location_id) {
        if (location_id == null) return null;
        this._rows ??= await this.getAll();
        return locationPathFull(location_id, this._rows) || null;
    }

    async getById(location_id) {
        return await this.App.Database.get(
            `SELECT * FROM location WHERE location_id = ?`, [location_id]
        );
    }

    // A `labelForNode(node_cid)` lived here and answered cidName's location
    // question. It is gone on purpose: it read the location off the node's
    // representative device and handed it to everything on that node, so a
    // bridge hosting devices in three rooms announced all of them in the
    // bridge's room. Location belongs to the DEVICE, so the lookup is keyed by
    // the thing being named — Device.identityForEndpoint / identityForNode,
    // which fetch the name and its location in one read.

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

        this._rows = null;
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

        this._rows = null;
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

        // A kit placed here falls back to its first member's location.
        await this.App.Database.run(
            `UPDATE kit SET location_id = NULL WHERE location_id = ?`, [location_id]
        );
        for (const Kit_ of Object.values(this.App.Kit?.getAllKits() ?? {})) {
            if (Kit_.location_id === location_id) Kit_.location_id = null;
        }

        await this.App.Database.run(
            `DELETE FROM location WHERE location_id = ?`, [location_id]
        );

        this._rows = null;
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

                this._rows = null;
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

        this._rows = null;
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
     * Walk a location's ancestry, oldest step last, calling `visit` at each row.
     * Stops when `visit` returns a value (which becomes the result), when the
     * chain reaches the root, or when it revisits a location it has already
     * seen.
     *
     * ⚠ THE SEEN-SET IS THE POINT. Both callers used to be bare `while
     * (current_id != null)` loops with no cycle guard, so a parent chain that
     * closed on itself — which move() prevents through the API, but a migration
     * or a hand-edited row does not — became an infinite loop issuing a database
     * read per turn. Not a hang that recovers: it pegs a core and floods the
     * query path for as long as the process lives. Two loops meant two places
     * to remember it, so there is now one.
     *
     * @param {*}        start_id
     * @param {Function} visit  - (row) => result | undefined
     * @returns {Promise<*>} the first defined result from `visit`, else null
     */
    async _walkAncestry(start_id, visit) {
        const seen = new Set();
        let current_id = start_id;

        while (current_id != null) {
            if (seen.has(current_id)) {
                log(this.App, 'ERROR', 'Location',
                    `Location hierarchy contains a cycle at ${current_id} — stopping the walk`);
                return null;
            }
            seen.add(current_id);

            const row = await this.App.Database.get(
                `SELECT location_id, parent_id FROM location WHERE location_id = ?`, [current_id]
            );
            if (!row) return null;

            const result = visit(row);
            if (result !== undefined) return result;

            current_id = row.parent_id ?? null;
        }
        return null;
    }

    /**
     * Returns the direct child of ancestor_id that is on the path to descendant_id.
     */
    async _findBridgeChild(ancestor_id, descendant_id) {
        return await this._walkAncestry(descendant_id,
            row => (row.parent_id === ancestor_id ? row.location_id : undefined));
    }

    /**
     * Returns true if candidate_id is a descendant of ancestor_id.
     */
    async _isDescendant(candidate_id, ancestor_id) {
        const hit = await this._walkAncestry(candidate_id,
            row => (row.location_id === ancestor_id ? true : undefined));
        return hit === true;
    }

}
