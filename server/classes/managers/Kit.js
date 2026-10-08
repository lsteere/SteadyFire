// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// KIT MANAGER
// ============================================================================
// Manages Kits — services, from one device or several, combined into ONE
// virtual service that surfaces their readings, events and controls as if they
// were one (design/Ranges_Design.md §5.5). The kit's attributes are REFERENCES
// to member cids, never copies: telemetry, events and Ranges stay on the
// member, and a watch on "Crawl space → Humidity" stores the member's cid.
//
// What belongs to the kit itself is only what it creates:
//   - its name, and a label per member (two members carrying the same reading)
//   - its location; NULL = the first member's device location
//   - the device type it looks like (artwork + image rules); NULL = the
//     headline member's type
//   - its headline reading (an attribute or calculated reading cid); NULL =
//     the first member's headline
//   - its calculated readings (Calc, host_cid = the kit)
//
// ★ ONE KIT PER SERVICE (migration 3040's unique index). Kits are flat: a kit
// never holds a kit.
//
// Distinct from Group: a Group is homogeneous (all members share a cluster
// type) and FANS OUT one command to many. A Kit is heterogeneous and COMPOSES.
// The storage is MemberContainer's and shared with Group; the extra columns
// are read here.
//
// Does NOT know about:
// - Protocol-specific anything
// - how the kit is drawn (Device.buildKitDevice)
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

    async loadKits()             { return this.load(); }

    /** The shared load, then the kit's own columns and its members' labels. */
    async load() {
        await super.load();
        const rows = await this.app.Database.all(
            `SELECT kit_cid, location_id, look_like_protocol, look_like_type_id, headline_cid FROM kit`);
        for (const r of rows) {
            const Kit_ = this.ITEMS[r.kit_cid];
            if (Kit_) Object.assign(Kit_, _extras(r));
        }
        const labels = await this.app.Database.all(
            `SELECT kit_cid, endpoint_cid, label FROM kit_member WHERE label IS NOT NULL`);
        for (const r of labels) {
            const Kit_ = this.ITEMS[r.kit_cid];
            if (Kit_) Kit_.labels[r.endpoint_cid] = r.label;
        }
    }

    async create(kit_cid, name) {
        return Object.assign(await super.create(kit_cid, name), _extras({}));
    }

    async removeMember(kit_cid, endpoint_cid) {
        await super.removeMember(kit_cid, endpoint_cid);
        if (this.ITEMS[kit_cid]) delete this.ITEMS[kit_cid].labels[endpoint_cid];
    }

    /**
     * The kit's own settings. Each field is optional; an absent one is left as
     * it is, and null resets it to its default.
     *
     * @param {string} kit_cid
     * @param {object} Change_
     * @param {string}  [Change_.name]
     * @param {?string} [Change_.location_id]
     * @param {?{protocol: string, type_id: number}} [Change_.look_like]
     * @param {?string} [Change_.headline_cid]
     * @param {Object<string, ?string>} [Change_.labels] - endpoint_cid → label
     */
    async updateKit(kit_cid, { name, location_id, look_like, headline_cid, labels } = {}) {
        const Kit_ = this._require(kit_cid);
        if (name !== undefined) await this.rename(kit_cid, name);
        if (location_id !== undefined) {
            await this.app.Database.run(
                `UPDATE kit SET location_id = ? WHERE kit_cid = ?`, [location_id ?? null, kit_cid]);
            Kit_.location_id = location_id ?? null;
        }
        if (look_like !== undefined) {
            const protocol = look_like?.protocol ?? null;
            const type_id  = look_like?.type_id  ?? null;
            await this.app.Database.run(
                `UPDATE kit SET look_like_protocol = ?, look_like_type_id = ? WHERE kit_cid = ?`,
                [protocol, type_id, kit_cid]);
            Kit_.look_like_protocol = protocol;
            Kit_.look_like_type_id  = type_id;
        }
        if (headline_cid !== undefined) {
            await this.app.Database.run(
                `UPDATE kit SET headline_cid = ? WHERE kit_cid = ?`, [headline_cid ?? null, kit_cid]);
            Kit_.headline_cid = headline_cid ?? null;
        }
        for (const [endpoint_cid, label] of Object.entries(labels ?? {})) {
            if (!Kit_.members.includes(endpoint_cid)) continue;
            const text = label?.trim() || null;
            await this.app.Database.run(
                `UPDATE kit_member SET label = ? WHERE kit_cid = ? AND endpoint_cid = ?`,
                [text, kit_cid, endpoint_cid]);
            if (text) Kit_.labels[endpoint_cid] = text;
            else      delete Kit_.labels[endpoint_cid];
        }
        return Kit_;
    }

    /** The kit a service belongs to, or null. There is at most one. */
    kitOf(endpoint_cid) {
        return this.containing(endpoint_cid)[0] ?? null;
    }
    getKit(kit_cid)              { return this.get(kit_cid); }
    getAllKits()                 { return this.getAll(); }

    async createKit(kit_cid, name)       { return this.create(kit_cid, name); }
    async deleteKit(kit_cid)             { return this.remove(kit_cid); }
}

// The kit's own columns, defaulted — the shape every Kit_ carries.
function _extras(row) {
    return {
        labels:             {},
        location_id:        row.location_id        ?? null,
        look_like_protocol: row.look_like_protocol ?? null,
        look_like_type_id:  row.look_like_type_id  ?? null,
        headline_cid:       row.headline_cid       ?? null,
    };
}
