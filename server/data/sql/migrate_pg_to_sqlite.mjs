// ============================================================================
// migrate_pg_to_sqlite — one-shot full migration of a live PostgreSQL database
// into a fresh SQLite file. Copies EVERY table (reference + runtime/user data:
// nodes, devices, modes, routines, users, notes, history) so the SQLite DB is a
// complete working replica you can cut over to.
//
// Point-in-time snapshot: run it at cutover. Anything written to PostgreSQL
// after this runs will not be in the SQLite copy.
//
// Usage (needs the server DB creds):
//   node --env-file=.env server/data/sql/migrate_pg_to_sqlite.mjs [out.db] [--force]
//   default out: server/data/auto.db   (--force overwrites an existing file)
//
// To leave bulky history behind, add table names to SKIP below.
// ============================================================================

import pg                                from 'pg';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath }                 from 'node:url';
import { dirname, join }                 from 'node:path';
import { DatabaseSync }                  from 'node:sqlite';

const here     = dirname(fileURLToPath(import.meta.url));
const args     = process.argv.slice(2);
const FORCE    = args.includes('--force');
const OUT      = args.find(a => !a.startsWith('--')) || join(here, '..', 'auto.db');
const SKIP     = new Set([    // add 'system_log','event_log','telemetry','notification_log' to skip history
]);

// int8/numeric come back as strings from pg by default; that's fine for SQLite
// (INTEGER/REAL affinity coerces). We only need typed booleans + dates.
function bindVal(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'boolean')        return v ? 1 : 0;
    if (v instanceof Date)             return v.toISOString();
    if (typeof v === 'object')         return JSON.stringify(v);   // defensive (no json cols today)
    return v;
}

if (existsSync(OUT) && !FORCE) {
    console.error(`Refusing to overwrite existing ${OUT} (pass --force to replace).`);
    process.exit(1);
}
for (const e of ['', '-wal', '-shm']) { try { rmSync(OUT + e); } catch {} }

// PostgreSQL SOURCE connection — from PG* env vars, falling back to the
// project's standard local setup. Deliberately NOT read from config.json, which
// by cutover time already points at the SQLite destination.
const pool = new pg.Pool({
    host:     process.env.PGHOST         || 'localhost',
    port:     Number(process.env.PGPORT) || 5432,
    user:     process.env.PGUSER         || 'auto_server',
    database: process.env.PGDATABASE     || 'auto_db',
    password: process.env.DB_PASSWORD,
});

// fresh SQLite DB from the generated schema
const db = new DatabaseSync(OUT);
db.exec(readFileSync(join(here, 'schema_sqlite.sql'), 'utf8'));
db.exec('PRAGMA foreign_keys = OFF;');   // off during bulk load; verified after

const { rows: tableRows } = await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`);
const tables = tableRows.map(r => r.tablename);

const counts = {};
let copied = 0;
for (const t of tables) {
    if (SKIP.has(t)) { console.log(`   skip  ${t}`); continue; }
    const { rows, fields } = await pool.query(`SELECT * FROM ${t}`);
    counts[t] = rows.length;
    if (rows.length === 0) continue;

    const cols = fields.map(f => f.name);
    const stmt = db.prepare(
        `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
    db.exec('BEGIN');
    for (const r of rows) stmt.run(...cols.map(c => bindVal(r[c])));
    db.exec('COMMIT');
    copied += rows.length;
    console.log(`   copy  ${t.padEnd(28)} ${rows.length}`);
}

// integrity: every FK must resolve, then turn enforcement back on
const violations = db.prepare('PRAGMA foreign_key_check').all();
db.exec('PRAGMA foreign_keys = ON;');

// verify counts match the source
let mismatch = 0;
for (const t of Object.keys(counts)) {
    const got = db.prepare(`SELECT count(*) c FROM ${t}`).get().c;
    if (got !== counts[t]) { mismatch++; console.log(`❌ ${t}: pg ${counts[t]} != sqlite ${got}`); }
}
db.close();
await pool.end();

console.log(`\n${existsSync(OUT) ? '✅' : '❌'} ${OUT}`);
console.log(`   ${tables.length - SKIP.size} tables, ${copied} rows copied`);
console.log(`   FK violations: ${violations.length} | count mismatches: ${mismatch}`);
process.exit(violations.length || mismatch ? 1 : 0);
