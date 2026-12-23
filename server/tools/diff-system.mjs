#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// diff-system — compare the live DB's SYSTEM rows against what a fresh install
// builds. The sibling of diff-migration, which covers the catalog only.
//
// Usage:
//   node server/tools/diff-system.mjs --fresh /path/to/fresh.db [--db server/data/auto.db]
//
// fresh.db is the one Step 2 of docs/release-process.md builds from the
// migration files. Every non-catalog table it seeds is classified below:
//
//   PRODUCT  wholly product-owned. Any difference is a product change that was
//            never written down → FAIL (capture it as a migration).
//   SHARED   the system seeds rows, the user edits them. A row missing on
//            either side → FAIL (a system row no migration ships, or a seeded
//            row the live box lost). A changed value → REVIEW: it may be one
//            person's preference, not a product change. Exit status ignores it.
//   A seeded table in neither list → FAIL, so a new seed cannot go unchecked.
//
// Rows that are the live box's own and never ship are skipped by rule, not by
// name: user routines (system_key IS NULL), auto-derived descriptions (the
// leading "·" — rebuilt by the server), and the created_at-style stamps.
//
// Exit 0 when nothing FAILs, 1 otherwise.
// ============================================================================

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { LIVE_DB, CATALOG_TABLES } from './migrationLib.mjs';

const argv = process.argv.slice(2);
let dbPath = LIVE_DB, freshPath = null;
for (let i = 0; i < argv.length; i++) {
    if      (argv[i] === '--db')    dbPath = argv[++i];
    else if (argv[i] === '--fresh') freshPath = argv[++i];
}
if (!freshPath || !fs.existsSync(freshPath)) { console.error('Usage: diff-system.mjs --fresh <fresh.db> [--db <live.db>]'); process.exit(1); }
if (!fs.existsSync(dbPath)) { console.error(`Live DB not found: ${dbPath}`); process.exit(1); }

const Fresh = new DatabaseSync(freshPath, { readOnly: true });
const Live  = new DatabaseSync(dbPath,    { readOnly: true });

const _STAMP_COLUMNS = new Set(['created_at', 'updated_at', 'last_seen_at']);

// kind, the rows that ship, and the columns that identify a row across two installs
const _TABLES = {
    authz_command:    { kind: 'PRODUCT' },
    authz_role:       { kind: 'PRODUCT' },
    authz_role_grant: { kind: 'PRODUCT' },
    mode:             { kind: 'SHARED', fresh_keys_only: true },   // the user adds modes of their own
    routine:          { kind: 'SHARED',
                        sql: 'SELECT * FROM routine WHERE system_key IS NOT NULL',
                        key: ['system_key'] },
    routine_action:   { kind: 'SHARED',
                        sql: `SELECT r.system_key, a.* FROM routine_action a
                              JOIN routine r ON r.routine_cid = a.routine_cid
                              WHERE r.system_key IS NOT NULL`,
                        key: ['system_key', 'execution_order'] },
    // A system step's channels, audience and arguments, one row per step: a
    // changed set is the live box's preference (REVIEW), and whether the step
    // exists at all is routine_action's question, not theirs.
    routine_action_channel:  _stepChildren('routine_action_channel',
                                 `group_concat(c.channel, ',' ORDER BY c.channel)`),
    routine_action_audience: _stepChildren('routine_action_audience',
                                 `group_concat(c.kind || ':' || ifnull(c.role, '') || ':' || ifnull(c.user_cid, ''), ',' ORDER BY c.seq)`),
    routine_action_arg:      _stepChildren('routine_action_arg',
                                 `group_concat(c.name || '/' || ifnull(c.part, '') || '=' || ifnull(c.value, ''), ',' ORDER BY c.seq)`),
    holiday_set:      { kind: 'PRODUCT' },                          // nothing writes it but a migration
    thread_radio_service_dict: { kind: 'PRODUCT' },                 // nothing writes it but a migration
    special_date:     { kind: 'SHARED', fresh_keys_only: true },   // the user adds dates of their own
    range_:           { kind: 'SHARED', fresh_keys_only: true },   // the user adds Ranges of their own
    range_band:       { kind: 'SHARED', fresh_keys_only: true },
    sound:            { kind: 'SHARED', fresh_keys_only: true },   // the server records sounds of its own
    organizer_category: { kind: 'SHARED', fresh_keys_only: true }, // people add categories of their own
};

function _stepChildren(table, rows) {
    return {
        kind: 'SHARED',
        sql: `SELECT r.system_key, a.execution_order, ${rows} AS rows
                FROM routine_action a
                JOIN routine r ON r.routine_cid = a.routine_cid
                LEFT JOIN ${table} c ON c.routine_cid = a.routine_cid AND c.execution_order = a.execution_order
               WHERE r.system_key IS NOT NULL
               GROUP BY r.system_key, a.execution_order`,
        key: ['system_key', 'execution_order'],
    };
}

const _isDerived = (col, v) => col === 'description' && typeof v === 'string' && v.startsWith('·');

function _primaryKey(table) {
    return Fresh.prepare(`PRAGMA table_info("${table}")`).all()
        .filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name);
}

let failed = 0;

function _compare(table, Spec_) {
    const sql = Spec_.sql ?? `SELECT * FROM "${table}"`;
    const key = Spec_.key ?? _primaryKey(table);
    const keyOf = r => key.map(c => r[c]).join('|');
    const FRESH = new Map(Fresh.prepare(sql).all().map(r => [keyOf(r), r]));
    const LIVE  = new Map(Live.prepare(sql).all().map(r => [keyOf(r), r]));

    const lines = [];
    let fails = 0;
    for (const [k, r] of FRESH) if (!LIVE.has(k)) { fails++; lines.push(`  FAIL    fresh only  ${k}  ${JSON.stringify(r)}`); }
    if (!Spec_.fresh_keys_only)
        for (const [k, r] of LIVE) if (!FRESH.has(k)) { fails++; lines.push(`  FAIL    live only   ${k}  ${JSON.stringify(r)}`); }
    for (const [k, a] of FRESH) {
        const b = LIVE.get(k);
        if (!b) continue;
        const cols = Object.keys(a).filter(c => !_STAMP_COLUMNS.has(c) && !key.includes(c)
            && String(a[c]) !== String(b[c]) && !_isDerived(c, a[c]) && !_isDerived(c, b[c]));
        if (!cols.length) continue;
        const verdict = Spec_.kind === 'PRODUCT' ? 'FAIL  ' : 'REVIEW';
        if (Spec_.kind === 'PRODUCT') fails++;
        lines.push(`  ${verdict}  differs     ${k}  ` + cols.map(c => `${c}: ${JSON.stringify(a[c])} -> ${JSON.stringify(b[c])}`).join(', '));
    }
    failed += fails;
    console.log(`${table.padEnd(18)} ${Spec_.kind.padEnd(8)} ${lines.length ? lines.length + ' difference(s)' : 'clean'}`);
    for (const line of lines) console.log(line);
}

const catalog = new Set([...CATALOG_TABLES, 'schema_migrations']);
const seeded = Fresh.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all().map(r => r.name)
    .filter(t => !catalog.has(t) && Fresh.prepare(`SELECT count(*) c FROM "${t}"`).get().c > 0);

console.log(`Live DB:  ${dbPath}\nFresh:    ${freshPath}\n`);
for (const table of seeded) {
    if (_TABLES[table]) { _compare(table, _TABLES[table]); continue; }
    failed++;
    console.log(`${table.padEnd(18)} FAIL     a fresh install seeds this table and diff-system does not know it — classify it in _TABLES`);
}

console.log(failed ? `\n${failed} failure(s).` : '\nNo failures. REVIEW lines, if any, are the live box\'s own settings unless you decide otherwise.');
process.exit(failed ? 1 : 0);
