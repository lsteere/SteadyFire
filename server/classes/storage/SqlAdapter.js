// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SQL ADAPTER — the half of a database adapter that is not dialect-specific
// ============================================================================
// The project's storage rule is "generic SQL everywhere, thin adapters for the
// differences". These methods were in BOTH adapters and had no differences to
// be thin about: delete, count and listCidColumns were byte-identical, and
// insert / update / getById differed only in how a placeholder is spelled.
//
// ★★ THE PLACEHOLDER DIFFERENCE WAS ALREADY SOLVED ONE LAYER DOWN. The
// PostgreSQL adapter's run/get/all pass every statement through
// _convertPlaceholders, which rewrites `?` to $1, $2, $3 in order — that is how
// the rest of the codebase gets to keep writing `?`. These six methods build
// their SQL and then call run/get, so they were converting by hand a statement
// that was about to be converted anyway. update() paid the most for it: it
// numbered the SET placeholders itself and then RE-NUMBERED the caller's WHERE
// clause to continue the sequence, an off-by-one waiting to happen, to reach
// the string that `?` throughout produces for free.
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
    // HELPER METHODS
    // ========================================================================
    // Written with `?` throughout, like every other query in the codebase. Each
    // one ends in run() or get(), which is where a dialect that needs different
    // placeholders converts them.

    async insert(table, data) {
        const columns      = Object.keys(data);
        const values       = Object.values(data);
        const placeholders = columns.map(() => '?').join(', ');
        return this.run(
            `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`,
            values
        );
    }

    async update(table, data, where, whereParams = []) {
        const columns   = Object.keys(data);
        const values    = Object.values(data);
        const setClause = columns.map(col => `${col} = ?`).join(', ');
        return this.run(
            `UPDATE ${table} SET ${setClause} WHERE ${where}`,
            [...values, ...whereParams]
        );
    }

    async delete(table, where, whereParams = []) {
        return this.run(`DELETE FROM ${table} WHERE ${where}`, whereParams);
    }

    async getById(table, idColumn, id) {
        return this.get(`SELECT * FROM ${table} WHERE ${idColumn} = ?`, [id]);
    }

    async count(table, where = null, whereParams = []) {
        let sql = `SELECT COUNT(*) as count FROM ${table}`;
        if (where) sql += ` WHERE ${where}`;
        const result = await this.get(sql, whereParams);
        // PostgreSQL returns COUNT(*) as a string (bigint), SQLite as a number.
        return result ? Number(result.count) : 0;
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
}
