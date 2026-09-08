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
// member renders its own card; the Kit only co-locates them. That difference is
// real and it is NOT in the storage, which is MemberContainer's and shared with
// Group; it is in what points at a kit_cid, which is nothing but the UI.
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

import { MemberContainer } from './MemberContainer.js';

export class Kit extends MemberContainer {
    constructor(app) {
        super(app, {
            label:         'Kit',
            table:         'kit',
            member_table:  'kit_member',
            id_column:     'kit_cid',
            member_column: 'endpoint_cid',
        });
    }

    /** The in-memory map, under the name the rest of the server knows it by. */
    get KITS() {
        return this.ITEMS;
    }

    async loadKits()             { return this.load(); }
    getKit(kit_cid)              { return this.get(kit_cid); }
    getAllKits()                 { return this.getAll(); }

    async createKit(kit_cid, name)       { return this.create(kit_cid, name); }
    async updateKit(kit_cid, { name })   { return this.rename(kit_cid, name); }
    async deleteKit(kit_cid)             { return this.remove(kit_cid); }
}
