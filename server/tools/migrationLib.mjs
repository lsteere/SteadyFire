// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Shared helpers for the migration-authoring CLIs (new-migration,
// diff-migration, dump-and-reload-migration). Not runtime code — dev tooling only.
// ============================================================================

import fs   from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// tools -> server, then data/…
export const MIGRATIONS_DIR = path.join(__dirname, '..', 'data', 'migrations');
export const LIVE_DB        = path.join(__dirname, '..', 'data', 'auto.db');

// Bucket-1 product catalog tables (see migrations/README.md). Used by
// dump-and-reload-migration's --catalog convenience and to document intent.
export const CATALOG_TABLES = [
    'cluster_dict', 'cluster_adapter_dict', 'cluster_bit_dict', 'cluster_command_dict',
    'cluster_command_arg_dict', 'cluster_event_dict', 'cluster_event_field_dict',
    'cluster_type_def_dict', 'cluster_type_value_dict', 'attribute_dict',
    'endpoint_type_dict', 'endpoint_type_cluster_dict',
    'yolink_type_dict', 'yolink_attribute_dict', 'yolink_function_dict',
    'yolink_attribute_map', 'yolink_command_map', 'yolink_endpoint_map',
    'node_quirk',
];
export const YOLINK_TABLES = CATALOG_TABLES.filter(t => t.startsWith('yolink_'));

const SUFFIX = { generic: '', sqlite: '.sqlite', postgres: '.postgres' };

export const pad = (v) => String(v).padStart(4, '0');

// Highest existing migration number + 1 (1 if the dir is empty/missing).
export function nextVersion(dir = MIGRATIONS_DIR) {
    if (!fs.existsSync(dir)) return 1;
    let max = 0;
    for (const f of fs.readdirSync(dir)) {
        const m = f.match(/^(\d+)_.*\.sql$/);
        if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    return max + 1;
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
-- ${pad(version)} — ${slug.replace(/[-_]/g, ' ')}
-- ${note}
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

`;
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
