// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// GROUP MANAGER
// ============================================================================
// Manages logical groups of clusters for collective routine.
// Groups are NOT clusters — they have no node, no protocol, no state,
// no clusters. They are virtual containers used by the routine engine
// to apply watches to multiple clusters at once.
//
// Responsibilities:
// - Loading groups and membership from database
// - Group and membership lookups
// - CRUD operations for groups and members
//
// Design notes:
// - Groups live in their own table (cluster_group), not in the cluster
//   table. The previous approach used a magic cluster_type_id = -1 in the
//   cluster table, but that violated the domain model (groups aren't clusters).
// - Membership is stored in cluster_group_member (group_cid, cluster_cid).
// - The routine engine uses getGroup() and hasMember() to expand group
//   references to individual clusters at watch evaluation time.
// - No separate domain object — groups are simple enough that the manager
//   holds the data directly as plain objects.
//
// Does NOT know about:
// - Protocol-specific anything
// - Routine watch logic (that's the routine engine's job)
// - cluster state or protocol commands
// ============================================================================

import { log } from '../../../shared/Utils.js';

export class Group {
    constructor(app) {
        this.app = app;

        // cluster_group_cid → { cluster_group_cid, name, members: [cluster_cid, ...] }
        this.GROUPS = {};
    }

    // ========================================================================
    // LOADING
    // ========================================================================

    async loadGroups() {
        this.GROUPS = {};

        const rows = await this.app.Database.all('SELECT * FROM cluster_group');

        for (const row of rows) {
            this.GROUPS[row.cluster_group_cid] = {
                cluster_group_cid: row.cluster_group_cid,
                name:               row.name,
                members:            []
            };
        }

        // Load membership in display order (sort_order, then cluster_cid as a
        // stable tiebreaker for rows that share the default 0).
        const members = await this.app.Database.all(
            'SELECT cluster_group_cid, cluster_cid FROM cluster_group_member ORDER BY sort_order, cluster_cid'
        );

        for (const row of members) {
            const group = this.GROUPS[row.cluster_group_cid];
            if (group) {
                group.members.push(row.cluster_cid);
            }
        }

        log(this.app, 'INFO', 'Group', `Loaded ${Object.keys(this.GROUPS).length} groups`);
    }

    // ========================================================================
    // LOOKUPS
    // ========================================================================

    getGroup(id) {
        return this.GROUPS[id];
    }

    getAllGroups() {
        return this.GROUPS;
    }

    getGroupCount() {
        return Object.keys(this.GROUPS).length;
    }

    hasMember(cluster_group_cid, cluster_cid) {
        const group = this.GROUPS[cluster_group_cid];
        return group ? group.members.includes(cluster_cid) : false;
    }

    getGroupsContaining(cluster_cid) {
        return Object.values(this.GROUPS)
            .filter(g => g.members.includes(cluster_cid));
    }

    getDisplayName(cluster_group_cid) {
        const group = this.GROUPS[cluster_group_cid];
        return group?.name || `Group ${cluster_group_cid}`;
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    async createGroup(cluster_group_cid, name) {
        await this.app.Database.run(
            'INSERT INTO cluster_group (cluster_group_cid, name) VALUES (?, ?)',
            [cluster_group_cid, name]
        );

        this.GROUPS[cluster_group_cid] = { cluster_group_cid, name, members: [] };
        return this.GROUPS[cluster_group_cid];
    }

    async updateGroup(cluster_group_cid, { name }) {
        const group = this.GROUPS[cluster_group_cid];
        if (!group) throw new Error(`Group ${cluster_group_cid} not found`);
        await this.app.Database.run(
            'UPDATE cluster_group SET name = ? WHERE cluster_group_cid = ?',
            [name, cluster_group_cid]
        );
        group.name = name;
        return group;
    }

    async deleteGroup(cluster_group_cid) {
        await this.app.Database.run(
            'DELETE FROM cluster_group_member WHERE cluster_group_cid = ?',
            [cluster_group_cid]
        );
        await this.app.Database.run(
            'DELETE FROM cluster_group WHERE cluster_group_cid = ?',
            [cluster_group_cid]
        );

        delete this.GROUPS[cluster_group_cid];
    }

    async addMember(cluster_group_cid, cluster_cid) {
        const group = this.GROUPS[cluster_group_cid];
        if (!group) throw new Error(`Group ${cluster_group_cid} not found`);

        if (group.members.includes(cluster_cid)) return;

        // Append to the end of the group's display order.
        await this.app.Database.run(
            'INSERT INTO cluster_group_member (cluster_group_cid, cluster_cid, sort_order) VALUES (?, ?, ?)',
            [cluster_group_cid, cluster_cid, group.members.length]
        );

        group.members.push(cluster_cid);
    }

    /**
     * Reorder a group's members. `cluster_cids` is the desired order; each member
     * gets sort_order = its index in the list. Ignores any cid not already in the
     * group so a stale client can't inject members. The in-memory array is
     * reordered to match so subsequent reads (and buildGroupDevice) reflect it.
     */
    async reorderMembers(cluster_group_cid, cluster_cids) {
        const group = this.GROUPS[cluster_group_cid];
        if (!group) throw new Error(`Group ${cluster_group_cid} not found`);
        if (!Array.isArray(cluster_cids) || cluster_cids.length === 0) return group;

        // Keep only cids that are genuine members, preserving the requested order,
        // then append any current members the request omitted (defensive).
        const requested = cluster_cids.filter(cid => group.members.includes(cid));
        const ordered   = [...requested, ...group.members.filter(cid => !requested.includes(cid))];

        await this.app.Database.transaction(async (tx) => {
            for (let i = 0; i < ordered.length; i++) {
                await tx.run(
                    'UPDATE cluster_group_member SET sort_order = ? WHERE cluster_group_cid = ? AND cluster_cid = ?',
                    [i, cluster_group_cid, ordered[i]]
                );
            }
        });

        group.members = ordered;
        return group;
    }

    async removeMember(cluster_group_cid, cluster_cid) {
        const group = this.GROUPS[cluster_group_cid];
        if (!group) return;

        await this.app.Database.run(
            'DELETE FROM cluster_group_member WHERE cluster_group_cid = ? AND cluster_cid = ?',
            [cluster_group_cid, cluster_cid]
        );

        const index = group.members.indexOf(cluster_cid);
        if (index !== -1) group.members.splice(index, 1);
    }
}