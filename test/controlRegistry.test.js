// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controlRegistry.test.js
// ============================================================================
// See RoutineParam.test.js for the convention; source-scanned like
// imports.test.js, since controls/index.js imports .jsx and so cannot be loaded
// under plain node.
//
// ★ A WRONG REGISTRY KEY IS SILENT. CONTROL_REGISTRY maps an endpoint type to a
// custom control, and a key that matches no type does not throw, warn, or build
// red — the lookup simply returns null and the device wears the generic icon.
// The control is written, imported, and dead, and the only symptom is "the new
// thermostat UI never showed up".
//
// The key USED to be the type NAME, which made that failure the default rather
// than the exception: the name is per-protocol, and three of the most numerous
// sensor types are spelled differently by Matter and YoLink —
//
//     67   WaterLeakDetector / LeakSensor
//     21   ContactSensor     / DoorSensor
//     263  OccupancySensor   / MotionSensor
//
// so a control registered under one spelling worked on half the fleet and was
// invisible on the other half. The key is now `Protocol.endpoint_type_id`, the
// actual primary key of endpoint_type_dict — which is only an improvement while
// something checks the keys are real ids, which is this file.
//
// Valid types are read from the migration stream (the schema's source of truth),
// not from a live database: the test has to pass on a fresh clone.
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
        // INSERT ... INTO "endpoint_type_dict" (...) VALUES ('Matter', 769, ...)
        const re = /INTO\s+"?endpoint_type_dict"?[^;]*?VALUES\s*\(\s*'([^']+)'\s*,\s*(\d+)/gi;
        for (const m of sql.matchAll(re)) seeded.add(`${m[1]}.${m[2]}`);
    }
    return seeded;
}

// The keys of the CONTROL_REGISTRY object literal, read from source.
function registryKeys() {
    const src   = fs.readFileSync(REGISTRY, 'utf8');
    const block = src.match(/export const CONTROL_REGISTRY\s*=\s*\{([\s\S]*?)\n\};/);
    assert.ok(block, 'CONTROL_REGISTRY object literal not found — did the shape change?');
    return [...block[1].matchAll(/^\s*'([^']+)'\s*:/gm)].map(m => m[1]);
}

test('the migration stream actually yields types to check against', () => {
    // Guards the test itself: if the regex stops matching, every assertion below
    // passes vacuously and the registry goes unchecked.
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
            `CONTROL_REGISTRY key '${key}' matches no seeded endpoint type. ` +
            `A control registered under a key that does not exist is silently dead.`);
    }
});

test('★ registry keys are Protocol.type_id, never a bare type name', () => {
    // The whole point of the re-key. A name slipping back in would compile,
    // look right, and quietly reintroduce the per-protocol collision.
    for (const key of registryKeys()) {
        assert.match(key, /^[A-Za-z]+\.\d+$/,
            `'${key}' is not a Protocol.endpoint_type_id key`);
    }
});

test('★ a type served by two protocols is registered under BOTH', () => {
    // The collision this key exists to prevent, asserted on the one type that
    // actually is served by two protocols today. Registering only 'Matter.770'
    // would leave 17 YoLink temperature sensors on the generic icon, with
    // nothing anywhere reporting it.
    const keys = registryKeys();
    const byId = new Map();
    for (const key of keys) {
        const [protocol, id] = key.split('.');
        if (!byId.has(id)) byId.set(id, new Set());
        byId.get(id).add(protocol);
    }
    const seeded = seededTypes();
    for (const [id, protocols] of byId) {
        // Which protocols seed this type id at all?
        const seededProtocols = [...seeded]
            .filter(k => k.endsWith(`.${id}`))
            .map(k => k.split('.')[0]);
        for (const p of seededProtocols) {
            assert.ok(protocols.has(p),
                `type ${id} is seeded for ${p} but no control is registered for '${p}.${id}' ` +
                `— the control works on the other protocol's devices and is invisible on ${p}'s.`);
        }
    }
});
