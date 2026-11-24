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
// The storage — a named list of member cids, one container row and one row per
// member with a sort_order — is MemberContainer's, shared with Kit. What is
// group-specific is what a group MEANS: membership is homogeneous (all members
// share a cluster type, enforced by the command handler's candidate filter) and
// a group IS a watch/routine target, which is why getGroupsContaining exists
// and Kit has no equivalent.
//
// Design notes:
// - Groups live in their own table (cluster_group), not in the cluster
//   table. The previous approach used a magic cluster_type_id = -1 in the
//   cluster table, but that violated the domain model (groups aren't clusters).
// - Membership is stored in cluster_group_member (cluster_group_cid, cluster_cid).
// - The routine engine uses getGroup() to expand group references to individual
//   clusters at watch evaluation time.
// - No separate domain object — groups are simple enough that the manager
//   holds the data directly as plain objects.
//
// Does NOT know about:
// - Protocol-specific anything
// - Routine watch logic (that's the routine engine's job)
// - cluster state or protocol commands
// ============================================================================

import { MemberContainer } from './MemberContainer.js';
import { REMOVED_HOW } from './RemovedNames.js';
import { splitAttrSuffix, isGroupCid, buildId } from '../../../shared/cid.js';

export class Group extends MemberContainer {
    constructor(app) {
        super(app, {
            label:         'Group',
            table:         'cluster_group',
            member_table:  'cluster_group_member',
            id_column:     'cluster_group_cid',
            member_column: 'cluster_cid',
        });
    }

    /** The in-memory map, under the name the rest of the server knows it by. */
    get GROUPS() {
        return this.ITEMS;
    }

    // ========================================================================
    // LOOKUPS
    // ========================================================================

    async loadGroups()                 { return this.load(); }
    getGroup(cluster_group_cid)        { return this.get(cluster_group_cid); }
    getAllGroups()                     { return this.getAll(); }
    getGroupCount()                    { return this.count(); }
    getGroupsContaining(cluster_cid)   { return this.containing(cluster_cid); }

    getDisplayName(cluster_group_cid) {
        return this.get(cluster_group_cid)?.name || `Group ${cluster_group_cid}`;
    }

    /**
     * The member readings a group's reading stands for — "Group.<uuid>:<attr>"
     * to each member's "<cluster_cid>.<attr>" — or null when the cid is not a
     * group's reading. ★ THE ONE PLACE THAT SEAM IS OPENED: a watch's group
     * source, a group's Range and the condition reader each used to write it
     * out for themselves.
     *
     * @param {string} reading_cid
     * @returns {string[]|null}
     */
    memberReadings(reading_cid) {
        const { cid, attribute_id } = splitAttrSuffix(reading_cid);
        if (attribute_id == null || !isGroupCid(cid)) return null;
        return (this.get(cid)?.members ?? []).map(cluster_cid => buildId(cluster_cid, attribute_id));
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    async createGroup(cluster_group_cid, name) {
        return this.create(cluster_group_cid, name);
    }

    async updateGroup(cluster_group_cid, { name }) {
        return this.rename(cluster_group_cid, name);
    }

    async deleteGroup(cluster_group_cid) {
        return this.remove(cluster_group_cid, REMOVED_HOW.DELETED);
    }

    // ========================================================================
    // MEMBERSHIP — a group's Ranges and timed Whens reach whoever is in it NOW
    // ========================================================================

    async addMember(cluster_group_cid, cluster_cid) {
        await super.addMember(cluster_group_cid, cluster_cid);
        await this.app.Range?.groupChanged(cluster_group_cid, cluster_cid);
        await this.app.Watch?.groupChanged(cluster_group_cid);
    }

    async removeMember(cluster_group_cid, cluster_cid) {
        await super.removeMember(cluster_group_cid, cluster_cid);
        await this.app.Range?.groupChanged(cluster_group_cid, cluster_cid);
        await this.app.Watch?.groupChanged(cluster_group_cid);
    }
}
