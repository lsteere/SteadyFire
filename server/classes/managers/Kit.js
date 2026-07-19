// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// KIT MANAGER
// ============================================================================
// Manages Kits — user-authored co-locations of DISSIMILAR services (a viewport,
// not a controllable unit). A Kit just groups service leaves together for
// display; it has no node, no protocol, no state, no collective control, and is
// NOT watch-targetable.
//
// Distinct from Group: a Group is homogeneous (all members share a cluster type)
// and drives collective routine. A Kit is heterogeneous and "dumb" — each
// member renders its own card; the Kit only co-locates them.
//
// Responsibilities:
// - Loading kits and membership from the database
// - Kit and membership lookups
// - CRUD for kits and members
//
// Design notes:
// - Kits live in their own table (kit); membership in kit_member.
// - Membership is keyed by ENDPOINT (endpoint_cid) — the whole service leaf —
//   not by cluster_cid the way Groups are.
// - No separate domain object — kits are simple plain objects held here.
//
// Does NOT know about:
// - Protocol-specific anything
// - Watch / routine logic (kits are never routine targets)
// - cluster state or protocol commands
// ============================================================================

import { log } from '../../../shared/Utils.js';

export class Kit {
    constructor(app) {
        this.app = app;

        // kit_cid → { kit_cid, name, members: [endpoint_cid, ...] }
        this.KITS = {};
    }

    // ========================================================================
    // LOADING
    // ========================================================================

    async loadKits() {
        this.KITS = {};

        const rows = await this.app.Database.all('SELECT * FROM kit');

        for (const row of rows) {
            this.KITS[row.kit_cid] = {
                kit_cid: row.kit_cid,
                name:    row.name,
                members: []
            };
        }

        // Load membership in display order (sort_order, then endpoint_cid as a
        // stable tiebreaker for rows that share the default 0).
        const members = await this.app.Database.all(
            'SELECT kit_cid, endpoint_cid FROM kit_member ORDER BY sort_order, endpoint_cid'
        );

        for (const row of members) {
            const kit = this.KITS[row.kit_cid];
            if (kit) kit.members.push(row.endpoint_cid);
        }

        log(this.app, 'INFO', 'Kit', `Loaded ${Object.keys(this.KITS).length} kits`);
    }

    // ========================================================================
    // LOOKUPS
    // ========================================================================

    getKit(id) {
        return this.KITS[id];
    }

    getAllKits() {
        return this.KITS;
    }

    getKitCount() {
        return Object.keys(this.KITS).length;
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    async createKit(kit_cid, name) {
        await this.app.Database.run(
            'INSERT INTO kit (kit_cid, name) VALUES (?, ?)',
            [kit_cid, name]
        );

        this.KITS[kit_cid] = { kit_cid, name, members: [] };
        return this.KITS[kit_cid];
    }

    async updateKit(kit_cid, { name }) {
        const kit = this.KITS[kit_cid];
        if (!kit) throw new Error(`Kit ${kit_cid} not found`);
        await this.app.Database.run(
            'UPDATE kit SET name = ? WHERE kit_cid = ?',
            [name, kit_cid]
        );
        kit.name = name;
        return kit;
    }

    async deleteKit(kit_cid) {
        await this.app.Database.run(
            'DELETE FROM kit_member WHERE kit_cid = ?',
            [kit_cid]
        );
        await this.app.Database.run(
            'DELETE FROM kit WHERE kit_cid = ?',
            [kit_cid]
        );

        delete this.KITS[kit_cid];
    }

    async addMember(kit_cid, endpoint_cid) {
        const kit = this.KITS[kit_cid];
        if (!kit) throw new Error(`Kit ${kit_cid} not found`);

        if (kit.members.includes(endpoint_cid)) return;

        // Append to the end of the kit's display order.
        await this.app.Database.run(
            'INSERT INTO kit_member (kit_cid, endpoint_cid, sort_order) VALUES (?, ?, ?)',
            [kit_cid, endpoint_cid, kit.members.length]
        );

        kit.members.push(endpoint_cid);
    }

    /**
     * Reorder a kit's members. `endpoint_cids` is the desired order; each member
     * gets sort_order = its index. Ignores any cid not already in the kit so a
     * stale client can't inject members. The in-memory array is reordered to
     * match so subsequent reads (and buildKitDevice) reflect it.
     */
    async reorderMembers(kit_cid, endpoint_cids) {
        const kit = this.KITS[kit_cid];
        if (!kit) throw new Error(`Kit ${kit_cid} not found`);
        if (!Array.isArray(endpoint_cids) || endpoint_cids.length === 0) return kit;

        const requested = endpoint_cids.filter(cid => kit.members.includes(cid));
        const ordered   = [...requested, ...kit.members.filter(cid => !requested.includes(cid))];

        await this.app.Database.transaction(async (tx) => {
            for (let i = 0; i < ordered.length; i++) {
                await tx.run(
                    'UPDATE kit_member SET sort_order = ? WHERE kit_cid = ? AND endpoint_cid = ?',
                    [i, kit_cid, ordered[i]]
                );
            }
        });

        kit.members = ordered;
        return kit;
    }

    async removeMember(kit_cid, endpoint_cid) {
        const kit = this.KITS[kit_cid];
        if (!kit) return;

        await this.app.Database.run(
            'DELETE FROM kit_member WHERE kit_cid = ? AND endpoint_cid = ?',
            [kit_cid, endpoint_cid]
        );

        const index = kit.members.indexOf(endpoint_cid);
        if (index !== -1) kit.members.splice(index, 1);
    }
}
