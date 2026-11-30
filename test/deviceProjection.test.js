// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// deviceProjection.test.js
// ============================================================================
// ★ THE BUG THIS EXISTS FOR. A device with one service used to have no name of
// its own: it borrowed its single service's. Deleting that rule meant finding
// every place that expressed it — and there were FOUR, in three layers:
//
//   client/src/utils/helpers.js      deviceLabel()        the display rule
//   server/.../managers/Device.js    setName()            the write path
//   server/.../managers/Device.js    getAll()             the LIST projection
//   server/.../command/Device.js     _assembleDevice()    the SINGLE projection
//
// The first three were found and fixed together. The fourth was missed because
// it spells the same condition with a different variable (`ordered_rows.length`
// rather than `services.length`), so it survived the grep that caught the others
// — and it is the one the DETAIL PAGE loads through. The result was a page hero
// showing the service's name beside a card showing the device's: the exact
// two-names-for-one-thing symptom the whole change existed to end, still live,
// in the one view most likely to be looked at first.
//
// A name is a property of the record. Nothing about how many CHILDREN a record
// has may enter into deciding it — that is what made one string do duty as two.
// Grepping for the condition is what failed here, because a condition can be
// spelled any number of ways; this asserts the SHAPE instead.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['server', 'shared', 'client/src'];
const SKIP = new Set(['node_modules', 'dist', 'build', '.git']);

function* sourceFiles(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* sourceFiles(full);
        else if (/\.(js|jsx)$/.test(entry.name)) yield full;
    }
}

// An object-literal `name:` whose value tests a `.length` — i.e. a record whose
// name is decided by a count of something. Deliberately narrow: it does not
// match `.length` anywhere else in a file, only in the value of a `name` key, so
// counting for any other purpose is untouched.
const NAME_BY_COUNT = /\bname:\s*[^,\n]*\.length\s*[><=]/;

test('a record NEVER takes its name from how many children it has', () => {
    const offenders = [];

    for (const dir of DIRS) {
        for (const file of sourceFiles(path.join(ROOT, dir))) {
            const lines = fs.readFileSync(file, 'utf8').split('\n');
            lines.forEach((line, i) => {
                if (line.trimStart().startsWith('//')) return;
                if (NAME_BY_COUNT.test(line)) {
                    offenders.push(`${path.relative(ROOT, file)}:${i + 1}  ${line.trim()}`);
                }
            });
        }
    }

    assert.deepEqual(offenders, [],
        `\nA name decided by a child count — a single-service device borrowing ` +
        `its service's name is how one string came to do duty as two:\n` +
        `${offenders.join('\n')}\n`);
});

// ============================================================================
// ★ ONE SHAPE, TWO GATHERERS.
//
// A device reaches a client two ways: the LIST (DeviceProjection.getAll, batched over
// every row) and the SINGLE fetch (_assembleDevice, one device with its own
// queries). Their gathering differs on purpose and always will. Their SHAPE
// must not, and for a long time it did — in six fields:
//
//   is_new, date_commissioned   list only. A single-device refresh dropped them,
//                               so a freshly-commissioned device left the home
//                               page's setup queue the first time it was renamed.
//   last_seen                   single only.
//   is_bridge                   the list read the stored column; the single
//                               fetch derived a substitute, because its SELECT
//                               never asked for the column.
//   repeater_role               guarded on is_thread in one, on node in the other.
//   importance fallback         a hardcoded 'notify' vs DEFAULT_RESPONSE.
//
// None of that is detectable by comparing outputs without a live database and
// both code paths running, which is why it survived. What IS checkable, and
// what actually makes the drift impossible, is that only ONE function builds
// the object — so the assertion is structural: nobody assembles a second one.
// ============================================================================

// Keys that appear ONLY in a real device's projection. `device_cid` is far too
// common (it is a parameter everywhere), and `primary_endpoint_cid` / `status` /
// `protocol` are shared with the SYNTHETIC containers — buildGroupDevice and
// buildKitDevice, which are deliberately exempt.
//
// ⚠ A GROUP AND A KIT ARE NOT PROJECTIONS OF A `device` ROW. They are device
// SHAPED so one card renders them, but they have no node and no hardware, so
// they carry no vendor identity, no battery, no commissioning — they are a
// smaller object on purpose, and holding them to this shape would mean
// inventing null hardware facts for things that have none. These two markers
// are what tells the two apart: neither synthetic builder names either.
const PROJECTION_MARKERS = ['date_commissioned:', 'vendor_name:'];

test('exactly ONE function builds the device POJO', () => {
    const offenders = [];

    for (const rel of ['server/classes/managers/DeviceProjection.js',
                       'server/classes/managers/Device.js',
                       'server/classes/client/command/Device.js']) {
        const src   = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const lines = src.split('\n');

        lines.forEach((line, i) => {
            if (!PROJECTION_MARKERS.some(m => line.includes(m))) return;
            // The builder itself is allowed to name these — it IS the shape.
            // Everything else naming them is a second copy of it.
            const before = lines.slice(Math.max(0, i - 120), i + 1).join('\n');
            if (/buildDevicePojo\s*\(\s*\{/.test(before)) return;
            offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
        });
    }

    assert.deepEqual(offenders, [],
        `\nA device POJO assembled outside buildDevicePojo. Two projections of ` +
        `one row drift silently — six fields did, and the one that bit took a ` +
        `new device out of the home page's setup queue:\n${offenders.join('\n')}\n`);
});
