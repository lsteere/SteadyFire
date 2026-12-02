// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DATABASE ADAPTER — SQLite (node:sqlite, built-in)
// ============================================================================
// Async interface — drop-in peer of the PostgreSQL adapter. Implements the same
// public API: connect, close, run, get, all, exec, transaction, insert, update,
// delete, getById, count, tableExists, bucketExpr.
//
// Backed by node:sqlite (DatabaseSync), which is SYNCHRONOUS — no third-party
// dependency, no native build. The public methods stay async so the rest of the
// codebase keeps awaiting them unchanged.
//
// Concurrency: the driver is synchronous and single-connection, so each query
// runs to completion when called. The only interleaving risk is across the
// `await` points inside transaction(). A tiny write-serialization chain
// (_serialize) keeps run/exec/transaction mutually exclusive so a transaction
// stays atomic; reads (get/all) bypass it. This replaces the old write queue.
//
// node:sqlite is flagged experimental and emits an ExperimentalWarning the first
// time it loads. The adapter is dynamically imported only when db.type=sqlite,
// so PostgreSQL deployments never watch it. Suppress in production with
// `node --disable-warning=ExperimentalWarning` or NODE_NO_WARNINGS=1.
// ============================================================================

import { DatabaseSync }        from 'node:sqlite';
import { promises as fsp, existsSync, chmodSync } from 'fs';
import path                    from 'path';
import { log }          from '../../../shared/Utils.js';
import { SqlAdapter }   from './SqlAdapter.js';

export class Database extends SqlAdapter {
    constructor(app, config = {}) {
        super();
        this.app = app;
        this.config = {
            path: config.path || './data/auto.db',
            ...config
        };
        this.database  = null;
        this.connected = false;

        // Serializes writes (run/exec/transaction) so transactions stay atomic.
        this._writeChain = Promise.resolve();
    }

    // Dialect tag used by the migration runner to pick dialect-specific files.
    get dialect() { return 'sqlite'; }

    // ========================================================================
    // CONNECTION
    // ========================================================================

    async connect() {
        if (this.connected) {
            throw new Error('Database already connected');
        }

        try {
            // Foreign key enforcement is ON by default in node:sqlite.
            this.database  = new DatabaseSync(this.config.path);
            this.connected = true;
            this._makePrivate();
            this._applyPragmas();
            log(this.app, 'INFO', 'Database', `Connected to SQLite: ${this.config.path}`);
            return this;
        } catch (err) {
            this.database = null;
            throw new Error(`Failed to connect to SQLite: ${err.message}`);
        }
    }

    /**
     * The file holds password hashes and everyone's notes, so no other account
     * on the machine may read it. Before the pragmas: SQLite gives -wal and -shm
     * the database's own mode.
     */
    _makePrivate() {
        try {
            chmodSync(this.config.path, 0o600);
        } catch (err) {
            log(this.app, 'WARN', 'Database', `Could not make the database private: ${err.message}`);
        }
    }

    _applyPragmas() {
        // WAL: concurrent readers alongside the single writer. FK: belt-and-braces
        // (already default-on) so cascades/restrictions are enforced.
        try {
            this.database.exec('PRAGMA journal_mode = WAL');
        } catch (err) {
            log(this.app, 'WARN', 'Database', `WAL enable failed (this is okay): ${err.message}`);
        }
        try {
            this.database.exec('PRAGMA foreign_keys = ON');
        } catch (err) {
            log(this.app, 'WARN', 'Database', `Failed to enable foreign keys: ${err.message}`);
        }
    }

    /**
     * ★ REFUSE, THEN DRAIN, THEN CLOSE — the order is the fix.
     *
     * close() used to shut the handle at once, but a write is not done when
     * run() returns: it waits its turn on _writeChain. Anything queued a moment
     * earlier — the "Shutdown complete" line Server.shutdown logs right before
     * calling this, every time — then ran against a null handle and was lost
     * (80 shutdowns, never once stored). And the "connection closed" line below
     * tried to write itself to the database it had just closed: the
     * "LOG WRITE FAILED: Database not connected" at the end of every shutdown.
     *
     * So `connected` drops FIRST: new work is refused, and log() stops writing
     * (it asks isConnected()). Then what was already queued lands. A write
     * cannot be queued after the flag drops, since run/exec/transaction check
     * it, and a transaction already running finishes through its own handle.
     */
    async close() {
        if (!this.connected) return;
        this.connected = false;
        await this._writeChain;
        this.database.close();
        this.database = null;
        log(this.app, 'INFO', 'Database', 'SQLite connection closed');
    }

    isConnected() {
        return this.connected && this.database !== null;
    }

    ensureConnected() {
        if (!this.connected || !this.database) {
            throw new Error('Database not connected. Call connect() first.');
        }
    }

    // ========================================================================
    // WRITE SERIALIZATION
    // ========================================================================
    // Chain write operations so a transaction's interleaved awaits can't admit
    // another writer mid-transaction. One failure never breaks the chain.

    _serialize(fn) {
        const result = this._writeChain.then(fn, fn);
        this._writeChain = result.then(() => {}, () => {});
        return result;
    }

    // ========================================================================
    // PARAMETER BINDING — SqlAdapter._bind, plus what node:sqlite alone needs
    // ========================================================================
    // A whole number binds as a bigint. node:sqlite binds every JS number as a
    // REAL, and a TEXT column stores a REAL as text, so a node_id of 39 was
    // stored as '39.0' and matched neither its own cid nor a string '39'.

    _bindValue(v) {
        const bound = super._bindValue(v);
        return Number.isSafeInteger(bound) ? BigInt(bound) : bound;
    }

    // ========================================================================
    // RAW OPERATIONS (synchronous, no serialization)
    // ========================================================================

    _runRaw(sql, params = []) {
        try {
            const r = this.database.prepare(sql).run(...this._bind(params));
            return {
                lastID:  r.lastInsertRowid != null ? Number(r.lastInsertRowid) : null,
                changes: Number(r.changes) || 0
            };
        } catch (err) {
            throw new Error(`Database run error: ${err.message}\nSQL: ${sql}`);
        }
    }

    _getRaw(sql, params = []) {
        try {
            return this.database.prepare(sql).get(...this._bind(params));
        } catch (err) {
            throw new Error(`Database get error: ${err.message}\nSQL: ${sql}`);
        }
    }

    _allRaw(sql, params = []) {
        try {
            return this.database.prepare(sql).all(...this._bind(params)) || [];
        } catch (err) {
            throw new Error(`Database all error: ${err.message}\nSQL: ${sql}`);
        }
    }

    _execRaw(sql) {
        try {
            this.database.exec(sql);
        } catch (err) {
            throw new Error(`Database exec error: ${err.message}\nSQL: ${sql}`);
        }
    }

    // ========================================================================
    // CORE OPERATIONS (public, async)
    // ========================================================================

    async run(sql, params = []) {
        this.ensureConnected();
        return this._serialize(() => this._runRaw(sql, params));
    }

    async exec(sql) {
        this.ensureConnected();
        return this._serialize(() => this._execRaw(sql));
    }

    async get(sql, params = []) {
        this.ensureConnected();
        return this._getRaw(sql, params);   // reads bypass the write chain
    }

    async all(sql, params = []) {
        this.ensureConnected();
        return this._allRaw(sql, params);   // reads bypass the write chain
    }

    // ========================================================================
    // BACKUP
    // ========================================================================

    get can_snapshot() {
        return true;
    }

    /**
     * A consistent copy of the database for a bootable backup. See
     * SqlAdapter.snapshotTo.
     *
     * VACUUM INTO reads one transaction's view of the database, so it is
     * consistent under WAL while the server keeps writing; copying the file is
     * not. The snapshot is then opened on its own and integrity-checked, so a
     * bad copy fails here rather than being put on the backup disk.
     */
    async snapshotTo(snapshot_path) {
        this.ensureConnected();
        // VACUUM INTO refuses to overwrite, and a leftover from a failed run
        // must not be mistaken for tonight's.
        await fsp.rm(snapshot_path, { force: true });
        this.database.prepare('VACUUM INTO ?').run(snapshot_path);

        const Check = new DatabaseSync(snapshot_path, { readOnly: true });
        let verdict;
        try {
            verdict = Check.prepare('PRAGMA integrity_check').get()?.integrity_check;
        } finally {
            Check.close();
        }
        if (verdict !== 'ok') {
            await fsp.rm(snapshot_path, { force: true });
            const err = new Error(`Database snapshot failed its integrity check: ${verdict}`);
            err.code  = 'BACKUP_SNAPSHOT_BAD';
            throw err;
        }
        return { snapshot: snapshot_path, source: path.resolve(this.config.path) };
    }

    // ========================================================================
    // NIGHTLY UPKEEP — see SqlAdapter. Each of these runs on the one
    // synchronous connection, so the whole server waits for it: Maintenance
    // asks for them only in the nightly upkeep, never in the day.
    // ========================================================================

    get can_compact() {
        return true;
    }

    // Pages, not the file's length: a deleted row leaves its page on the free
    // list, inside the file, until a VACUUM gives it back.
    async spaceReport() {
        this.ensureConnected();
        const pragma = (name) => Object.values(this.database.prepare(`PRAGMA ${name}`).get())[0];
        const page   = Number(pragma('page_size'));
        return {
            size_bytes: page * Number(pragma('page_count')),
            free_bytes: page * Number(pragma('freelist_count')),
        };
    }

    // quick_check, not integrity_check: the same page and row checks without
    // matching every index entry to its row, at a fraction of the time — the
    // server is stopped while it runs.
    async checkIntegrity() {
        this.ensureConnected();
        const Rows_ = this.database.prepare('PRAGMA quick_check').all();
        const lines = Rows_.map(Row => Object.values(Row)[0]);
        const ok    = lines.length === 1 && lines[0] === 'ok';
        return { ok, detail: ok ? null : lines.slice(0, 3).join('; ') };
    }

    /**
     * VACUUM, then empty the WAL it was written through. Queued behind any
     * write in progress (it cannot run inside a transaction), and refused with
     * COMPACT_NO_ROOM when the disk cannot hold what it writes on the way.
     */
    async compact() {
        this.ensureConnected();
        return this._serialize(async () => {
            const { size_bytes } = await this.spaceReport();
            await this._requireRoomToCompact(size_bytes);
            this._execRaw('VACUUM');
            this._execRaw('PRAGMA wal_checkpoint(TRUNCATE)');
        });
    }

    async optimize() {
        this.ensureConnected();
        this.database.exec('PRAGMA optimize');
    }

    // VACUUM writes the whole database twice on its way: a temporary copy in
    // SQLite's temp directory, and every rewritten page into the WAL beside the
    // database. Each needs up to the database's size free, on whichever
    // filesystem it lands on, with a tenth to spare.
    async _requireRoomToCompact(size_bytes) {
        const Dirs_ = [path.dirname(path.resolve(this.config.path)), Database._tempDir()];
        const Need_ = new Map();   // filesystem (st_dev) → { dir, bytes }
        for (const dir of Dirs_) {
            const dev = (await fsp.stat(dir)).dev;
            const Entry_ = Need_.get(dev) ?? { dir, bytes: 0 };
            Entry_.bytes += size_bytes;
            Need_.set(dev, Entry_);
        }
        for (const { dir, bytes } of Need_.values()) {
            const Fs_  = await fsp.statfs(dir);
            const free = Number(Fs_.bavail) * Number(Fs_.bsize);
            if (free < bytes * 1.1) {
                const err = new Error(`Not enough free disk space to compact the database (${dir} has ${Math.round(free / 1048576)} MB, it needs about ${Math.round(bytes * 1.1 / 1048576)} MB)`);
                err.code  = 'COMPACT_NO_ROOM';
                throw err;
            }
        }
    }

    // Where SQLite puts a temporary database on Unix: the first of these that
    // exists, in its own order (os_unix.c unixTempFileDir).
    static _tempDir() {
        const Candidates_ = [process.env.SQLITE_TMPDIR, process.env.TMPDIR, '/var/tmp', '/usr/tmp', '/tmp', '.'];
        return Candidates_.find(dir => dir && existsSync(dir)) ?? '.';
    }

    // ========================================================================
    // TRANSACTION SUPPORT
    // ========================================================================

    async transaction(callback) {
        this.ensureConnected();
        return this._serialize(async () => {
            this._execRaw('BEGIN');
            try {
                const tx = {
                    run:  (sql, params = []) => this._runRaw(sql, params),
                    get:  (sql, params = []) => this._getRaw(sql, params),
                    all:  (sql, params = []) => this._allRaw(sql, params),
                    exec: (sql)              => this._execRaw(sql)
                };
                const result = await callback(tx);
                this._execRaw('COMMIT');
                return result;
            } catch (error) {
                try { this._execRaw('ROLLBACK'); } catch { /* already failed */ }
                throw error;
            }
        });
    }

    // ========================================================================
    // DIALECT-SPECIFIC INTROSPECTION
    // ========================================================================
    // insert / update / delete / getById / count / listCidColumns are
    // SqlAdapter's — none of them has any SQLite in it. What is left here is
    // what sqlite_master and PRAGMA answer and information_schema does not.

    async tableExists(table) {
        const result = await this.get(
            `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [table]
        );
        return !!result;
    }

    /**
     * Every { table, column } pair in the schema.
     *
     * The one enumerator both coverage audits are built on — CID_REFERENCES
     * looks for cid columns, DISABLEABLE for `enabled` ones. They filter in JS
     * rather than each getting a bespoke query, because the hard part is the
     * dialect difference (PRAGMA here, information_schema on Postgres) and that
     * is worth solving once.
     */
    async listColumns() {
        const tables = await this.all(
            `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
        );

        const columns = [];
        for (const { name } of tables) {
            // Table names come from sqlite_master, so they are trusted identifiers;
            // PRAGMA cannot take a bound parameter anyway.
            const info = await this.all(`PRAGMA table_info(${name})`);
            for (const column of info) {
                columns.push({ table: name, column: column.name });
            }
        }
        return columns;
    }

    // ========================================================================
    // DIALECT HELPERS
    // ========================================================================
    // Mirror of the Postgres adapter's bucketExpr (same contract). Stored
    // timestamps are ISO-8601 UTC text, so hour/day/month/year buckets are pure
    // string truncation — no date parsing, immune to SQLite version differences
    // in 'Z'/'T' handling. Only `week` needs real calendar math, done on the
    // clean date portion (substr 1..10) which SQLite always parses. `unit` is
    // whitelisted; `column` is a trusted identifier from the caller.

    bucketExpr(unit, column) {
        const c = column;
        switch (unit) {
            case 'hour':  return `(substr(${c}, 1, 13) || ':00:00Z')`;
            case 'day':   return `(substr(${c}, 1, 10) || 'T00:00:00Z')`;
            case 'week':  return `(strftime('%Y-%m-%d', substr(${c}, 1, 10), '-6 days', 'weekday 1') || 'T00:00:00Z')`;
            case 'month': return `(substr(${c}, 1, 7)  || '-01T00:00:00Z')`;
            case 'year':  return `(substr(${c}, 1, 4)  || '-01-01T00:00:00Z')`;
            default: throw new Error(`bucketExpr: unsupported unit "${unit}"`);
        }
    }
}
