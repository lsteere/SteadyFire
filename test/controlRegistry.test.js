// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controlRegistry.test.js
// ============================================================================
// A CONTROL_REGISTRY key that matches no endpoint type is silent — the lookup
// returns null, the device wears the generic icon, and the control is written,
// imported and dead with nothing reporting it. Keys are `Protocol.type_id`
// because the type NAME differs per protocol (67 WaterLeakDetector/LeakSensor,
// 21 ContactSensor/DoorSensor, 263 OccupancySensor/MotionSensor), so a name key
// works on one protocol's devices and is invisible on the other's.
//
// Valid types come from the migration stream, not a live DB — must pass on a
// fresh clone. Source-scanned like imports.test.js: controls/index.js imports
// .jsx and cannot load under plain node.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT       = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY   = path.join(ROOT, 'client', 'src', 'components', 'controls', 'index.js');
const MIGRATIONS = path.join(ROOT, 'server', 'data', 'migrations');

// Every (protocol, endpoint_type_id) the migration stream seeds.
function seededTypes() {
    const seeded = new Set();
    for (const file of fs.readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql'))) {
        const sql = fs.readFileSync(path.join(MIGRATIONS, file), 'utf8');
        const re = /INTO\s+"?endpoint_type_dict"?[^;]*?VALUES\s*\(\s*'([^']+)'\s*,\s*(\d+)/gi;
        for (const m of sql.matchAll(re)) seeded.add(`${m[1]}.${m[2]}`);
    }
    return seeded;
}

function registryKeys() {
    const src   = fs.readFileSync(REGISTRY, 'utf8');
    const block = src.match(/export const CONTROL_REGISTRY\s*=\s*\{([\s\S]*?)\n\};/);
    assert.ok(block, 'CONTROL_REGISTRY object literal not found — did the shape change?');
    return [...block[1].matchAll(/^\s*'([^']+)'\s*:/gm)].map(m => m[1]);
}

// Guards the two below: if the scan stops matching they pass vacuously.
test('the migration stream actually yields types to check against', () => {
    const seeded = seededTypes();
    assert.ok(seeded.size > 50, `only ${seeded.size} seeded types found — scan is broken`);
    assert.ok(seeded.has('Matter.769'), 'Matter.769 (Thermostat) should be seeded');
});

test('★ every CONTROL_REGISTRY key is a real seeded endpoint type', () => {
    const seeded = seededTypes();
    const keys   = registryKeys();
    assert.ok(keys.length > 0, 'registry is empty — the scan found no keys');
    for (const key of keys) {
        assert.ok(seeded.has(key),
            `CONTROL_REGISTRY key '${key}' matches no seeded endpoint type — silently dead.`);
    }
});

test('★ a type served by two protocols is registered under BOTH', () => {
    // Registering only 'Matter.770' would leave 17 YoLink temperature sensors on
    // the generic icon with nothing reporting it.
    const seeded = seededTypes();
    const byId   = new Map();
    for (const key of registryKeys()) {
        const [protocol, id] = key.split('.');
        if (!byId.has(id)) byId.set(id, new Set());
        byId.get(id).add(protocol);
    }
    for (const [id, protocols] of byId) {
        const seededProtocols = [...seeded]
            .filter(k => k.endsWith(`.${id}`))
            .map(k => k.split('.')[0]);
        for (const p of seededProtocols) {
            assert.ok(protocols.has(p),
                `type ${id} is seeded for ${p} but no control is registered for '${p}.${id}'.`);
        }
    }
});
