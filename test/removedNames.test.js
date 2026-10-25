// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// removedNames.test.js
// ============================================================================
// Every delete of a record a reference can point at must write its name to the
// removed-records ledger first (managers/RemovedNames.js). A delete path that
// forgets builds clean and works — the only symptom is a raw cid on a broken
// routine's reason line, months later, for that one kind of record.
//
// The deletable kinds are read from CidReferences.js AUTHORITIES, so a new
// authority is covered the day it is added. A delete is satisfied by a
// RemovedNames.record / recordNodeRemoval call in the lines above it, or by a
// `removed-names:` comment saying where it is named or why it is not a removal.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT   = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'server');

// How far above a DELETE the naming may sit — the same function, give or take.
const WINDOW = 25;

function authorityTables() {
    const src   = fs.readFileSync(path.join(SERVER, 'classes/storage/CidReferences.js'), 'utf8');
    const block = src.match(/const AUTHORITIES = Object\.freeze\(\{([\s\S]*?)\n\}\);/)[1];
    return [...block.matchAll(/table:\s*'(\w+)'/g)].map(m => m[1]);
}

function serverFiles() {
    const out = [];
    (function walk(dir) {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.name === 'node_modules' || e.name === 'migrations') continue;
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.name.endsWith('.js')) out.push(p);
        }
    })(SERVER);
    return out;
}

test('every delete of a referable record names it in RemovedNames first', () => {
    const tables = authorityTables();
    assert.ok(tables.length >= 10, `read ${tables.length} authority tables — the parse broke`);

    // MemberContainer deletes its table by interpolation; it is group and kit.
    const DELETE = new RegExp(`DELETE FROM\\s+(?:${tables.join('|')}|\\$\\{this\\._table\\})\\b`);
    const NAMED  = /RemovedNames\.record\(|recordNodeRemoval\(|removed-names:/;

    let sites = 0;
    const unnamed = [];
    for (const file of serverFiles()) {
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, i) => {
            if (!DELETE.test(line)) return;
            sites++;
            if (!NAMED.test(lines.slice(Math.max(0, i - WINDOW), i + 1).join('\n'))) {
                unnamed.push(`${path.relative(ROOT, file)}:${i + 1}`);
            }
        });
    }

    assert.ok(sites >= 15, `matched only ${sites} deletes — the detector has stopped matching`);
    assert.deepEqual(unnamed, [], 'a record is deleted without its name kept in RemovedNames');
});
