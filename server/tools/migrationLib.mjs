// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Shared helpers for the migration-authoring CLIs (new-migration,
// diff-migration, dump-and-reload-migration). Not runtime code — dev tooling only.
// ============================================================================

import fs   from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { epochOf, formatSchemaVersion, EPOCH_SPAN } from '../../shared/SchemaVersion.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// tools -> server, then data/…
export const MIGRATIONS_DIR = path.join(__dirname, '..', 'data', 'migrations');
export const LIVE_DB        = path.join(__dirname, '..', 'data', 'auto.db');

// Bucket-1 product catalog tables (see migrations/README.md). Used by
// dump-and-reload-migration's --catalog convenience and to document intent.
// NOTE: YoLink's device definitions are NOT here. They ship as committed JSON,
// one file per device type (server/data/yolink/types/<Type>.json), rather than
// catalog tables — see those files and YoLink._loadCatalog.
export const CATALOG_TABLES = [
    'cluster_dict', 'cluster_adapter_dict', 'cluster_bit_dict', 'cluster_command_dict',
    'cluster_command_arg_dict', 'cluster_event_dict', 'cluster_event_field_dict',
    'cluster_type_def_dict', 'cluster_type_value_dict', 'attribute_dict',
    'endpoint_type_dict', 'endpoint_type_cluster_dict', 'endpoint_type_image_dict',
    'kit_type_role_dict', 'kit_type_role_cluster_dict', 'kit_type_calc_dict',
    'node_quirk',
];

const SUFFIX = { generic: '', sqlite: '.sqlite', postgres: '.postgres' };

export const pad = (v) => String(v).padStart(4, '0');

// Highest existing migration number in the stream (0 if the dir is empty/missing).
export function headVersion(dir = MIGRATIONS_DIR) {
    if (!fs.existsSync(dir)) return 0;
    let max = 0;
    for (const f of fs.readdirSync(dir)) {
        const m = f.match(/^(\d+)_.*\.sql$/);
        if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    return max;
}

// Next number in the CURRENT epoch. New migrations always extend the epoch the
// stream is already in — opening a new one is consolidate-migrations' job, never
// a side effect of scaffolding a file.
export function nextVersion(dir = MIGRATIONS_DIR) {
    const head = headVersion(dir);
    if (head === 0) return 1;

    const next = head + 1;
    if (epochOf(next) !== epochOf(head)) {
        throw new Error(
            `Schema epoch ${epochOf(head)} is full at v${formatSchemaVersion(head)} (${EPOCH_SPAN - 1} migrations). ` +
            `Run consolidate-migrations.mjs to open epoch ${epochOf(head) + 1}.`);
    }
    return next;
}

export function migrationPath(version, slug, dialect = 'sqlite', dir = MIGRATIONS_DIR) {
    const suf = SUFFIX[dialect] ?? '.sqlite';
    return path.join(dir, `${pad(version)}_${slug}${suf}.sql`);
}

export function sanitizeSlug(parts) {
    return parts.join('-').replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();
}

export function header(version, slug, note) {
    return `-- ============================================================================
-- ${pad(version)} — ${slug.replace(/[-_]/g, ' ')}   (schema v${formatSchemaVersion(version)})
-- ${note}
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

`;
}

/**
 * Is a column DEFAULT a fixed literal, or an expression evaluated per insert?
 *
 * Literals are whitelisted and everything else is treated as computed, because
 * the failure is one-directional: mistaking a literal for an expression costs a
 * redundant default, while mistaking `strftime(…)` for a literal bakes one
 * moment in time into every install forever.
 *
 * ⚠ SQLite strips the outer parens, so `DEFAULT (strftime('…','now'))` comes back
 * from PRAGMA table_info as bare `strftime('…','now')` — there is no paren to key
 * on, which is exactly how the first version of this missed it.
 */
export function isLiteralDefault(dflt) {
    if (dflt === null || dflt === undefined) return true;    // no default at all
    const d = String(dflt).trim();
    return /^-?\d+(\.\d+)?$/.test(d)          // number
        || /^'([^']|'')*'$/.test(d)           // string
        || /^[xX]'[0-9a-fA-F]*'$/.test(d)     // blob
        || /^(NULL|TRUE|FALSE)$/i.test(d);
}

/**
 * Columns a generated seed must leave OUT: non-key columns whose default is
 * computed at insert time.
 *
 * ⚠ OMIT, don't NULL, and don't dump the value. These columns exist so the value
 * stamps when the row is created — `created_at`, `last_seen_at`. Dumping whatever
 * sits in the source database hard-codes the moment the dump ran, so every fresh
 * install claims its rows were created then. NULLing instead is worse: the
 * columns are NOT NULL, so `INSERT OR IGNORE` swallows the row silently and the
 * seed under-delivers with no error at all. Paid for twice now — once in the
 * 2026-07-18 squash, once in the epoch-2 consolidation.
 */
export function stampedColumns(db, table) {
    return db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all()
        .filter(c => !c.pk && !isLiteralDefault(c.dflt_value))
        .map(c => c.name);
}

// SQL literal for a node:sqlite value (null/number/bigint/blob/string).
export function lit(v) {
    if (v === null || v === undefined)       return 'NULL';
    if (typeof v === 'number' || typeof v === 'bigint') return String(v);
    if (v instanceof Uint8Array)             return "X'" + Buffer.from(v).toString('hex') + "'";
    return "'" + String(v).replace(/'/g, "''") + "'";
}

// Full DELETE+INSERT reload SQL for `tables`, read from an open DatabaseSync.
// All columns are dumped, so developer-curated columns (suppress_*, precision,
// system_name, …) are preserved. Catalog tables have no FK targets, so DELETE
// is safe and order is irrelevant.
export function reloadTablesSql(db, tables) {
    let out = '';
    for (const table of tables) {
        const rows = db.prepare(`SELECT * FROM ${table}`).all();
        out += `-- ${table} (${rows.length} rows)\n`;
        out += `DELETE FROM ${table};\n`;
        if (rows.length) {
            const cols = Object.keys(rows[0]);
            const CHUNK = 200;
            for (let i = 0; i < rows.length; i += CHUNK) {
                const slice = rows.slice(i, i + CHUNK);
                out += `INSERT INTO ${table} (${cols.join(', ')}) VALUES\n`;
                out += slice.map(r => '    (' + cols.map(c => lit(r[c])).join(', ') + ')').join(',\n') + ';\n';
            }
        }
        out += '\n';
    }
    return out;
}
