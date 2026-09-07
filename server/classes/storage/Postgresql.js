// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DATABASE ADAPTER — PostgreSQL
// ============================================================================
// Async interface — drop-in replacement for Database.js (SQLite adapter).
// Implements the same public API: connect, close, run, get, all, exec,
// transaction, insert, update, delete, getById, count, tableExists.
//
// Key differences from SQLite adapter:
//   - Connection config uses host/port/user/password/database instead of path
//   - Placeholders are $1, $2, $3 ... instead of ?
//   - No write queue needed — PostgreSQL handles concurrency natively
//   - Uses pg (node-postgres) package
//   - tableExists queries pg_catalog instead of sqlite_master
//   - run() returns { lastID, changes } to match SQLite adapter interface
// ============================================================================

import pg        from 'pg';
import { log }   from '../../../shared/Utils.js';

const { Pool } = pg;

export class Database {
    constructor(app, config = {}) {
        this.app = app;
        this.config = {
            host:     config.host     || 'localhost',
            port:     config.port     || 5432,
            user:     config.user     || 'auto_server',
            password: config.password || '',
            database: config.database || 'auto_db',
            ...config
        };
        this.pool      = null;
        this.connected = false;
    }

    // Dialect tag used by the migration runner to pick dialect-specific files.
    get dialect() { return 'postgres'; }

    // ========================================================================
    // CONNECTION
    // ========================================================================

    async connect() {
        if (this.connected) {
            throw new Error('Database already connected');
        }

        this.pool = new Pool({
            host:     this.config.host,
            port:     this.config.port,
            user:     this.config.user,
            password: this.config.password,
            database: this.config.database
        });

        this.pool.on('error', (err) => {
            log(this.app, 'ERROR', 'Database', `PostgreSQL pool error (will reconnect on next query): ${err.message}`);
        });

        try {
            const client = await this.pool.connect();
            client.release();
            this.connected = true;
            log(this.app, 'INFO', 'Database', `Connected to PostgreSQL: ${this.config.host}:${this.config.port}/${this.config.database}`);
            return this;
        } catch (err) {
            this.pool = null;
            throw new Error(`Failed to connect to PostgreSQL: ${err.message}\nRun setup.sh if you have not done so yet.`);
        }
    }

    async close() {
        if (!this.connected || !this.pool) return;

        await this.pool.end();
        this.pool      = null;
        this.connected = false;
        log(this.app, 'INFO', 'Database', 'PostgreSQL connection closed');
    }

    isConnected() {
        return this.connected && this.pool !== null;
    }

    ensureConnected() {
        if (!this.connected || !this.pool) {
            throw new Error('Database not connected. Call connect() first.');
        }
    }

    // ========================================================================
    // PARAMETER CONVERSION
    // ========================================================================
    // SQLite uses ? placeholders. PostgreSQL uses $1, $2, $3 ...
    // This converts all ? in a SQL string to $1, $2, $3 so the rest of the
    // codebase can continue using ? without any changes.

    _convertPlaceholders(sql) {
        let index = 0;
        return sql.replace(/\?/g, () => `$${++index}`);
    }

    // ========================================================================
    // CORE OPERATIONS
    // ========================================================================

    /**
     * Execute a write operation (INSERT, UPDATE, DELETE).
     * Returns { lastID, changes } to match the SQLite adapter interface.
     * For INSERT ... RETURNING id, lastID will be populated.
     */
    async run(sql, params = []) {
        this.ensureConnected();
        const converted = this._convertPlaceholders(sql);

        try {
            const result = await this.pool.query(converted, params);
            return {
                lastID:  result.rows.length > 0 ? (result.rows[0].id || null) : null,
                changes: result.rowCount || 0
            };
        } catch (err) {
            throw new Error(`Database run error: ${err.message}\nSQL: ${sql}`);
        }
    }

    /**
     * Execute a raw SQL string with no parameters.
     * Used for schema creation and multi-statement scripts.
     */
    async exec(sql) {
        this.ensureConnected();

        try {
            await this.pool.query(sql);
        } catch (err) {
            throw new Error(`Database exec error: ${err.message}\nSQL: ${sql}`);
        }
    }

    /**
     * Fetch a single row. Returns the row object or undefined.
     */
    async get(sql, params = []) {
        this.ensureConnected();
        const converted = this._convertPlaceholders(sql);

        try {
            const result = await this.pool.query(converted, params);
            return result.rows[0];
        } catch (err) {
            throw new Error(`Database get error: ${err.message}\nSQL: ${sql}`);
        }
    }

    /**
     * Fetch all matching rows. Returns an array (empty if none).
     */
    async all(sql, params = []) {
        this.ensureConnected();
        const converted = this._convertPlaceholders(sql);

        try {
            const result = await this.pool.query(converted, params);
            return result.rows || [];
        } catch (err) {
            throw new Error(`Database all error: ${err.message}\nSQL: ${sql}`);
        }
    }

    // ========================================================================
    // TRANSACTION SUPPORT
    // ========================================================================

    /**
     * Execute a callback inside a transaction.
     * Automatically commits on success, rolls back on error.
     *
     * Usage:
     *   await db.transaction(async (tx) => {
     *       await tx.run('INSERT INTO ...', [...]);
     *       await tx.run('UPDATE ...', [...]);
     *   });
     */
    async transaction(callback) {
        this.ensureConnected();
        const client = await this.pool.connect();

        try {
            await client.query('BEGIN');

            const tx = {
                run:  async (sql, params = []) => {
                    const converted = this._convertPlaceholders(sql);
                    const result    = await client.query(converted, params);
                    return { lastID: result.rows[0]?.id || null, changes: result.rowCount || 0 };
                },
                get:  async (sql, params = []) => {
                    const converted = this._convertPlaceholders(sql);
                    const result    = await client.query(converted, params);
                    return result.rows[0];
                },
                all:  async (sql, params = []) => {
                    const converted = this._convertPlaceholders(sql);
                    const result    = await client.query(converted, params);
                    return result.rows || [];
                },
                exec: async (sql) => {
                    await client.query(sql);
                }
            };

            const result = await callback(tx);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            // ⚠ THE ROLLBACK MUST NOT REPLACE THE DIAGNOSIS. Unguarded, it threw
            // in exactly the case that matters most — the connection died, which
            // is what caused the original error — and the caller was handed
            // "Connection terminated" instead of the failure that started it.
            // The server has already lost the transaction either way; what it
            // must not also lose is why.
            try { await client.query('ROLLBACK'); }
            catch (rollback_error) {
                log(this.app, 'WARN', 'Database',
                    `ROLLBACK failed after a transaction error: ${rollback_error.message}`);
            }
            throw error;
        } finally {
            client.release();
        }
    }

    // ========================================================================
    // HELPER METHODS
    // ========================================================================

    async insert(table, data) {
        const columns      = Object.keys(data);
        const values       = Object.values(data);
        const placeholders = columns.map((_, i) => `$${i + 1}`).join(', ');
        const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`;
        return this.run(sql, values);
    }

    async update(table, data, where, whereParams = []) {
        const columns   = Object.keys(data);
        const values    = Object.values(data);
        const setClause = columns.map((col, i) => `${col} = $${i + 1}`).join(', ');
        const offset    = columns.length;

        // Re-number the WHERE placeholders to continue from where SET left off
        let whereIndex  = offset;
        const whereSql  = where.replace(/\?/g, () => `$${++whereIndex}`);

        const sql = `UPDATE ${table} SET ${setClause} WHERE ${whereSql}`;
        return this.run(sql, [...values, ...whereParams]);
    }

    async delete(table, where, whereParams = []) {
        return this.run(`DELETE FROM ${table} WHERE ${where}`, whereParams);
    }

    async getById(table, idColumn, id) {
        return this.get(`SELECT * FROM ${table} WHERE ${idColumn} = $1`, [id]);
    }

    async count(table, where = null, whereParams = []) {
        let sql = `SELECT COUNT(*) as count FROM ${table}`;
        if (where) sql += ` WHERE ${where}`;
        const result = await this.get(sql, whereParams);
        return result ? parseInt(result.count, 10) : 0;
    }

    async tableExists(table) {
        const result = await this.get(
            `SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = $1`,
            [table]
        );
        return !!result;
    }

    /**
     * Every column in the schema that stores a cid — named "cid" or "*_cid".
     * Mirror of the SQLite adapter's listCidColumns (same contract). Read by the
     * CidReferences coverage audit. The underscore in "_cid" is escaped so it is
     * matched literally rather than as a LIKE single-character wildcard.
     */
    /**
     * Mirror of the SQLite adapter's listColumns (same contract) — every
     * { table, column } pair in the schema. Both coverage audits filter this in
     * JS, so the dialect difference is solved once rather than per audit.
     */
    async listColumns() {
        const rows = await this.all(
            `SELECT table_name AS tbl, column_name AS col
               FROM information_schema.columns
              WHERE table_schema = 'public'
              ORDER BY table_name, column_name`
        );
        return rows.map(r => ({ table: r.tbl, column: r.col }));
    }

    async listCidColumns() {
        const columns = await this.listColumns();
        return columns.filter(c => c.column === 'cid' || c.column.endsWith('_cid'));
    }

    // ========================================================================
    // DIALECT HELPERS
    // ========================================================================
    // Time-bucketing differs between databases, so it lives in the adapter.
    // bucketExpr returns a SQL expression that truncates `column` (an ISO-8601
    // UTC string) to `unit` and re-formats it as an ISO-8601 UTC label, e.g.
    // '2026-06-22T14:00:00Z'. `unit` is whitelisted here; `column` is a trusted
    // identifier supplied by the caller (never user input).

    bucketExpr(unit, column) {
        if (!Database.BUCKET_UNITS.includes(unit)) {
            throw new Error(`bucketExpr: unsupported unit "${unit}"`);
        }
        const fmt = unit === 'hour' ? 'YYYY-MM-DD"T"HH24:00:00"Z"'
                                    : 'YYYY-MM-DD"T"00:00:00"Z"';
        // Truncate in UTC (AT TIME ZONE 'UTC' yields a UTC wall-clock timestamp
        // BEFORE date_trunc), so buckets match the UTC-stored data and the
        // SQLite adapter regardless of the server's session timezone.
        return `to_char(date_trunc('${unit}', (${column})::timestamptz AT TIME ZONE 'UTC'), '${fmt}')`;
    }
}

Database.BUCKET_UNITS = ['hour', 'day', 'week', 'month', 'year'];