// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// dictFlags.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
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
// Two mechanical rules, both against command/Catalog.js `_ATTR_FLAG_MEANING` /
// `_CMD_FLAG_MEANING`, which is the one place a flag's meaning is written down
// (the schema is an immutable migration stream, so a column has no other home):
//
//   1. COVERAGE — every boolean flag column in the two dict tables has a
//      registry entry stating what question it answers. A new flag cannot be
//      added meaning-less.
//   2. PINNED READERS — for the flags WE invented, the set of files that
//      reference the column is pinned. Adding a reader means editing the
//      registry, which is the moment someone has to ask whether their new use
//      is the same question. Protocol/spec facts (is_writable, is_optional,
//      is_nullable, is_provisional) are coverage-only: they are inert
//      descriptions imported from the definitions, carry no curation decision,
//      and their generic names appear on unrelated tables (command ARGUMENTS
//      are also is_optional), so pinning them would cry wolf.
//
// Comments are stripped before scanning, so discussing a flag in prose is free;
// only real references are pinned.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

import { _ATTR_FLAG_MEANING, _CMD_FLAG_MEANING }
    from '../server/classes/client/command/Catalog.js';

const ROOT       = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = path.join(ROOT, 'server', 'data', 'migrations');
const REGISTRY   = path.join('server', 'classes', 'client', 'command', 'Catalog.js');

const SCAN_ROOTS = [
    path.join(ROOT, 'server', 'classes'),
    path.join(ROOT, 'client', 'src'),
    path.join(ROOT, 'shared'),
];

const TABLES = {
    attribute_dict:      _ATTR_FLAG_MEANING,
    cluster_command_dict: _CMD_FLAG_MEANING,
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

// ── source ──────────────────────────────────────────────────────────────────
function stripComments(src) {
    return src.replace(/\/\*[\s\S]*?\*\//g, ' ')
              .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function sourceFiles() {
    const out = [];
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walk(full);
            else if (/\.(js|jsx)$/.test(e.name)) out.push(full);
        }
    };
    for (const r of SCAN_ROOTS) if (fs.existsSync(r)) walk(r);
    return out;
}

const SOURCES = sourceFiles().map(f => ({
    rel:  path.relative(ROOT, f),
    code: stripComments(fs.readFileSync(f, 'utf8')),
})).filter(f => f.rel !== REGISTRY);   // the registry names every flag by definition

function actualReaders(flag) {
    const re = new RegExp(`\\b${flag}\\b`);
    return SOURCES.filter(f => re.test(f.code)).map(f => f.rel).sort();
}

// ── 1. coverage ─────────────────────────────────────────────────────────────
for (const [table, meaning] of Object.entries(TABLES)) {
    test(`every ${table} flag column has a stated meaning`, () => {
        const columns  = schemaFlags(table);
        assert.ok(columns.size > 0, `parsed no flag columns from ${table} — the parser broke`);

        for (const col of columns) {
            assert.ok(meaning[col],
                `${table}.${col} has no entry in ${table === 'attribute_dict' ? '_ATTR' : '_CMD'}_FLAG_MEANING.\n` +
                `A flag column must state the question it answers. See the header of Catalog.js —\n` +
                `and before reusing an existing flag instead: would you ever want a row where the\n` +
                `old answer and the new answer differ? If yes, it is a different field.`);
            assert.ok(meaning[col].means?.length > 20,
                `${table}.${col} has an empty or token meaning`);
        }

        for (const col of Object.keys(meaning)) {
            assert.ok(columns.has(col),
                `${table === 'attribute_dict' ? '_ATTR' : '_CMD'}_FLAG_MEANING names "${col}", ` +
                `which is not a flag column of ${table} — renamed or dropped?`);
        }
    });
}

// ── 2. pinned readers ───────────────────────────────────────────────────────
// suppress_routine exists on BOTH tables with different meanings, so a flag's
// declared readers are the union across the registries that name it.
const declared = new Map();
for (const meaning of Object.values(TABLES)) {
    for (const [flag, def] of Object.entries(meaning)) {
        if (def.pin_readers === false) { declared.set(flag, null); continue; }
        if (declared.get(flag) === null) continue;
        declared.set(flag, [...(declared.get(flag) ?? []), ...def.read_by]);
    }
}

for (const [flag, files] of declared) {
    if (files === null) continue;   // coverage-only (protocol/spec fact)
    test(`only declared files read ${flag}`, () => {
        assert.deepEqual(actualReaders(flag), [...new Set(files)].sort(),
            `The set of files referencing "${flag}" changed.\n` +
            `If you added a reader: does it ask the SAME question the registry states?\n` +
            `If not, it is a different field — derive a new one (is_telemetry ->\n` +
            `earns_control in managers/Device.js is the worked example). If it is the\n` +
            `same question, add the file to read_by in Catalog.js.`);
    });
}
