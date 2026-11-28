// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SQL ADAPTER — the half of a database adapter that is not dialect-specific
// ============================================================================
// The project's storage rule is "generic SQL everywhere, thin adapters for the
// differences". What is left here is the part of that rule with an actual
// caller: the cid-column listing the reference audits are built on.
//
// ★★ THE GENERIC QUERY BUILDERS ARE GONE, AND NOT BECAUSE THEY WERE WRONG.
// insert / update / delete / getById / count were lifted out of both adapters
// correctly — they really were duplicated, and the placeholder difference they
// hand-converted really was already solved one layer down by
// _convertPlaceholders. But the lift stopped there: not one call site was ever
// moved onto them, and every table in the codebase is still written with an
// explicit statement through run/get/all. Five unreachable ways to build SQL,
// sitting in the file whose whole job is to say there should be one way, read
// as a second opinion about how this codebase talks to its database.
//
// ⚠ IF A GENERIC BUILDER IS EVER WANTED AGAIN, WRITE IT WITH `?` AND STOP.
// That was the original insight and it still holds: build the statement with
// `?` like every other query here and let run/get convert, rather than
// numbering placeholders by hand. update() paid the most for getting that
// wrong — it numbered its own SET clause and then RE-NUMBERED the caller's
// WHERE clause to continue the sequence, an off-by-one waiting to happen, to
// reach the string `?` produces for free.
//
// ⚠ WHAT IS NOT HERE, and must not move here: connecting, closing, run/get/all/
// exec/transaction, tableExists, listColumns and bucketExpr. Those are where
// the databases genuinely differ — PRAGMA versus information_schema, a
// synchronous single connection versus a pool, string truncation versus
// date_trunc — and a subclass overriding one of them is the adapter pattern
// working, not a leak.
// ============================================================================

export class SqlAdapter {
    // ========================================================================
    // PARAMETER BINDING — what a bound value means, on every database
    // ========================================================================
    // The codebase binds looser values than either driver takes as-is, and the
    // two drivers loosen them DIFFERENTLY: pg sends a boolean as true/false,
    // which an integer column refuses, and a Date in the server's local time
    // with an offset rather than the ISO-8601 UTC text every timestamp column
    // holds. Normalized here once, so a value means the same on both.
    //
    // undefined -> null, boolean -> 1/0, Date -> ISO string. An adapter whose
    // driver needs more overrides _bindValue and calls super first.

    _bind(params) {
        return params.map(v => this._bindValue(v));
    }

    _bindValue(v) {
        if (v === undefined)        return null;
        if (typeof v === 'boolean') return v ? 1 : 0;
        if (v instanceof Date)      return v.toISOString();
        return v;
    }

    /**
     * Every column in the schema that stores a cid — named "cid" or "*_cid".
     * Read by the CidReferences coverage audit.
     *
     * Filtered in JS on top of listColumns(), which IS dialect-specific, so the
     * hard part is solved once per database and the two audits built on it
     * (CID_REFERENCES here, DISABLEABLE for `enabled` columns) need no bespoke
     * query of their own.
     */
    async listCidColumns() {
        const columns = await this.listColumns();
        return columns.filter(c => c.column === 'cid' || c.column.endsWith('_cid'));
    }

    /**
     * Can snapshotTo() succeed on this database? Asked before a backup is
     * offered, so the card can say "not available" instead of failing at 3 AM.
     */
    get can_snapshot() {
        return false;
    }

    /**
     * Write a consistent copy of the whole database to a file, for a bootable
     * backup (design/Backup_Design.md §4.3). Returns { snapshot, source }:
     * the copy, and the live database file it stands in for on the backup disk.
     *
     * Refused by default, and that default is the answer for any server-type
     * database: its data lives under the database server's own directory, a
     * file copy of that taken while it runs is not a database, and a dump is
     * something to restore rather than a system that boots. An adapter whose
     * database IS a single file overrides this.
     */
    async snapshotTo(snapshot_path) {
        const err = new Error(`${this.dialect} databases cannot be included in a bootable backup`);
        err.code  = 'BACKUP_UNSUPPORTED';
        throw err;
    }

    // ========================================================================
    // NIGHTLY UPKEEP (storage/Maintenance.js nightly) — what each database
    // can say about its own health, and do about its free space. The defaults
    // are the answer for a database that looks after itself.
    // ========================================================================

    /**
     * Can compact() give free space back? False for a server-type database,
     * which reclaims its own (PostgreSQL's autovacuum).
     */
    get can_compact() {
        return false;
    }

    /** { size_bytes, free_bytes } — free_bytes null when it cannot say — or null. */
    async spaceReport() {
        return null;
    }

    /** { ok, detail } from the database's own consistency check, or null when it has none. */
    async checkIntegrity() {
        return null;
    }

    /** Rewrite the database so its free space goes back to the disk. */
    async compact() {
        const err = new Error(`${this.dialect} databases reclaim their own free space`);
        err.code  = 'COMPACT_UNSUPPORTED';
        throw err;
    }

    /** Refresh what the database knows about its tables, for its query planner. */
    async optimize() {}
}
