#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// new-migration — scaffold an empty numbered migration for a HAND-WRITTEN
// data/schema change (targeted INSERT/UPDATE/DELETE, e.g. toggling a
// suppress_ flag or fixing a value). For surgical row-level deltas use
// diff-migration; for a full table snapshot use dump-and-reload-migration.
//
// Usage:
//   node server/tools/new-migration.mjs hide-foo-attribute
//   node server/tools/new-migration.mjs add-widget-column --generic
//   node server/tools/new-migration.mjs tweak-thing --pg
//
// Default dialect is SQLite (the alpha-turnkey path). Use --generic for a
// dialect-neutral change (no booleans-as-values, no dialect-specific SQL) or
// --pg for a PostgreSQL-only variant.
// ============================================================================

import fs from 'node:fs';
import { MIGRATIONS_DIR, nextVersion, migrationPath, header, sanitizeSlug } from './migrationLib.mjs';

const argv = process.argv.slice(2);
let dialect = 'sqlite', dir = MIGRATIONS_DIR;
const slugParts = [];
for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if      (a === '--generic')             dialect = 'generic';
    else if (a === '--pg' || a === '--postgres') dialect = 'postgres';
    else if (a === '--dir')                 dir = argv[++i];
    else                                    slugParts.push(a);
}

const slug = sanitizeSlug(slugParts);
if (!slug) {
    console.error('Usage: node server/tools/new-migration.mjs <slug> [--generic|--pg]');
    process.exit(1);
}

const version = nextVersion(dir);
const file    = migrationPath(version, slug, dialect, dir);
if (fs.existsSync(file)) {
    console.error(`Refusing to overwrite existing file: ${file}`);
    process.exit(1);
}

const body = `-- Write your INSERT / UPDATE / DELETE statements below.\n`
           + `-- Keep it idempotent where practical so re-applying is safe\n`
           + `-- (UPDATE ... WHERE, or INSERT ... ON CONFLICT DO UPDATE/NOTHING).\n`;

fs.writeFileSync(file, header(version, slug, 'Hand-written data/schema migration.') + body);
console.log(`Created ${file}`);
console.log('Next: edit it → restart the server to apply → commit.');
