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

import pg             from 'pg';
import { log }        from '../../../shared/Utils.js';
import { SqlAdapter } from './SqlAdapter.js';

const { Pool } = pg;

// ============================================================================
// RESULT TYPES — a number reads back as a number, as it does on SQLite
// ============================================================================
// pg returns int8 and numeric as TEXT, because neither always fits a JS
// number. That is every COUNT(*), every SUM of an integer, every AVG of one,
// and every bigint column — and node:sqlite returns all of them as numbers.
// Code written against SQLite then reads "0" where it expects 0: `!row.n` is
// false, `n === 0` is false, `typeof n === 'number'` is false. Nothing throws;
// the answer is just wrong.
//
// So the adapter keeps the contract instead of every caller wrapping Number():
// a value that a JS number holds EXACTLY reads back as one. An int8 past 2^53
// stays its decimal text — the same rule MatterValues.js applies to a bigint —
// because rounding an identifier is worse than handing back a string.
//
// Scoped to this pool (Pool `types`), not set on pg.types globally, so nothing
// else in the process that loads pg is changed by it.
const _EXACT_NUMBER_OIDS = new Set([pg.types.builtins.INT8, pg.types.builtins.NUMERIC]);

function _toNumber(text) {
    const n = Number(text);
    return Number.isInteger(n) && !Number.isSafeInteger(n) ? text : n;
}

const _TYPES = {
    getTypeParser(oid, format) {
        if (format !== 'binary' && _EXACT_NUMBER_OIDS.has(oid)) return _toNumber;
        return pg.types.getTypeParser(oid, format);
    },
};

// What run / get / all each take off a pg result — one definition for the pool
// and for a transaction's client, so the two cannot answer differently.
const _SHAPE = {
    run: result => ({ lastID: result.rows[0]?.id ?? null, changes: result.rowCount || 0 }),
    get: result => result.rows[0],
    all: result => result.rows || [],
};

export class Database extends SqlAdapter {
    constructor(app, config = {}) {
        super();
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

    // Its size only. Free space is autovacuum's to give back, and the server
    // checks its own consistency, so the other nightly upkeep calls keep
    // SqlAdapter's answers.
    async spaceReport() {
        const Row = await this.get('SELECT pg_database_size(current_database()) AS size');
        return { size_bytes: Number(Row?.size ?? 0), free_bytes: null };
    }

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
            database: this.config.database,
            types:    _TYPES,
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

        // Refuse new work before draining, as SQLite.close() does and for the
        // same reason: log() stops writing once isConnected() is false, so the
        // line below is not written into the pool it reports as closed.
        // pool.end() waits for the clients still out.
        this.connected = false;
        await this.pool.end();
        this.pool      = null;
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
     * One parameterised query, three ways of reading the answer.
     *
     * run/get/all differ only in what they pull off the result (_SHAPE) —
     * everything before that (`?` → $1 conversion, binding, and an error that
     * names the operation AND the original SQL) is here once, for the pool and
     * for a transaction's client alike.
     *
     * ⚠ THE SQL IN THE ERROR IS THE PRE-CONVERSION STRING, deliberately: that is
     * the one the caller wrote and can search for. Reporting the $1 form sends
     * whoever is reading the log looking for a statement that appears nowhere in
     * the codebase.
     *
     * @param {pg.Pool|pg.PoolClient} on  where the query runs
     * @param {'run'|'get'|'all'}     label
     * @param {string}                sql     with `?` placeholders, as everywhere else here
     * @param {Array}                 params
     */
    async _query(on, label, sql, params) {
        try {
            return _SHAPE[label](await on.query(this._convertPlaceholders(sql), this._bind(params)));
        } catch (err) {
            throw new Error(`Database ${label} error: ${err.message}\nSQL: ${sql}`);
        }
    }

    /**
     * Execute a write operation (INSERT, UPDATE, DELETE).
     * Returns { lastID, changes } to match the SQLite adapter interface.
     * For INSERT ... RETURNING id, lastID will be populated.
     */
    async run(sql, params = []) {
        this.ensureConnected();
        return this._query(this.pool, 'run', sql, params);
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
        return this._query(this.pool, 'get', sql, params);
    }

    /**
     * Fetch all matching rows. Returns an array (empty if none).
     */
    async all(sql, params = []) {
        this.ensureConnected();
        return this._query(this.pool, 'all', sql, params);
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

        // ★ ONE QUERY AT A TIME ON THE CLIENT. A transaction is one connection,
        // and pg deprecates (and pg@9 removes) starting a query on a client that
        // is still running one — which is exactly what a caller does when it
        // reads three tables through Promise.all (deriveWatchDangling). On SQLite
        // that is harmless, because its transaction runs synchronously, so the
        // order is kept here rather than asked of every caller. A failed query
        // rejects its own caller; it never stops the chain.
        let chain = Promise.resolve();
        const inOrder = (fn) => {
            const step = chain.then(fn);
            chain = step.catch(() => {});
            return step;
        };

        try {
            await client.query('BEGIN');

            const tx = {
                run:  (sql, params = []) => inOrder(() => this._query(client, 'run', sql, params)),
                get:  (sql, params = []) => inOrder(() => this._query(client, 'get', sql, params)),
                all:  (sql, params = []) => inOrder(() => this._query(client, 'all', sql, params)),
                exec: (sql)              => inOrder(async () => { await client.query(sql); }),
            };

            const result = await callback(tx);
            await chain;   // a query the callback started but did not await
            await client.query('COMMIT');
            return result;
        } catch (error) {
            // ⚠ THE ROLLBACK MUST NOT REPLACE THE DIAGNOSIS. Unguarded, it threw
            // in exactly the case that matters most — the connection died, which
            // is what caused the original error — and the caller was handed
            // "Connection terminated" instead of the failure that started it.
            // The server has already lost the transaction either way; what it
            // must not also lose is why.
            await chain;   // never rejects: let a straggler finish before ROLLBACK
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
    // DIALECT-SPECIFIC INTROSPECTION
    // ========================================================================
    // insert / update / delete / getById / count / listCidColumns are
    // SqlAdapter's. They used to be here too, spelling $1, $2, $3 by hand —
    // including update(), which numbered its SET placeholders and then
    // RE-NUMBERED the caller's WHERE clause to continue the sequence, arriving
    // at exactly the string plain `?` produces for free: run() and get() above
    // already pass every statement through _convertPlaceholders.

    async tableExists(table) {
        const result = await this.get(
            `SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = $1`,
            [table]
        );
        return !!result;
    }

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