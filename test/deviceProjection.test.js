// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// deviceProjection.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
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
