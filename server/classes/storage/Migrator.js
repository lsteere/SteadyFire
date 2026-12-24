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
// back to the generic one. The baseline is per-dialect; incremental migrations
// are normally a single generic file.
//
// Version numbers carry an EPOCH — see shared/SchemaVersion.js. The stream is
// consolidated periodically so the file count resets rather than growing
// forever; each consolidation opens a new epoch and v2001 displays as "v2.1".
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
//   - Consolidation: a file declaring "-- @supersedes N" rebuilds everything up
//     to v N in one shot. A database already past N records it WITHOUT running
//     it; a database short of N is told which release to install first.
// ============================================================================

import fs      from 'fs';
import path    from 'path';
import crypto  from 'crypto';
import { fileURLToPath } from 'url';
import { log } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { formatSchemaVersion, epochOf, EPOCH_FINAL_RELEASE } from '../../../shared/SchemaVersion.js';
import { auditCidCoverage, auditJsonCids } from './CidReferences.js';
import { auditDisableCoverage } from './Disableable.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Identity columns whose every row is one entity kind, paired with the prefix
// ENTITY declares for it — the input to auditEntityPrefixes().
//
// Deliberately excluded:
//   - Polymorphic columns (action.owner_cid, action.action_cid,
//     user_favorites.cid) — they legitimately hold several kinds at once.
//   - High-volume history (event_log, notification_log) — retired prefixes are
//     expected there, and scanning them at every boot buys nothing.
//   - session_token.token_id — it holds a digest of the token, not the cid
//     (Session.js).
const ENTITY_ID_COLUMNS = [
    ['cluster_group',  'cluster_group_cid', ENTITY.GROUP],
    ['curve',          'curve_cid',         ENTITY.CURVE],
    ['special_date',   'special_date_cid',  ENTITY.SPECIAL_DATE],
    ['kit',            'kit_cid',           ENTITY.KIT],
    ['location',       'location_id',       ENTITY.LOCATION],
    ['mode',           'mode_cid',          ENTITY.MODE],
    ['organizer_category', 'category_cid', ENTITY.CATEGORY],
    ['organizer_entry', 'entry_id',        ENTITY.ENTRY],
    ['organizer_item', 'item_id',          ENTITY.ITEM],
    ['routine',        'routine_cid',       ENTITY.ROUTINE],
    ['service_interlock', 'interlock_cid',  ENTITY.INTERLOCK],
    ['sound',          'sound_cid',         ENTITY.SOUND],
    ['timer',          'timer_cid',         ENTITY.TIMER],
    ['user_account',   'user_id',           ENTITY.USER],
    ['watch',          'watch_cid',         ENTITY.WATCH],
    ['watch_source',   'source_cid',        ENTITY.WATCH_SOURCE],
];

// storage -> classes -> server, then data/migrations
const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'data', 'migrations');

// A well-known application table. Its presence in a database with no
// schema_migrations table means the DB predates the migration system.
const SENTINEL_TABLE = 'node';

// Consolidation marker, written into a baseline/seed by consolidate-migrations:
//     -- @supersedes 33
// "this file reproduces everything up to and including v33". Anchored to a
// comment at the start of a line so it can never be matched inside seed data.
const SUPERSEDES_RE = /^--\s*@supersedes\s+(\d+)\s*$/m;

// How many pre-migration SQLite backups to retain (newest kept, older pruned).
const BACKUP_KEEP = 3;

// Do two files hold the same bytes? Read a piece at a time: a database is large.
function _sameBytes(a, b) {
    if (fs.statSync(a).size !== fs.statSync(b).size) return false;
    const piece  = 1024 * 1024;
    const from_a = Buffer.allocUnsafe(piece);
    const from_b = Buffer.allocUnsafe(piece);
    const fd_a   = fs.openSync(a, 'r');
    try {
        const fd_b = fs.openSync(b, 'r');
        try {
            for (;;) {
                const n = fs.readSync(fd_a, from_a, 0, piece, null);
                const m = fs.readSync(fd_b, from_b, 0, piece, null);
                if (n !== m || from_a.compare(from_b, 0, m, 0, n) !== 0) return false;
                if (n === 0) return true;
            }
        } finally { fs.closeSync(fd_b); }
    } finally { fs.closeSync(fd_a); }
}

/**
 * The migration stream as ONE ordered file per version, chosen for a dialect.
 *
 * ⚠ EXPORTED BECAUSE IT HAS A SECOND CALLER, and the second caller getting it
 * wrong is what put it here: the schema fixtures in test/ built their database
 * by exec'ing every *.sql in the directory, which is right up until any version
 * ships a dialect variant — then SQLite is handed PostgreSQL's file and the
 * suite fails on a syntax error in SQL it was never meant to run. "The live
 * schema, built the only way it is ever built" has to mean this function, or it
 * is just a comment.
 *
 * A version with only the OTHER dialect's override is skipped, not an error:
 * that is what "PostgreSQL-only variant" means. `onSkip(version, name, dialect)`
 * reports those; the runner logs them and the fixtures ignore them.
 *
 * @param {string} dir     migrations directory
 * @param {string} dialect 'sqlite' | 'postgres'
 * @param {(version: number, name: string, dialect: string) => void} [onSkip]
 * @returns {Array<{version: number, name: string, file: string}>} ascending by version
 */
export function resolveMigrationFiles(dir, dialect, onSkip = null) {
    const byVersion = new Map();   // version -> { version, name, generic?, sqlite?, postgres? }

    for (const fname of fs.readdirSync(dir)) {
        const m = fname.match(/^(\d+)_(.+?)(?:\.(sqlite|postgres))?\.sql$/);
        if (!m) continue;

        const version = parseInt(m[1], 10);
        const variant = m[3] || 'generic';
        const entry   = byVersion.get(version) || { version, name: m[2] };
        entry[variant] = fname;
        byVersion.set(version, entry);
    }

    const files = [];
    for (const entry of [...byVersion.values()].sort((a, b) => a.version - b.version)) {
        const file = entry[dialect] || entry.generic;
        if (!file) { onSkip?.(entry.version, entry.name, dialect); continue; }
        files.push({ version: entry.version, name: entry.name, file });
    }
    return files;
}

/**
 * resolveMigrationFiles() with each file read: its SQL, checksum and the
 * version it consolidates through ("-- @supersedes N"), or null. [] when the
 * directory does not exist.
 */
export function readMigrations(dir, dialect, onSkip = null) {
    if (!fs.existsSync(dir)) return [];

    return resolveMigrationFiles(dir, dialect, onSkip).map(({ version, name, file }) => {
        const sql        = fs.readFileSync(path.join(dir, file), 'utf8');
        const supersedes = SUPERSEDES_RE.exec(sql);
        return {
            version,
            name,
            file,
            sql,
            checksum:   crypto.createHash('sha256').update(sql).digest('hex'),
            supersedes: supersedes ? parseInt(supersedes[1], 10) : null,
        };
    });
}

/**
 * Why this migration set cannot be brought onto a database whose ledger holds
 * `appliedVersions` — or null when it can. Two refusals, both explained at
 * _planPending: a downgrade (the database is past everything shipped), and a
 * consolidation the database has not reached the far side of.
 *
 * ★ Exported for deploy/SchemaCheck.js, which asks it BEFORE update.sh stops
 * the running server — at boot, the answer arrives with the server already down.
 * One function, so the pre-check cannot pass a database the boot then refuses.
 *
 * `release` is the stepping stone to update to first (EPOCH_FINAL_RELEASE), or
 * null for a downgrade or an epoch with none on record, and `through` the
 * schema version it brings the database to. The message is read by whoever
 * runs the update, not by a developer: it names the release, not the epoch.
 * `why` is the message without what to do about it, for a caller that does it
 * (deploy/SchemaCheck.js takes the box through the stepping stone itself).
 *
 * @returns {?{ message: string, why: string, release: ?string, through: ?number }}
 */
export function upgradeRefusal(files, appliedVersions) {
    if (appliedVersions.length === 0) return null;   // fresh install, or adopted at boot

    const applied      = new Set(appliedVersions);
    const maxApplied   = Math.max(...appliedVersions);
    const maxAvailable = files.length ? files[files.length - 1].version : 0;
    if (maxApplied > maxAvailable) {
        const why = `Database schema is at v${formatSchemaVersion(maxApplied)} but this build only ships ` +
                    `migrations up to v${formatSchemaVersion(maxAvailable)}.`;
        return { release: null, through: null, why,
                 message: `${why} The server is older than the database (a downgrade) — update the server to continue.` };
    }

    for (const m of files) {
        if (applied.has(m.version) || m.supersedes === null || maxApplied >= m.supersedes) continue;
        const release = EPOCH_FINAL_RELEASE[epochOf(m.supersedes)] ?? null;
        const first   = release
            ? `Update to ${release} first, let it start once, then update again.`
            : `Install the final release of schema epoch ${epochOf(m.supersedes)} first, let it start once, then update again.`;
        const why = `This database (schema v${formatSchemaVersion(maxApplied)}) is too old to update straight ` +
                    `to this release, which starts from schema v${formatSchemaVersion(m.supersedes)}.`;
        return { release, through: m.supersedes, why, message: `${why} ${first}` };
    }
    return null;
}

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

    // The head in epoch.seq display form ("2.1"). Everything user-facing shows
    // this; the raw integer stays internal to the ordering guards.
    get schemaVersionLabel() {
        return formatSchemaVersion(this.schemaVersion);
    }

    // ========================================================================
    // PUBLIC
    // ========================================================================

    async migrate() {
        await this._runMigrations();
        this.schemaVersion = await this._head();
        await this.auditEntityPrefixes();
        await auditCidCoverage(this.app, this.db);
        await auditJsonCids(this.app, this.db);
        await auditDisableCoverage(this.app, this.db);
        return this.schemaVersion;
    }

    /**
     * Verify the entity cids already in the database still carry the prefix the
     * code declares for them (ENTITY in shared/cid.js).
     *
     * Renaming a prefix is a two-part change — edit ENTITY, migrate the rows —
     * and skipping the second part is silent: old rows simply stop matching code
     * that looks them up by prefix. That exact miss (data on 'Wtch.', code still
     * minting 'Trig.') went unnoticed for weeks. This turns it into a boot
     * warning, the same way auditPolicy() catches command/policy drift.
     *
     * Only the identity columns in ENTITY_ID_COLUMNS are checked — cheap, and the
     * place a mismatch actually breaks lookups.
     *
     * The question asked is "does every entity cid carry its declared prefix?",
     * NOT "is every id an entity cid?". Some of these columns legitimately hold
     * ids in other schemes — the fixed 'User-ai-agent' identity, offline organizer entry ids
     * minted client-side as 'n-<ts>-<rand>', plain UUID session tokens — and those
     * are outside this contract, not drift. A "Prefix.…" shape with the wrong
     * prefix is the only thing that indicates the rename-without-migration bug,
     * so the check keys on the dot.
     */
    async auditEntityPrefixes() {
        const drift = [];
        for (const [table, column, prefix] of ENTITY_ID_COLUMNS) {
            let row;
            try {
                row = await this.db.get(
                    `SELECT COUNT(*) AS n FROM ${table}
                      WHERE ${column} LIKE '%.%' AND ${column} NOT LIKE ?`,
                    [`${prefix}.%`]
                );
            } catch {
                continue;   // table not present in this schema version — not drift
            }
            if (row?.n > 0) drift.push(`${table}.${column}: ${row.n} row(s) not on "${prefix}."`);
        }

        if (drift.length) {
            log(this.app, 'WARN', 'Migrator',
                `Entity cid prefix drift — the code declares a prefix the stored rows ` +
                `do not use, so lookups by prefix will miss them. Migrate the rows or ` +
                `restore the declared prefix in ENTITY (shared/cid.js): ${drift.join('; ')}`);
        } else {
            log(this.app, 'INFO', 'Migrator',
                `Entity cid audit clean — ${ENTITY_ID_COLUMNS.length} identity column(s) match their declared prefix`);
        }
        return drift;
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
        // The same rule deploy/SchemaCheck.js asks before update.sh stops anything.
        const refusal = upgradeRefusal(files, [...applied.keys()]);
        if (refusal) throw new Error(refusal.message);

        const pending = files.filter(m => !applied.has(m.version));
        if (pending.length === 0) {
            log(this.app, 'INFO', 'Migrator', `Schema up to date (${applied.size} migration(s) applied)`);
            return;
        }

        const plan = this._planPending(pending, applied);

        // ★ Back up even when every step is only ADOPTED. Adopting a consolidation
        // changes no data, but it writes the new epoch into the ledger, and the
        // release before refuses that ledger as a downgrade, so going back needs
        // this copy as much as after a migration that ran SQL.
        await this._backupIfSqlite(pending);

        let ran = 0, adopted = 0;
        for (const { m, run } of plan) {
            if (run) { await this._apply(m);  ran++; }
            else     { await this._adopt(m);  adopted++; }
        }

        const head  = pending[pending.length - 1].version;
        const parts = [];
        if (ran)     parts.push(`applied ${ran}`);
        if (adopted) parts.push(`adopted ${adopted}`);
        log(this.app, 'INFO', 'Migrator',
            `Migrations: ${parts.join(', ')}; schema now at v${formatSchemaVersion(head)}`);
    }

    /**
     * Decide, for each pending migration, whether its SQL runs or is merely
     * recorded — and refuse the boot outright when neither is safe.
     *
     * A consolidation file (one carrying "-- @supersedes N") is a regenerated
     * baseline: it reproduces, from scratch, everything the stream did up to v N.
     * That makes it right for exactly two databases and wrong for a third.
     *
     *   - Nothing in the ledger from v N or before (fresh install) — RUN it. That
     *     is what it is for. Not "an empty ledger": a first start cut off between
     *     the baseline and the seed leaves the baseline's own row, and recording
     *     the seed then would start the server with an empty catalog.
     *   - Ledger already at or past v N — RECORD it. Those tables exist and hold
     *     data; re-running CREATE TABLE would fail, and re-running a seed that
     *     reloads catalog tables would trample curated rows. The database is
     *     already, by construction, in the state the file builds.
     *   - Ledger short of v N — REFUSE. This is the case that must not be
     *     guessed at: the database sits somewhere mid-stream, the files that
     *     would carry it to v N have been pruned from this release, and neither
     *     running nor skipping the baseline produces a correct schema. The
     *     stepping stone is the last release of the previous epoch, which still
     *     ships those files.
     *
     * ⚠ Adoption is EARNED, not assumed. The old squash was done by hand-emptying
     * schema_migrations so the pre-migration adopt-at-head path would fire, which
     * silently accepts whatever schema happens to be there. Requiring the ledger
     * to prove it reached v N is the whole difference.
     */
    _planPending(pending, applied) {
        // The REFUSE case never reaches here — upgradeRefusal() threw first.
        const oldest = Math.min(...applied.keys());   // Infinity when empty
        return pending.map(m => ({ m, run: m.supersedes === null || oldest > m.supersedes }));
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
        const skipped = [];
        const files = readMigrations(this.dir, this.db.dialect, (v, n, d) => {
            skipped.push({ version: v, name: n });
            log(this.app, 'DEBUG', 'Migrator', `Skipping v${v} (${n}) — no ${d} or generic variant`);
        });
        this._refuseWithoutBaseline(files, skipped);
        return files;
    }

    /**
     * ★ A STREAM WHOSE BASELINE THIS DATABASE CANNOT RUN IS REFUSED BY NAME.
     *
     * Skipping a version is right for a dialect-only fix further down the
     * stream. Skipping the FIRST one is not: it builds every table, and every
     * migration after it assumes them. Unrefused, the next generic file ran
     * against an empty database and failed on "relation does not exist" — a
     * message about a table, when what is wrong is which database config.json
     * chose (README "PostgreSQL is not supported during alpha").
     */
    _refuseWithoutBaseline(files, skipped) {
        if (skipped.length === 0) return;
        const first = Math.min(...skipped.map(s => s.version), ...files.map(m => m.version));
        const baseline = skipped.find(s => s.version === first);
        if (!baseline) return;

        const shipped = fs.readdirSync(this.dir).filter(f => parseInt(f, 10) === first);
        throw new Error(
            `This release has no ${this.db.dialect} schema: its baseline, ` +
            `v${formatSchemaVersion(first)} (${baseline.name}), ships only as ${shipped.join(', ')}. ` +
            `Set "db.type" in config.json to a database this release supports.`);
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
        log(this.app, 'INFO', 'Migrator', `Applied v${formatSchemaVersion(m.version)} — ${m.name}`);
    }

    // Record a consolidation whose work this database has already done.
    async _adopt(m) {
        await this._record(m);
        log(this.app, 'INFO', 'Migrator',
            `Adopted v${formatSchemaVersion(m.version)} — ${m.name} ` +
            `(consolidates through v${formatSchemaVersion(m.supersedes)}, already past it; no SQL executed)`);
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

        const head = pending[pending.length - 1].version;
        const last = this._backedUpAlready(dbPath, head);
        if (last) {
            log(this.app, 'INFO', 'Migrator', `Database already backed up and unchanged since: ${last}`);
            return;
        }

        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const bak   = `${dbPath}.bak-v${head}-${stamp}`;
        fs.copyFileSync(dbPath, bak);
        log(this.app, 'INFO', 'Migrator', `Backed up database before migrating: ${path.basename(bak)}`);

        this._pruneBackups(dbPath);
    }

    /**
     * The newest backup taken for this same migration, when it still holds this
     * database byte for byte; else null.
     *
     * ★ A migration that fails stops the server, systemd starts it again, and
     * every start comes through here. Copied each time, the third restart had
     * pushed out every older backup — and where the update's first migration
     * had gone in before its second failed, the only one from before the update.
     *
     * ★ The bytes are compared, never assumed from the name: after going back
     * and running for a week, a second try at the same update needs a new copy.
     * A copy cut short by a power cut differs too, and is taken again.
     */
    _backedUpAlready(dbPath, head) {
        const Last_ = this._backups(dbPath)
            .find(({ base }) => base.startsWith(`${path.basename(dbPath)}.bak-v${head}-`));
        if (!Last_) return null;
        try {
            return _sameBytes(dbPath, path.join(path.dirname(dbPath), Last_.base)) ? Last_.base : null;
        } catch (err) {
            log(this.app, 'WARN', 'Migrator', `Could not compare with ${Last_.base}, so backing up again: ${err.message}`);
            return null;
        }
    }

    // The pre-migration backups beside the database, newest first:
    // [{ base, files, mtime }], `files` being base with any -wal and -shm.
    _backups(dbPath) {
        const dir    = path.dirname(dbPath);
        const prefix = `${path.basename(dbPath)}.bak-v`;
        let allFiles;
        try {
            allFiles = fs.readdirSync(dir).filter(f => f.startsWith(prefix));
        } catch (err) {
            log(this.app, 'WARN', 'Migrator', `Could not list the database's backups: ${err.message}`);
            return [];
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
        return Array.from(groups.entries())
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
    }

    // Retain only the newest BACKUP_KEEP pre-migration backups; delete the rest
    // so they don't accumulate on disk over many migrations.
    _pruneBackups(dbPath) {
        const dir = path.dirname(dbPath);
        for (const { base, files } of this._backups(dbPath).slice(BACKUP_KEEP)) {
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
