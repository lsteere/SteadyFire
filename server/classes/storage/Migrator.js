// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SCHEMA MIGRATION RUNNER
// ============================================================================
// Replaces the old ritual of hand-running SQL files with ordered, versioned,
// auto-applied migrations. Runs once at startup (Server.initializeDatabase),
// right after the DB connects and before anything else touches a table.
//
// Written ONCE against the shared adapter API (exec/run/all/transaction/
// tableExists) — both the SQLite and PostgreSQL adapters implement it and both
// do transactional DDL, so the runner never needs to know which is active for
// the mechanics. The only dialect awareness is file SELECTION (db.dialect).
//
// Migration files live in server/data/migrations/ and are named:
//     NNNN_description.sql               generic — runs on every dialect
//     NNNN_description.sqlite.sql        SQLite-only override for that version
//     NNNN_description.postgres.sql      PostgreSQL-only override for that version
// For a given version the runner prefers the file matching db.dialect and falls
// back to the generic one. The baseline (0001) is per-dialect; incremental
// migrations are normally a single generic file.
//
// Guarantees:
//   - Ordered by the numeric NNNN prefix; each applies inside a transaction and
//     records its schema_migrations row in that SAME transaction (all-or-nothing).
//   - Fail-fast: a failed migration throws, so the server refuses to start
//     rather than serve a half-migrated database.
//   - Forward-only: no down scripts. For SQLite the pre-migration file copy IS
//     the rollback.
//   - Checksum drift on an already-applied migration is a hard error (catches an
//     applied file being edited after the fact).
//   - Adopt-at-head: a pre-existing (pre-migration-system) database is stamped
//     as already at head instead of re-running SQL against populated tables.
// ============================================================================

import fs      from 'fs';
import path    from 'path';
import crypto  from 'crypto';
import { fileURLToPath } from 'url';
import { log } from '../../../shared/Utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// storage -> classes -> server, then data/migrations
const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'data', 'migrations');

// A well-known application table. Its presence in a database with no
// schema_migrations table means the DB predates the migration system.
const SENTINEL_TABLE = 'node';

// How many pre-migration SQLite backups to retain (newest kept, older pruned).
const BACKUP_KEEP = 3;

export class Migrator {
    constructor(app, db, options = {}) {
        this.app = app;
        this.db  = db;
        this.dir = options.dir || DEFAULT_MIGRATIONS_DIR;
        // The app (server) version applying these migrations — stamped on each
        // ledger row for traceability ("which release introduced schema vN").
        this.appVersion = options.appVersion ?? null;
        // The schema head after migrate() runs (0 = empty). Read by server-info.
        this.schemaVersion = 0;
    }

    // ========================================================================
    // PUBLIC
    // ========================================================================

    async migrate() {
        await this._runMigrations();
        this.schemaVersion = await this._head();
        return this.schemaVersion;
    }

    async _runMigrations() {
        await this._ensureMigrationsTable();

        const files   = this._discoverMigrations();
        const applied = await this._loadApplied();

        // First contact with a database that predates the migration system.
        // By construction its schema is at the head of whatever we backfilled,
        // so stamp every discovered migration as applied WITHOUT running any SQL
        // (re-running CREATE/ALTER against populated tables would fail).
        if (applied.size === 0 && files.length > 0 && await this.db.tableExists(SENTINEL_TABLE)) {
            log(this.app, 'INFO', 'Migrator',
                `Existing pre-migration database detected — adopting ${files.length} migration(s) as baseline (no SQL executed)`);
            for (const m of files) await this._record(m);
            return;
        }

        this._verifyChecksums(applied, files);

        // Downgrade protection: if the database has been migrated by a newer build
        // than this one ships, its schema head exceeds our highest migration.
        // Running would risk operating against a schema this code doesn't know, so
        // fail fast rather than corrupt data.
        const maxApplied   = applied.size ? Math.max(...applied.keys()) : 0;
        const maxAvailable = files.length ? files[files.length - 1].version : 0;
        if (maxApplied > maxAvailable) {
            throw new Error(
                `Database schema is at v${maxApplied} but this build only ships migrations up to v${maxAvailable}. ` +
                `The server is older than the database (a downgrade) — update the server to continue.`);
        }

        const pending = files.filter(m => !applied.has(m.version));
        if (pending.length === 0) {
            log(this.app, 'INFO', 'Migrator', `Schema up to date (${applied.size} migration(s) applied)`);
            return;
        }

        await this._backupIfSqlite(pending);

        for (const m of pending) await this._apply(m);

        const head = pending[pending.length - 1].version;
        log(this.app, 'INFO', 'Migrator', `Applied ${pending.length} migration(s); schema now at v${head}`);
    }

    // Highest applied migration version (0 when none).
    async _head() {
        const row = await this.db.get('SELECT MAX(version) AS v FROM schema_migrations');
        return row?.v ?? 0;
    }

    // ========================================================================
    // DISCOVERY
    // ========================================================================
    // Group files by version, resolve one file per version for this dialect.

    _discoverMigrations() {
        if (!fs.existsSync(this.dir)) return [];

        const dialect   = this.db.dialect;
        const byVersion = new Map();   // version -> { version, name, generic?, sqlite?, postgres? }

        for (const fname of fs.readdirSync(this.dir)) {
            const m = fname.match(/^(\d+)_(.+?)(?:\.(sqlite|postgres))?\.sql$/);
            if (!m) continue;

            const version = parseInt(m[1], 10);
            const variant = m[3] || 'generic';
            const entry   = byVersion.get(version) || { version, name: m[2] };
            entry[variant] = fname;
            byVersion.set(version, entry);
        }

        const resolved = [];
        for (const entry of [...byVersion.values()].sort((a, b) => a.version - b.version)) {
            const fname = entry[dialect] || entry.generic;
            if (!fname) {
                // Only the other dialect's override exists — not applicable here.
                log(this.app, 'DEBUG', 'Migrator',
                    `Skipping v${entry.version} (${entry.name}) — no ${dialect} or generic variant`);
                continue;
            }
            const sql      = fs.readFileSync(path.join(this.dir, fname), 'utf8');
            const checksum = crypto.createHash('sha256').update(sql).digest('hex');
            resolved.push({ version: entry.version, name: entry.name, file: fname, sql, checksum });
        }
        return resolved;
    }

    // ========================================================================
    // STATE
    // ========================================================================

    async _ensureMigrationsTable() {
        // CREATE TABLE IF NOT EXISTS + these types are neutral across both adapters.
        await this.db.exec(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version     integer PRIMARY KEY,
                name        text NOT NULL,
                checksum    text NOT NULL,
                applied_at  text NOT NULL,
                app_version text
            )
        `);
        // Self-heal ledgers created before versioning: add app_version if absent.
        // Dialect-neutral — the SELECT throws on both adapters when the column is
        // missing, and ALTER TABLE ADD COLUMN is portable.
        try {
            await this.db.get('SELECT app_version FROM schema_migrations LIMIT 1');
        } catch {
            await this.db.exec('ALTER TABLE schema_migrations ADD COLUMN app_version text');
        }
    }

    async _loadApplied() {
        const rows = await this.db.all('SELECT version, name, checksum FROM schema_migrations');
        return new Map(rows.map(r => [Number(r.version), r]));
    }

    _verifyChecksums(applied, files) {
        for (const m of files) {
            const row = applied.get(m.version);
            if (row && row.checksum !== m.checksum) {
                throw new Error(
                    `Migration v${m.version} (${m.file}) was modified after it was applied ` +
                    `(checksum mismatch). Applied migrations are immutable — add a new migration instead.`);
            }
        }
    }

    // ========================================================================
    // APPLY
    // ========================================================================

    async _apply(m) {
        await this.db.transaction(async (tx) => {
            await tx.exec(m.sql);
            await tx.run(
                'INSERT INTO schema_migrations (version, name, checksum, applied_at, app_version) VALUES (?, ?, ?, ?, ?)',
                [m.version, m.name, m.checksum, new Date().toISOString(), this.appVersion]);
        });
        log(this.app, 'INFO', 'Migrator', `Applied v${m.version} — ${m.name}`);
    }

    // Record a migration as applied without executing its SQL (adopt-at-head).
    async _record(m) {
        await this.db.run(
            'INSERT INTO schema_migrations (version, name, checksum, applied_at, app_version) VALUES (?, ?, ?, ?, ?)',
            [m.version, m.name, m.checksum, new Date().toISOString(), this.appVersion]);
    }

    // ========================================================================
    // BACKUP (SQLite only — the DB is a single file, so a copy is the rollback)
    // ========================================================================

    async _backupIfSqlite(pending) {
        if (this.db.dialect !== 'sqlite') return;   // Postgres backups are ops' job (pg_dump)

        const dbPath = this.db.config?.path;
        if (!dbPath || !fs.existsSync(dbPath)) return;

        // Fold the WAL back into the main file so the copy is a complete snapshot.
        try {
            await this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch (err) {
            log(this.app, 'WARN', 'Migrator', `WAL checkpoint before backup failed (continuing): ${err.message}`);
        }

        const head  = pending[pending.length - 1].version;
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const bak   = `${dbPath}.bak-v${head}-${stamp}`;
        fs.copyFileSync(dbPath, bak);
        log(this.app, 'INFO', 'Migrator', `Backed up database before migrating: ${path.basename(bak)}`);

        this._pruneBackups(dbPath);
    }

    // Retain only the newest BACKUP_KEEP pre-migration backups; delete the rest
    // so they don't accumulate on disk over many migrations.
    _pruneBackups(dbPath) {
        const dir    = path.dirname(dbPath);
        const prefix = `${path.basename(dbPath)}.bak-v`;
        let allFiles;
        try {
            allFiles = fs.readdirSync(dir).filter(f => f.startsWith(prefix));
        } catch (err) {
            log(this.app, 'WARN', 'Migrator', `Could not list backups to prune: ${err.message}`);
            return;
        }

        // Group files by base name (strip -wal and -shm suffixes).
        // Each backup consists of main file + optional -wal + -shm files.
        const groups = new Map(); // base → [files...]
        for (const f of allFiles) {
            const base = f.replace(/-(wal|shm)$/, '');
            if (!groups.has(base)) groups.set(base, []);
            groups.get(base).push(f);
        }

        // Sort groups by mtime of the main (base) file, newest first.
        const sorted = Array.from(groups.entries())
            .map(([base, files]) => {
                const basePath = path.join(dir, base);
                try {
                    const mtime = fs.statSync(basePath).mtimeMs;
                    return { base, files, mtime };
                } catch {
                    // Main file missing but -wal/-shm exist; use their mtime as fallback
                    const fallback = files.find(f => fs.existsSync(path.join(dir, f)));
                    const mtime = fallback ? fs.statSync(path.join(dir, fallback)).mtimeMs : 0;
                    return { base, files, mtime };
                }
            })
            .sort((a, b) => b.mtime - a.mtime); // newest first

        // Prune all but the newest BACKUP_KEEP groups.
        for (const { base, files } of sorted.slice(BACKUP_KEEP)) {
            for (const f of files) {
                try {
                    fs.rmSync(path.join(dir, f));
                } catch (err) {
                    log(this.app, 'WARN', 'Migrator', `Could not prune ${f}: ${err.message}`);
                }
            }
            log(this.app, 'INFO', 'Migrator', `Pruned old backup: ${base} (+${files.length - 1} associated file(s))`);
        }
    }
}
