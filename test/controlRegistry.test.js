// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controlRegistry.test.js
// ============================================================================
// A service type wears a custom control when its endpoint_type_dict row names
// one (`control`) and CONTROL_REGISTRY has that name. Both mismatches are
// silent — a key nothing names is a control written, imported and dead; a name
// with no key is the generic icon on that type — and nothing else reports
// either.
//
// The names come from the migration stream, not a live DB — must pass on a
// fresh clone. Read as text: controls/index.js imports .jsx, which plain node
// cannot load.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT       = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY   = path.join(ROOT, 'client', 'src', 'controls', 'index.js');
const MIGRATIONS = path.join(ROOT, 'server', 'data', 'migrations');

// The comma-separated items of a SQL tuple body, quotes respected.
function sqlItems(body) {
    const items = [];
    let cur = '', quoted = false;
    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (c === "'") {
            if (quoted && body[i + 1] === "'") { cur += c; i++; continue; }
            quoted = !quoted;
        } else if (c === ',' && !quoted) {
            items.push(cur.trim()); cur = ''; continue;
        }
        cur += c;
    }
    items.push(cur.trim());
    return items;
}

// Every control name the stream gives a type — an UPDATE that sets it, or a
// consolidated seed's INSERT that carries the column.
function seededControls() {
    const names = new Set();
    for (const file of fs.readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql'))) {
        const sql = fs.readFileSync(path.join(MIGRATIONS, file), 'utf8');
        for (const m of sql.matchAll(/UPDATE\s+"?endpoint_type_dict"?\s+SET\s+"?control"?\s*=\s*'([^']+)'/gi)) {
            names.add(m[1]);
        }
        for (const m of sql.matchAll(/INTO\s+"?endpoint_type_dict"?\s*\(([^)]*)\)\s*VALUES\s*\((.*)\)\s*;/gi)) {
            const columns = sqlItems(m[1]).map(c => c.replace(/"/g, ''));
            const at = columns.indexOf('control');
            if (at === -1) continue;
            const value = sqlItems(m[2])[at];
            if (value?.startsWith("'")) names.add(value.slice(1, -1));
        }
    }
    return names;
}

function registryKeys() {
    const src   = fs.readFileSync(REGISTRY, 'utf8');
    const block = src.match(/export const CONTROL_REGISTRY\s*=\s*\{([\s\S]*?)\n\};/);
    assert.ok(block, 'CONTROL_REGISTRY object literal not found — did the shape change?');
    return [...block[1].matchAll(/^\s*'?([A-Za-z_]\w*)'?\s*:/gm)].map(m => m[1]);
}

test('★ CONTROL_REGISTRY and endpoint_type_dict.control name the same controls', () => {
    const seeded = seededControls();
    const keys   = registryKeys();
    assert.ok(keys.length > 0, 'registry is empty — the scan found no keys');
    assert.ok(seeded.size > 0, 'no type names a control — the migration scan is broken');
    for (const key of keys) {
        assert.ok(seeded.has(key),
            `CONTROL_REGISTRY key '${key}' is named by no endpoint type — silently dead.`);
    }
    for (const name of seeded) {
        assert.ok(keys.includes(name),
            `endpoint types wear control '${name}', which CONTROL_REGISTRY does not have — they show the generic icon.`);
    }
});
