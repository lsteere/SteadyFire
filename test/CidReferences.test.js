// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CidReferences.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ A CID COLUMN WITH NO REGISTRY ENTRY IS A LEAK NOTHING CLEANS UP, and the
// symptom is invisible: the UI resolves a stored cid to a live record and skips
// what it cannot resolve, so a dead reference shows nowhere at all — until a
// routine fans a command out to it, or a watch reads as broken and silently
// retires itself.
//
// auditCidCoverage already answers this at boot, and the entry it exists to
// demand has still been forgotten TWICE (condition_rule.mode_cid in migration
// 0016; watch_source.target_cid delegating to a flagger that only ran on node
// removal). Both times the audit did fire — as a WARN, mid-scroll, in a boot
// log nobody was reading. A rule enforced by whoever reads the log is enforced
// by nobody.
//
// Its twin, auditDisableCoverage, has had a hard-failing test since the
// inventory undercount, and the difference showed the moment a new table was
// added: the missing `enabled` entry failed the suite in seconds, while the
// missing cid entries would have shipped. This closes that asymmetry.
//
// Building the schema for real, rather than listing expected columns here, is
// the point — a hand-written list of what the schema contains is a second copy
// of the schema, and it drifts exactly the way the registry did.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync }          from 'node:fs';
import { DatabaseSync }          from 'node:sqlite';
import { dirname, join }         from 'node:path';
import { fileURLToPath }         from 'node:url';

import { resolveMigrationFiles } from '../server/classes/storage/Migrator.js';
import { auditCidCoverage, auditUsedByDeclarations } from '../server/classes/storage/CidReferences.js';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../server/data/migrations');

// The live schema, built the only way it is ever built — the runner's own file
// selection, so a per-dialect variant cannot hand PostgreSQL syntax to SQLite.
function schema() {
    const db = new DatabaseSync(':memory:');
    for (const { file } of resolveMigrationFiles(MIGRATIONS, 'sqlite')) {
        db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
    }
    return db;
}

// The same filter the SQLite adapter's listCidColumns applies.
function cidColumns() {
    const db = schema();
    const columns = [];
    for (const { name } of db.prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all()) {
        for (const c of db.prepare(`PRAGMA table_info(${name})`).all()) {
            if (c.name === 'cid' || c.name.endsWith('_cid')) {
                columns.push({ table: name, column: c.name });
            }
        }
    }
    db.close();
    return columns;
}

test('★ every cid column the schema has is declared in CID_REFERENCES', () => {
    const db = { listCidColumns: async () => cidColumns() };
    // The audit's own return value, not a re-derivation of it: the exemptions it
    // applies (a `<table>_cid` identity column, dictionary tables) are part of
    // the rule and must not be written down twice.
    return auditCidCoverage({}, db).then(undeclared => {
        assert.deepEqual(undeclared, [],
            'add an entry in server/classes/storage/CidReferences.js — nothing ' +
            'cleans these up when their target is removed. Choosing the policy ' +
            'is a semantic decision: ask what an empty value MEANS before ' +
            'picking null_out, and what a skipped record means before flagging.');
    });
});

// The registry is read in BOTH directions — forward to repair orphans, backward
// to answer "what is using this service". The backward read is only as complete
// as the used_by declarations, and it fails the same silent way: the lens simply
// shows nothing, which is indistinguishable from nothing being wired.
//
// Same argument as the test above, so the same enforcement: the boot audit
// already reports both, as a WARN nobody reads.
test('★ every registry entry says whether the user ever sees the reference', () => {
    const { unshown } = auditUsedByDeclarations();
    assert.deepEqual(unshown, [],
        'add used_by to these entries in server/classes/storage/CidReferences.js: ' +
        'false (not a usage edge), { shown_by } (something already renders it), ' +
        'or { lens, kind, owner } (the behaviors lenses should).');
});

test('★ an entry the lenses render can actually match a cid', () => {
    const { unusable } = auditUsedByDeclarations();
    assert.deepEqual(unusable, [],
        'these declare used_by.lens but no `accepts`, so referencesTo() filters ' +
        'them out and the lens silently shows nothing. Easy to miss on a `keep` ' +
        'entry, where the sweep never reads `accepts` and the field was optional.');
});
