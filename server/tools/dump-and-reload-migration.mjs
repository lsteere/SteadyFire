#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// dump-and-reload-migration — snapshot named live-DB tables into a numbered
// migration as a full DELETE+INSERT reload. ALL columns are dumped, so
// developer-curated columns (suppress_*, precision, system_name, _map rows, …)
// are preserved.
//
// This is the brute-force option: it wipes and reloads whole tables. For most
// catalog changes prefer diff-migration (surgical, only the changed rows) or
// new-migration (hand-written). Reach for this only when you genuinely want to
// ship a table's exact, complete contents regardless of the target's prior
// state (e.g. a wholesale catalog regeneration).
//
// Applying the resulting migration reproduces the captured table contents
// exactly — on a fresh install and on every other deployment. Re-applying it on
// the DB it was captured from is a no-op.
//
// ONLY use this for product-owned tables that hold no user rows (the Bucket-1
// catalog: *_dict, yolink *_map, node_quirk). Never dump user/runtime tables
// (nodes, routines, users, …) — those start empty on a fresh install.
//
// Usage:
//   node server/tools/dump-and-reload-migration.mjs yolink-leak-support \
//        yolink_type_dict yolink_attribute_dict yolink_function_dict
//   node server/tools/dump-and-reload-migration.mjs refresh-catalog --catalog
// ============================================================================

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
    MIGRATIONS_DIR, LIVE_DB, CATALOG_TABLES,
    nextVersion, migrationPath, header, reloadTablesSql, sanitizeSlug,
} from './migrationLib.mjs';

const argv = process.argv.slice(2);
let dir = MIGRATIONS_DIR, dbPath = LIVE_DB;
const positional = [];
for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if      (a === '--dir')     dir = argv[++i];
    else if (a === '--db')      dbPath = argv[++i];
    else if (a === '--catalog') positional.push('@catalog');
    else                        positional.push(a);
}

const slug = sanitizeSlug(positional.length ? [positional.shift()] : []);
let tables = positional.flatMap(t => t === '@catalog' ? CATALOG_TABLES : [t]);
tables = [...new Set(tables)];

if (!slug || tables.length === 0) {
    console.error('Usage: node server/tools/dump-and-reload-migration.mjs <slug> <table...|--catalog>');
    process.exit(1);
}

if (!fs.existsSync(dbPath)) { console.error(`DB not found: ${dbPath}`); process.exit(1); }

const db = new DatabaseSync(dbPath, { readOnly: true });
for (const t of tables) {
    const ok = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
    if (!ok) { console.error(`No such table: ${t}`); db.close(); process.exit(1); }
}
const body = reloadTablesSql(db, tables);
db.close();

const version = nextVersion(dir);
const file    = migrationPath(version, slug, 'sqlite', dir);
if (fs.existsSync(file)) { console.error(`Refusing to overwrite existing file: ${file}`); process.exit(1); }

const note = `Full reload (DELETE+INSERT) of: ${tables.join(', ')}. Captured from the live DB — preserves all curated columns.`;
fs.writeFileSync(file, header(version, slug, note) + body);
console.log(`Created ${file}`);
console.log(`Captured ${tables.length} table(s): ${tables.join(', ')}`);
console.log('Restart the server to apply (no-op on this DB), then commit.');
