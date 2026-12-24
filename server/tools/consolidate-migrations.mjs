#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// consolidate-migrations — close the current schema epoch and open the next.
//
// Replaces the accumulated migration stream with a fresh baseline + seed, so the
// file count resets instead of growing forever. See shared/SchemaVersion.js for
// the epoch numbering and migrations/README.md for the workflow.
//
// Usage:
//   node server/tools/consolidate-migrations.mjs
//   node server/tools/consolidate-migrations.mjs --check-live
//
// The superseded files MOVE to closed/, never left beside the new ones: a fresh
// install would replay them and then run the new baseline against the tables it
// just built. From there Migrator runs them for a database that is behind by a
// whole epoch, so nobody has to stop at the release before a consolidation. The
// closed epoch's own baseline and seed are deleted: they only rebuild what the
// epoch before ended with (design/Epoch_Crossing_Design.md §3).
//
// ⚠ THE SOURCE IS THE STREAM, NOT THE LIVE DATABASE.
// The new files are generated from a scratch database built by applying the
// CURRENT stream to an empty file. That scratch database is, by construction,
// exactly what a fresh install receives — which means it contains no user data
// at all, and the Bucket 1/2/3 filtering that made the first squash delicate
// simply cannot arise. Every non-empty table in it is shipped data by
// definition. Generating from live would reintroduce the judgement call, and
// with it the risk of shipping somebody's house to every install.
//
// (--check-live diffs the stream against the live DB and REPORTS drift. It never
// adopts it. That is the safety net for hand-edits made outside a migration.)
//
// The tool refuses to write unless the output reproduces the scratch database
// byte for byte: schema compared over sqlite_master, every table compared by
// content hash. Applying the new files is done exactly the way Migrator does it
// — foreign keys ON, one transaction per file — so a fresh install cannot pass
// here and fail on a real box.
//
// It also refuses unless a database at EVERY version of the epoch being closed
// comes out of the real Migrator identical to a fresh install. An epoch closed
// before was proven the same way then, and its files are held to the sha256s
// written that day, so the line through all of them holds.
// ============================================================================

import fs   from 'node:fs';
import path from 'node:path';
import os   from 'node:os';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS_DIR, LIVE_DB, pad, lit, stampedColumns } from './migrationLib.mjs';
import { epochOf, seqOf, encodeVersion, formatSchemaVersion } from '../../shared/SchemaVersion.js';
import { Migrator, readMigrations, readStream, planMigrations } from '../classes/storage/Migrator.js';
import { Database } from '../classes/storage/SQLite.js';

const argv  = process.argv.slice(2);
const CHECK_LIVE = argv.includes('--check-live');
const dirArg = argv.indexOf('--dir');
const DIR   = dirArg >= 0 ? argv[dirArg + 1] : MIGRATIONS_DIR;

// The ledger is owned by Migrator, never by a migration file.
const LEDGER = 'schema_migrations';

const say = (msg) => console.log(msg);

// Every temporary folder goes when the tool ends, a refusal included.
const _temps  = [];
const tempDir = (label) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `consolidate-${label}-`));
    _temps.push(dir);
    return dir;
};
process.on('exit', () => { for (const d of _temps) fs.rmSync(d, { recursive: true, force: true }); });

const die = (msg) => { console.error(`\n✗ ${msg}\n`); process.exit(1); };

// ============================================================================
// STREAM
// ============================================================================

// Apply files to a database the way Migrator does: FKs on, one transaction each.
// Anything that fails here would have failed on a real fresh install.
function applyStream(db, migrations) {
    db.exec('PRAGMA foreign_keys = ON');
    for (const m of migrations) {
        try {
            db.exec('BEGIN');
            db.exec(m.sql);
            db.exec('COMMIT');
        } catch (err) {
            try { db.exec('ROLLBACK'); } catch { /* already unwound */ }
            die(`v${m.version} (${m.file}) failed to apply to an empty database: ${err.message}`);
        }
    }
}

function openScratch(label) {
    return new DatabaseSync(path.join(tempDir(label), 'scratch.db'));
}

// ============================================================================
// INTROSPECTION
// ============================================================================

// Schema objects in creation order (which is already a valid replay order —
// indexes and triggers follow the tables they attach to).
function schemaObjects(db) {
    return db.prepare(`
        SELECT type, name, sql FROM sqlite_master
         WHERE sql IS NOT NULL
           AND name NOT LIKE 'sqlite_%'
           AND name <> '${LEDGER}'
         ORDER BY rowid
    `).all();
}

function tableNames(db) {
    return db.prepare(`
        SELECT name FROM sqlite_master
         WHERE type = 'table'
           AND name NOT LIKE 'sqlite_%'
           AND name <> '${LEDGER}'
         ORDER BY name
    `).all().map(r => r.name);
}

/**
 * Order tables so a referenced table is always written before the tables that
 * reference it.
 *
 * ⚠ This is load-bearing, not tidiness. The generated seed runs inside a single
 * transaction with foreign keys ON, so a child row inserted before its parent
 * fails the whole migration. The previous hand-made seed carried a
 * `PRAGMA foreign_keys = OFF` header that reads like protection but is a no-op:
 * SQLite ignores that pragma inside a transaction, and Migrator wraps every
 * migration in one. Ordering is the only thing that actually holds.
 *
 * A cycle (mutually referencing tables) can't be ordered; those tables keep
 * their relative order and are reported, since only a deferred-FK design could
 * seed them anyway.
 */
function topologicalTables(db, tables) {
    const deps = new Map(tables.map(t => [t, new Set()]));
    for (const t of tables) {
        for (const fk of db.prepare(`PRAGMA foreign_key_list(${JSON.stringify(t)})`).all()) {
            if (fk.table !== t && deps.has(fk.table)) deps.get(t).add(fk.table);
        }
    }

    const ordered = [], placed = new Set();
    let progress = true;
    while (progress) {
        progress = false;
        for (const t of tables) {
            if (placed.has(t)) continue;
            if ([...deps.get(t)].every(d => placed.has(d))) {
                ordered.push(t); placed.add(t); progress = true;
            }
        }
    }

    const cyclic = tables.filter(t => !placed.has(t));
    if (cyclic.length) {
        say(`  ! foreign-key cycle among: ${cyclic.join(', ')} — emitted in name order`);
        ordered.push(...cyclic);
    }
    return ordered;
}

// Order-independent fingerprint of a table's contents.
//
// Install-stamped columns are excluded: the seed deliberately does not carry
// them, so they differ between the scratch database and the verification one by
// design. Comparing them would fail every run and teach us to ignore the check.
function tableHash(db, table) {
    const stamped = new Set(stampedColumns(db, table));
    const rows    = db.prepare(`SELECT * FROM ${JSON.stringify(table)}`).all();
    const encoded = rows.map((r) => JSON.stringify(
        Object.keys(r).filter(k => !stamped.has(k)).sort().map(k => {
            const v = r[k];
            return v instanceof Uint8Array ? `x:${Buffer.from(v).toString('hex')}` : v;
        })
    )).sort();
    return { count: rows.length, hash: crypto.createHash('sha256').update(encoded.join('\n')).digest('hex') };
}

// ============================================================================
// GENERATION
// ============================================================================

function banner(version, slug, title, supersedes) {
    return `-- ${pad(version)}_${slug}.sqlite.sql\n`
         + `-- ${title}\n`
         + `--\n`
         + `-- Schema v${formatSchemaVersion(version)}. Generated ${new Date().toISOString()} by\n`
         + `-- server/tools/consolidate-migrations.mjs from the v${formatSchemaVersion(supersedes)} migration\n`
         + `-- stream — NOT from any live database, so it carries no user data.\n`
         + `--\n`
         + `-- @supersedes ${supersedes}\n`
         + `--\n`
         + `-- The line above is read by Migrator: a database already at or past\n`
         + `-- v${formatSchemaVersion(supersedes)} records this file without executing it. One short of it runs\n`
         + `-- what it lacks from closed/ first (Migrator.planMigrations).\n`
         + `-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.\n\n`;
}

function buildBaseline(db, version, supersedes) {
    const objects = schemaObjects(db);
    const counts  = objects.reduce((acc, o) => (acc[o.type] = (acc[o.type] || 0) + 1, acc), {});

    let out = banner(version, 'baseline', 'Full schema for a fresh SQLite install.', supersedes);
    out += `-- ${Object.entries(counts).map(([k, v]) => `${v} ${k}(s)`).join(', ')}.\n`;
    out += `-- The ${LEDGER} ledger is owned by Migrator.js and is NOT defined here.\n\n`;

    let lastType = null;
    for (const o of objects) {
        if (o.type !== lastType) {
            out += `\n-- ========================================================================\n`
                +  `-- ${o.type.toUpperCase()}S\n`
                +  `-- ========================================================================\n\n`;
            lastType = o.type;
        }
        out += `${o.sql.trim()};\n`;
    }
    return out;
}

function buildSeed(db, version, supersedes) {
    const tables   = topologicalTables(db, tableNames(db));
    const nonEmpty = tables.filter(t => db.prepare(`SELECT 1 FROM ${JSON.stringify(t)} LIMIT 1`).get());

    let out = banner(version, 'seed', 'Shipped product + system data for a fresh SQLite install.', supersedes);
    out += `-- ${nonEmpty.length} table(s). Every row here came from the migration stream, which is\n`
        +  `-- why no user/runtime data can be present: the database this was read from was\n`
        +  `-- built from empty and nobody ever used it.\n`
        +  `--\n`
        +  `-- INSERT OR IGNORE throughout: a box that already carries a row keeps its edits.\n`
        +  `-- Tables are ordered so foreign-key parents are inserted before their children —\n`
        +  `-- required, since this runs in one transaction with foreign keys enforced.\n\n`;

    let total = 0;
    for (const table of nonEmpty) {
        const rows    = db.prepare(`SELECT * FROM ${JSON.stringify(table)}`).all();
        const stamped = stampedColumns(db, table);
        const cols    = Object.keys(rows[0]).filter(c => !stamped.includes(c));
        total += rows.length;
        out += `-- ${table} (${rows.length} rows)`;
        if (stamped.length) out += `  — omitting ${stamped.join(', ')}: stamped at install`;
        out += '\n';
        for (const r of rows) {
            out += `INSERT OR IGNORE INTO ${JSON.stringify(table)} `
                +  `(${cols.map(c => JSON.stringify(c)).join(', ')}) `
                +  `VALUES (${cols.map(c => lit(r[c])).join(', ')});\n`;
        }
        out += '\n';
    }
    say(`  · seed covers ${nonEmpty.length} table(s), ${total} row(s)`);
    return out;
}

// ============================================================================
// VERIFY
// ============================================================================

// Prove the generated files rebuild `expected` exactly. Any difference here is a
// bug in this tool, and shipping it would mean fresh installs silently diverging
// from upgraded ones — the single failure mode a consolidation can introduce.
function verify(expected, files) {
    const actual = openScratch('verify');
    applyStream(actual, files);
    const tables = compare(expected, actual, 'generated');
    actual.close();
    say(`  ✓ verified: ${tables} table(s) reproduce the stream exactly`);
}

// Stop at the first difference between two databases; the number of tables when there is none.
function compare(expected, actual, what) {
    const fmt  = (rows) => rows.map(o => `${o.type} ${o.name}\n${o.sql.trim()}`).join('\n\n');
    const want = fmt(schemaObjects(expected));
    const got  = fmt(schemaObjects(actual));
    if (want !== got) {
        const w = want.split('\n'), g = got.split('\n');
        const at = w.findIndex((l, i) => l !== g[i]);
        die(`Schema mismatch at line ${at + 1}:\n  stream:   ${w[at] ?? '(end)'}\n  ${what}: ${g[at] ?? '(end)'}`);
    }

    const wantTables = tableNames(expected), gotTables = tableNames(actual);
    if (wantTables.join() !== gotTables.join()) die(`Table list differs between stream and ${what}.`);

    for (const t of wantTables) {
        const a = tableHash(expected, t), b = tableHash(actual, t);
        if (a.hash !== b.hash) {
            die(`Table "${t}" differs: stream has ${a.count} row(s), ${what} has ${b.count}. ` +
                `Content hashes do not match.`);
        }
    }

    return wantTables.length;
}

// ============================================================================
// PROVE THE CROSSING
// ============================================================================

// Run the real Migrator, from the staged release, on one database file. Its
// ordinary log lines are held back: one per migration, for every start.
async function migrateWith(dir, file) {
    const App   = {};
    const print = console.log;
    const db    = new Database(App, { path: file });
    console.log = () => {};
    try {
        await db.connect();
        await new Migrator(App, db, { dir, appVersion: 'consolidate' }).migrate();
    } finally {
        if (db.connected) await db.close();
        console.log = print;
    }
}

/**
 * Take a database from every version of the epoch being closed into the new one
 * and compare each with the stream's own. `From_` — the end of the epoch before —
 * is the baseline and seed's own content, with only that version recorded.
 */
async function proveCrossing(expected, dir, stream, { From_, opens }) {
    const tmp     = tempDir('cross');
    const growing = new DatabaseSync(path.join(tmp, 'growing.db'));
    growing.exec(`CREATE TABLE ${LEDGER} (version integer PRIMARY KEY, name text NOT NULL,
                  checksum text NOT NULL, applied_at text NOT NULL, app_version text)`);

    const cross = async (label, ledger) => {
        const file = path.join(tmp, 'start.db');
        // A plain copy: VACUUM would reorder sqlite_master, which is compared.
        fs.copyFileSync(path.join(tmp, 'growing.db'), file);
        const start  = new DatabaseSync(file);
        const record = start.prepare(`INSERT INTO ${LEDGER} VALUES (?, ?, ?, '', NULL)`);
        for (const m of ledger) record.run(m.version, m.name, m.checksum);
        start.close();
        try {
            await migrateWith(dir, file);
        } catch (err) {
            die(`A database at v${label} cannot cross into the new epoch: ${err.message}`);
        }
        const crossed = new DatabaseSync(file, { readOnly: true });
        compare(expected, crossed, `a database from v${label}`);
        crossed.close();
        for (const f of fs.readdirSync(tmp)) if (f.startsWith('start.db')) fs.rmSync(path.join(tmp, f));
    };

    let starts = 0;
    for (const m of stream) {
        applyStream(growing, [m]);
        if (m.version < opens) continue;
        if (m.version === opens) {
            await cross(formatSchemaVersion(From_.version), [From_]);
            starts++;
        }
        await cross(formatSchemaVersion(m.version), stream.filter(x => x.version <= m.version));
        starts++;
    }

    growing.close();
    say(`  ✓ ${starts} starting version(s), v${formatSchemaVersion(From_.version)} … v${formatSchemaVersion(stream[stream.length - 1].version)}, ` +
        `all identical to a fresh install`);
}

// Report (never adopt) schema drift between the stream and the live database —
// the tell for a change made by hand instead of by migration.
function checkLive(expected) {
    if (!fs.existsSync(LIVE_DB)) { say('  · no live database to compare against'); return; }
    const live = new DatabaseSync(LIVE_DB, { readOnly: true });
    const norm = (rows) => new Map(rows.map(o => [`${o.type} ${o.name}`, o.sql.replace(/\s+/g, ' ').trim()]));
    const a = norm(schemaObjects(expected)), b = norm(schemaObjects(live));

    const missing = [...a.keys()].filter(k => !b.has(k));
    const extra   = [...b.keys()].filter(k => !a.has(k));
    const differs = [...a.keys()].filter(k => b.has(k) && a.get(k) !== b.get(k));

    if (!missing.length && !extra.length && !differs.length) say('  ✓ live database matches the stream');
    else {
        say('  ! live database DIFFERS from the stream (reporting only, nothing adopted):');
        for (const k of missing) say(`      only in stream: ${k}`);
        for (const k of extra)   say(`      only on live:   ${k}  ← made by hand, not by a migration?`);
        for (const k of differs) say(`      differs:        ${k}`);
    }
    live.close();
}

// ============================================================================
// MAIN
// ============================================================================

const { files: stream, closed, problem } = readStream(DIR, 'sqlite',
    (version, name) => say(`  · skipping v${version} (${name}) — postgres-only`));
if (!stream.length) die(`No migrations found in ${DIR}`);
if (problem) die(`The epochs closed before are damaged — ${problem}. Restore them from git first.`);

const supersedes = stream[stream.length - 1].version;
const oldEpoch   = epochOf(supersedes);
const newEpoch   = oldEpoch + 1;
const vBaseline  = encodeVersion(newEpoch, 1);
const vSeed      = encodeVersion(newEpoch, 2);

if (stream.length <= 2 && seqOf(supersedes) <= 2) {
    die(`Epoch ${oldEpoch} is already consolidated (${stream.length} file(s)) — nothing to do.`);
}

// Where the epoch being closed began: what its baseline replaced, and its seed.
const opening = stream.filter(m => m.supersedes !== null);
if (!opening.length) die(`Epoch ${oldEpoch} has no baseline that says what it replaced ("-- @supersedes").`);
const from  = opening[0].supersedes;
const opens = opening[opening.length - 1].version;

say(`\nConsolidating epoch ${oldEpoch} → ${newEpoch}`);
say(`  ${stream.length} file(s), v${formatSchemaVersion(stream[0].version)} … v${formatSchemaVersion(supersedes)}`);

say('\nBuilding a fresh install from the current stream…');
const scratch = openScratch('stream');
applyStream(scratch, stream);
say(`  ✓ ${tableNames(scratch).length} table(s) built from empty`);

if (CHECK_LIVE) { say('\nComparing against the live database…'); checkLive(scratch); }

say('\nGenerating…');
const baselineName = `${pad(vBaseline)}_baseline.sqlite.sql`;
const seedName     = `${pad(vSeed)}_seed.sqlite.sql`;
const baselineSql  = buildBaseline(scratch, vBaseline, supersedes);
const seedSql      = buildSeed(scratch, vSeed, supersedes);

// Stage the whole new directory first: every check has to pass before anything
// lands in the repo, or a failed run leaves a half-consolidated stream behind.
const stage       = tempDir('stage');
const stageClosed = path.join(stage, 'closed');
const oldClosed   = path.join(DIR, 'closed');
if (fs.existsSync(oldClosed)) fs.cpSync(oldClosed, stageClosed, { recursive: true });
else fs.mkdirSync(stageClosed);

fs.writeFileSync(path.join(stage, baselineName), baselineSql);
fs.writeFileSync(path.join(stage, seedName), seedSql);

// Every file of the closed epoch, the postgres-only variants included. Those
// after the seed are carried; the baseline and seed are not.
const old     = fs.readdirSync(DIR).filter(f => /^\d+_.*\.sql$/.test(f) && parseInt(f, 10) <= supersedes);
const carried = old.filter(f => parseInt(f, 10) > opens).sort();
const sums    = {};
for (const f of carried) {
    const bytes = fs.readFileSync(path.join(DIR, f));
    sums[f] = crypto.createHash('sha256').update(bytes).digest('hex');
    fs.writeFileSync(path.join(stageClosed, f), bytes);
}
const manifest = path.join(stageClosed, 'epochs.json');
const Epochs_  = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : [];
Epochs_.push({ epoch: oldEpoch, from, opens, through: supersedes, files: sums });
fs.writeFileSync(manifest, JSON.stringify(Epochs_, null, 2) + '\n');

say('\nVerifying the generated files rebuild the stream exactly…');
verify(scratch, readMigrations(stage, 'sqlite'));

say('\nTaking a database from every version of this epoch into the new one…');
const Staged_ = readStream(stage, 'sqlite');
if (Staged_.problem) die(Staged_.problem);
// Its own checksum when an earlier epoch is carried; nothing holds one otherwise.
const From_ = closed.flatMap(E_ => E_.files).find(m => m.version === from) ?? { version: from, name: 'before', checksum: '' };
await proveCrossing(scratch, stage, stream, { From_, opens });
const before = Epochs_[0].from - 1;
if (!planMigrations(Staged_, [before]).refusal) die(`A database at v${formatSchemaVersion(before)} should be refused, and is not.`);

fs.cpSync(stage, DIR, { recursive: true });
for (const f of old) fs.rmSync(path.join(DIR, f));

say(`\n  wrote ${baselineName}  (${(baselineSql.length / 1024).toFixed(0)} KB)`);
say(`  wrote ${seedName}      (${(seedSql.length / 1024).toFixed(0)} KB)`);
say(`  moved ${carried.length} file(s) to closed/, deleted ${old.length - carried.length}`);

scratch.close();

say(`\n✓ Epoch ${newEpoch} open at v${formatSchemaVersion(vSeed)}.`);
say(`  A database from v${formatSchemaVersion(Epochs_[0].from)} on crosses into it by itself; an older one is refused`);
say(`  and told which release to install first (EPOCH_FINAL_RELEASE).\n`);
