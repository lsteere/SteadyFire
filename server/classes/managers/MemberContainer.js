// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MEMBER CONTAINER
// ============================================================================
// A named list of member cids, held in memory and mirrored to two tables: one
// row for the container, one row per member carrying a sort_order. Two managers
// are exactly this — Group and Kit — and were exactly this twice.
//
// ★★ WHAT THE TWO ACTUALLY DIFFER BY is four strings: which table, which
// member table, what the id column is called, and what a member cid is. Every
// other line of Group.js and Kit.js was identical modulo those names, including
// the defensive-reorder rule and the comment explaining it. That is not a
// coincidence to be preserved — a Kit is a Group with a different membership
// grain, and the day one of them learned something the other did not was the
// day they started disagreeing about nothing.
//
// ⚠ THE DIFFERENCE THAT IS REAL LIVES ABOVE THIS FILE, not in it. A Group is
// HOMOGENEOUS (all members share a cluster type) and is watch- and
// routine-targetable; a Kit is heterogeneous, display-only, and never a target.
// Neither of those facts is about storing a list, so neither is here: the
// homogeneity rule is the group command handler's candidate filter, and "not a
// target" is simply the absence of any code that aims at a kit_cid. Keeping the
// STORAGE common does not make the two the same thing, and a subclass that
// needs to mean something different overrides the method that means it.
//
// ★ Subclasses keep their own vocabulary. `Group.getGroup` / `Kit.getKit` and
// their friends stay as they are — the product's words, per the naming rules —
// and delegate here. The generic names are private to this layer.
// ============================================================================

import { log } from '../../../shared/Utils.js';

export class MemberContainer {
    /**
     * @param {object} app
     * @param {object} Spec
     * @param {string} Spec.label         - log category and human noun ("Group")
     * @param {string} Spec.table         - container table
     * @param {string} Spec.member_table  - membership table
     * @param {string} Spec.id_column     - the container's cid column, on both tables
     * @param {string} Spec.member_column - the member cid column on member_table
     */
    constructor(app, { label, table, member_table, id_column, member_column }) {
        this.app = app;

        this._label         = label;
        this._table         = table;
        this._member_table  = member_table;
        this._id_column     = id_column;
        this._member_column = member_column;

        // container_cid → { [id_column]: cid, name, members: [member_cid, ...] }
        this.ITEMS = {};
    }

    // ========================================================================
    // LOADING
    // ========================================================================

    async load() {
        this.ITEMS = {};

        const rows = await this.app.Database.all(`SELECT * FROM ${this._table}`);
        for (const row of rows) {
            const cid = row[this._id_column];
            this.ITEMS[cid] = { [this._id_column]: cid, name: row.name, members: [] };
        }

        // Load membership in display order (sort_order, then the member cid as a
        // stable tiebreaker for rows that share the default 0).
        const members = await this.app.Database.all(
            `SELECT ${this._id_column}, ${this._member_column} FROM ${this._member_table}
              ORDER BY sort_order, ${this._member_column}`
        );
        for (const row of members) {
            this.ITEMS[row[this._id_column]]?.members.push(row[this._member_column]);
        }

        log(this.app, 'INFO', this._label,
            `Loaded ${Object.keys(this.ITEMS).length} ${this._label.toLowerCase()}s`);
    }

    // ========================================================================
    // LOOKUPS
    // ========================================================================

    get(cid) {
        return this.ITEMS[cid];
    }

    getAll() {
        return this.ITEMS;
    }

    count() {
        return Object.keys(this.ITEMS).length;
    }

    /** Every container holding this member. */
    containing(member_cid) {
        return Object.values(this.ITEMS).filter(c => c.members.includes(member_cid));
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    async create(cid, name) {
        await this.app.Database.run(
            `INSERT INTO ${this._table} (${this._id_column}, name) VALUES (?, ?)`,
            [cid, name]
        );
        this.ITEMS[cid] = { [this._id_column]: cid, name, members: [] };
        return this.ITEMS[cid];
    }

    async rename(cid, name) {
        const item = this._require(cid);
        await this.app.Database.run(
            `UPDATE ${this._table} SET name = ? WHERE ${this._id_column} = ?`,
            [name, cid]
        );
        item.name = name;
        return item;
    }

    /** @param {'deleted'|'missing'} how - see RemovedNames */
    async remove(cid, how) {
        await this.app.RemovedNames.record([cid], how);
        await this.app.Database.run(
            `DELETE FROM ${this._member_table} WHERE ${this._id_column} = ?`, [cid]);
        await this.app.Database.run(
            `DELETE FROM ${this._table} WHERE ${this._id_column} = ?`, [cid]);
        delete this.ITEMS[cid];
    }

    // ========================================================================
    // MEMBERSHIP
    // ========================================================================

    async addMember(cid, member_cid) {
        const item = this._require(cid);
        if (item.members.includes(member_cid)) return;

        // Append to the end of the display order.
        await this.app.Database.run(
            `INSERT INTO ${this._member_table}
                 (${this._id_column}, ${this._member_column}, sort_order)
             VALUES (?, ?, ?)`,
            [cid, member_cid, item.members.length]
        );
        item.members.push(member_cid);
    }

    /**
     * Reorder members. `member_cids` is the desired order; each member gets
     * sort_order = its index. Ignores any cid not already a member so a stale
     * client can't inject one, and appends any current member the request
     * omitted. The in-memory array is reordered to match, so subsequent reads
     * (and the container's device projection) reflect it.
     */
    async reorderMembers(cid, member_cids) {
        const item = this._require(cid);
        if (!Array.isArray(member_cids) || member_cids.length === 0) return item;

        const requested = member_cids.filter(m => item.members.includes(m));
        const ordered   = [...requested, ...item.members.filter(m => !requested.includes(m))];

        await this.app.Database.transaction(async (tx) => {
            for (let i = 0; i < ordered.length; i++) {
                await tx.run(
                    `UPDATE ${this._member_table} SET sort_order = ?
                      WHERE ${this._id_column} = ? AND ${this._member_column} = ?`,
                    [i, cid, ordered[i]]
                );
            }
        });

        item.members = ordered;
        return item;
    }

    async removeMember(cid, member_cid) {
        const item = this.ITEMS[cid];
        if (!item) return;

        await this.app.Database.run(
            `DELETE FROM ${this._member_table}
              WHERE ${this._id_column} = ? AND ${this._member_column} = ?`,
            [cid, member_cid]
        );

        const index = item.members.indexOf(member_cid);
        if (index !== -1) item.members.splice(index, 1);
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    _require(cid) {
        const item = this.ITEMS[cid];
        if (!item) throw new Error(`${this._label} ${cid} not found`);
        return item;
    }
}
