// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Disableable.test.js
// ============================================================================
// ★ THE FAILURE MODE OF A REGISTRY IS A QUIET UNDERCOUNT, and this one proved
// it: migration 2009 gave a single service its own `enabled`, the switch worked
// perfectly, and the System Monitor's Disabled list simply never mentioned it.
// Nothing was broken enough to notice — the number was just smaller than the
// truth, which is the one kind of wrong an inventory cannot be.
//
// Disableable.js already carries the answer (auditDisableCoverage, run at boot),
// but a WARN in the log is only a rule enforced by whoever reads the log. This
// runs the same audit against the schema the migration stream actually builds,
// so the next `enabled` column added without a registry entry fails the build
// instead of going uncounted.
//
// Building the schema for real, rather than listing expected tables here, is the
// point: a hand-written list of what the schema contains is a second copy of the
// schema, and it would drift the same way the registry did.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync }              from 'node:fs';
import { DatabaseSync }              from 'node:sqlite';
import { resolveMigrationFiles } from '../server/classes/storage/Migrator.js';
import { dirname, join }             from 'node:path';
import { fileURLToPath }             from 'node:url';

import { auditDisableCoverage } from '../server/classes/storage/Disableable.js';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../server/data/migrations');

// The live schema, built the only way it is ever built — literally the runner's
// own file selection, not a second copy of it. ⚠ This used to exec every *.sql
// in the directory on the reasoning that per-dialect selection was Migrator's
// business; the first migration to ship a `.postgres.sql` variant then handed
// PostgreSQL's syntax to SQLite and took the suite down with it.
function schema() {
    const db = new DatabaseSync(':memory:');
    for (const { file } of resolveMigrationFiles(MIGRATIONS, 'sqlite')) {
        db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
    }
    return db;
}

function schemaColumns() {
    const db = schema();

    const columns = [];
    for (const { name } of db.prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all()) {
        for (const column of db.prepare(`PRAGMA table_info(${name})`).all()) {
            columns.push({ table: name, column: column.name });
        }
    }
    db.close();
    return columns;
}

test('every switch the schema has is declared in the registry', () => {
    const db = { listColumns: async () => schemaColumns() };
    // The audit's own return value, not a re-derivation of it: the exclusions it
    // applies (dictionary tables, `is_active` columns that are not user switches)
    // are part of the rule and must not be written twice.
    return auditDisableCoverage({}, db).then(undeclared => {
        assert.deepEqual(undeclared, [],
            'add an entry in server/classes/storage/Disableable.js — the System ' +
            'Monitor will not count what a user switches off there');
    });
});
