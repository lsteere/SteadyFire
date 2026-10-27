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
// The superseded files are DELETED, always — never left beside the new ones.
// A stream holding both would break the case it looks like it protects: a fresh
// install would replay the old files and then run the new baseline against the
// tables it just built. Their home is git history and the release tag, which is
// also the stepping stone for any box too far back to adopt the consolidation.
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
// ============================================================================

import fs   from 'node:fs';
import path from 'node:path';
import os   from 'node:os';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS_DIR, LIVE_DB, pad, lit, stampedColumns } from './migrationLib.mjs';
import { epochOf, seqOf, encodeVersion, formatSchemaVersion, EPOCH_FINAL_RELEASE } from '../../shared/SchemaVersion.js';

const argv  = process.argv.slice(2);
const CHECK_LIVE = argv.includes('--check-live');
const dirArg = argv.indexOf('--dir');
const DIR   = dirArg >= 0 ? argv[dirArg + 1] : MIGRATIONS_DIR;

// The ledger is owned by Migrator, never by a migration file.
const LEDGER = 'schema_migrations';

const say = (msg) => console.log(msg);
const die = (msg) => { console.error(`\n✗ ${msg}\n`); process.exit(1); };

// ============================================================================
// STREAM
// ============================================================================

// Resolve one file per version for SQLite, mirroring Migrator._discoverMigrations.
function discover(dir) {
    const byVersion = new Map();
    for (const fname of fs.readdirSync(dir)) {
        const m = fname.match(/^(\d+)_(.+?)(?:\.(sqlite|postgres))?\.sql$/);
        if (!m) continue;
        const version = parseInt(m[1], 10);
        const entry   = byVersion.get(version) || { version, name: m[2] };
        entry[m[3] || 'generic'] = fname;
        byVersion.set(version, entry);
    }
    const out = [];
    for (const e of [...byVersion.values()].sort((a, b) => a.version - b.version)) {
        const file = e.sqlite || e.generic;
        if (!file) { say(`  · skipping v${e.version} (${e.name}) — postgres-only`); continue; }
        out.push({ version: e.version, name: e.name, file });
    }
    return out;
}

// Apply files to a database the way Migrator does: FKs on, one transaction each.
// Anything that fails here would have failed on a real fresh install.
function applyStream(db, dir, migrations) {
    db.exec('PRAGMA foreign_keys = ON');
    for (const m of migrations) {
        const sql = fs.readFileSync(path.join(dir, m.file), 'utf8');
        try {
            db.exec('BEGIN');
            db.exec(sql);
            db.exec('COMMIT');
        } catch (err) {
            try { db.exec('ROLLBACK'); } catch { /* already unwound */ }
            die(`v${m.version} (${m.file}) failed to apply to an empty database: ${err.message}`);
        }
    }
}

function openScratch(label) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), `consolidate-${label}-`)), 'scratch.db');
    return { db: new DatabaseSync(file), file };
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
         + `-- v${formatSchemaVersion(supersedes)} records this file without executing it. A database short of\n`
         + `-- v${formatSchemaVersion(supersedes)} is refused, and told to install the last epoch-${epochOf(supersedes)} release first.\n`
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
function verify(expected, files, tmpDir) {
    const { db: actual, file } = openScratch('verify');
    applyStream(actual, tmpDir, files);

    const fmt  = (rows) => rows.map(o => `${o.type} ${o.name}\n${o.sql.trim()}`).join('\n\n');
    const want = fmt(schemaObjects(expected));
    const got  = fmt(schemaObjects(actual));
    if (want !== got) {
        const w = want.split('\n'), g = got.split('\n');
        const at = w.findIndex((l, i) => l !== g[i]);
        die(`Schema mismatch at line ${at + 1}:\n  stream:   ${w[at] ?? '(end)'}\n  generated: ${g[at] ?? '(end)'}`);
    }

    const wantTables = tableNames(expected), gotTables = tableNames(actual);
    if (wantTables.join() !== gotTables.join()) die('Table list differs between stream and generated output.');

    for (const t of wantTables) {
        const a = tableHash(expected, t), b = tableHash(actual, t);
        if (a.hash !== b.hash) {
            die(`Table "${t}" differs: stream has ${a.count} row(s), generated has ${b.count}. ` +
                `Content hashes do not match.`);
        }
    }

    actual.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
    say(`  ✓ verified: ${wantTables.length} table(s) reproduce the stream exactly`);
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

const stream = discover(DIR);
if (!stream.length) die(`No migrations found in ${DIR}`);

const supersedes = stream[stream.length - 1].version;
const oldEpoch   = epochOf(supersedes);
const newEpoch   = oldEpoch + 1;
const vBaseline  = encodeVersion(newEpoch, 1);
const vSeed      = encodeVersion(newEpoch, 2);

if (stream.length <= 2 && seqOf(supersedes) <= 2) {
    die(`Epoch ${oldEpoch} is already consolidated (${stream.length} file(s)) — nothing to do.`);
}

// A box left inside this epoch is refused and told which release to update to
// first. That release must be on record before the files it needs are deleted.
if (!EPOCH_FINAL_RELEASE[oldEpoch]) {
    die(`No stepping-stone release on record for epoch ${oldEpoch}. Publish the last epoch-${oldEpoch} ` +
        `release first, then add it to EPOCH_FINAL_RELEASE in shared/SchemaVersion.js.`);
}

say(`\nConsolidating epoch ${oldEpoch} → ${newEpoch}`);
say(`  ${stream.length} file(s), v${formatSchemaVersion(stream[0].version)} … v${formatSchemaVersion(supersedes)}`);

say('\nBuilding a fresh install from the current stream…');
const { db: scratch, file: scratchFile } = openScratch('stream');
applyStream(scratch, DIR, stream);
say(`  ✓ ${tableNames(scratch).length} table(s) built from empty`);

if (CHECK_LIVE) { say('\nComparing against the live database…'); checkLive(scratch); }

say('\nGenerating…');
const baselineName = `${pad(vBaseline)}_baseline.sqlite.sql`;
const seedName     = `${pad(vSeed)}_seed.sqlite.sql`;
const baselineSql  = buildBaseline(scratch, vBaseline, supersedes);
const seedSql      = buildSeed(scratch, vSeed, supersedes);

// Stage to a temp dir first: verification has to pass before anything lands in
// the repo, or a failed run leaves a half-consolidated stream behind.
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'consolidate-stage-'));
fs.writeFileSync(path.join(stage, baselineName), baselineSql);
fs.writeFileSync(path.join(stage, seedName), seedSql);

say('\nVerifying the generated files rebuild the stream exactly…');
verify(scratch, [
    { version: vBaseline, name: 'baseline', file: baselineName },
    { version: vSeed,     name: 'seed',     file: seedName },
], stage);

fs.writeFileSync(path.join(DIR, baselineName), baselineSql);
fs.writeFileSync(path.join(DIR, seedName), seedSql);
say(`\n  wrote ${baselineName}  (${(baselineSql.length / 1024).toFixed(0)} KB)`);
say(`  wrote ${seedName}      (${(seedSql.length / 1024).toFixed(0)} KB)`);

scratch.close();
fs.rmSync(path.dirname(scratchFile), { recursive: true, force: true });
fs.rmSync(stage, { recursive: true, force: true });

// Every file at or below the superseded head goes, including postgres-only
// variants that `discover` skipped — they belong to the same closed epoch.
let pruned = 0;
for (const f of fs.readdirSync(DIR)) {
    const v = f.match(/^(\d+)_.*\.sql$/);
    if (v && parseInt(v[1], 10) <= supersedes) { fs.rmSync(path.join(DIR, f)); pruned++; }
}
say(`  pruned ${pruned} superseded file(s)`);

say(`\n✓ Epoch ${newEpoch} open at v${formatSchemaVersion(vSeed)}.`);
say(`  A box at v${formatSchemaVersion(supersedes)} ADOPTS both files at next boot (no SQL run).`);
say(`  A box below v${formatSchemaVersion(supersedes)} is refused, and must install a release from`);
say(`  epoch ${oldEpoch} first — the last tag that still carries those files.\n`);
