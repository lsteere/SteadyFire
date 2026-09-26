// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// dictFlags.test.js
// ============================================================================
// ★ THE FAILURE THIS CATCHES: a flag column created for one purpose quietly
// acquires a second. It happened repeatedly over months, and nothing detects it
// — the build is green, there is no type system, and the two meanings AGREE on
// every row that exists at the time, so even a manual read looks right. The bug
// arrives at the first row where the answers differ, which is a seeding
// migration written much later by someone who never saw the original intent.
//
// `user_interactive` is the worked example: it means "a PERSON physically
// operated the device" (origin attribution), and it is set on exactly
// LockState / OnOff / CurrentLevel — which are also exactly the attributes that
// deserve a UI control. So it reads like "earns a control", and was very nearly
// reseeded as one. That would have started attributing routine-driven changes
// to a person, corrupting the override machinery and the event history.
//
// Every boolean flag column in the three dict tables must have an entry in
// command/Catalog.js `_ATTR_` / `_CMD_` / `_EVENT_FLAG_MEANING` stating the
// question it answers — the one place a flag's meaning is written down. A new
// flag cannot be added meaning-less.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

import { _ATTR_FLAG_MEANING, _CMD_FLAG_MEANING, _EVENT_FLAG_MEANING }
    from '../server/classes/client/command/Catalog.js';

const ROOT       = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = path.join(ROOT, 'server', 'data', 'migrations');

const TABLES = {
    attribute_dict:      _ATTR_FLAG_MEANING,
    cluster_command_dict: _CMD_FLAG_MEANING,
    cluster_event_dict:   _EVENT_FLAG_MEANING,
};
const REGISTRY = {
    attribute_dict:       '_ATTR_FLAG_MEANING',
    cluster_command_dict: '_CMD_FLAG_MEANING',
    cluster_event_dict:   '_EVENT_FLAG_MEANING',
};

// ── schema ──────────────────────────────────────────────────────────────────
// Flag column = an integer column with a DEFAULT of 0 or 1. Reads the whole
// migration stream so a column added by a later ALTER is covered too.
function schemaFlags(table) {
    const found = new Set();
    for (const file of fs.readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql'))) {
        const sql = fs.readFileSync(path.join(MIGRATIONS, file), 'utf8');

        const create = new RegExp(`CREATE TABLE\\s+"?${table}"?\\s*\\(([\\s\\S]*?)\\n\\);`, 'i');
        const body   = sql.match(create)?.[1];
        if (body) {
            for (const part of body.split(',')) {
                const m = part.match(/^\s*"?(\w+)"?\s+integer\b/i);
                if (m && /DEFAULT\s+[01]\b/i.test(part)) found.add(m[1]);
            }
        }

        const alter = new RegExp(
            `ALTER TABLE\\s+"?${table}"?\\s+ADD COLUMN\\s+"?(\\w+)"?\\s+integer\\b[^;]*?DEFAULT\\s+[01]\\b`, 'gi');
        for (const m of sql.matchAll(alter)) found.add(m[1]);

        // A dropped column is gone from the schema, so it must also be gone
        // from the registry — files apply in order, so a later re-add wins.
        const drop = new RegExp(
            `ALTER TABLE\\s+"?${table}"?\\s+DROP COLUMN\\s+"?(\\w+)"?`, 'gi');
        for (const m of sql.matchAll(drop)) found.delete(m[1]);
    }
    return found;
}

// ── 1. coverage ─────────────────────────────────────────────────────────────
for (const [table, meaning] of Object.entries(TABLES)) {
    test(`every ${table} flag column has a stated meaning`, () => {
        const columns  = schemaFlags(table);
        assert.ok(columns.size > 0, `parsed no flag columns from ${table} — the parser broke`);

        for (const col of columns) {
            assert.ok(meaning[col],
                `${table}.${col} has no entry in ${REGISTRY[table]}.\n` +
                `A flag column must state the question it answers. See the header of Catalog.js —\n` +
                `and before reusing an existing flag instead: would you ever want a row where the\n` +
                `old answer and the new answer differ? If yes, it is a different field.`);
            assert.ok(meaning[col].means?.length > 20,
                `${table}.${col} has an empty or token meaning`);
        }

        for (const col of Object.keys(meaning)) {
            assert.ok(columns.has(col),
                `${REGISTRY[table]} names "${col}", ` +
                `which is not a flag column of ${table} — renamed or dropped?`);
        }
    });
}
