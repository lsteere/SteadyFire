// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Shared.test.js
// ============================================================================
// The wire vocabulary. A duplicated value is a request that silently never
// matches its handler, and a member read on a frozen object that does not exist
// is `undefined` with no error.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    COMMANDS, EVENTS, ERRORS, ORIGIN, CAP, EVENT_TYPE, RETIRED_EVENT_TYPES,
} from '../shared/Shared.js';

// A vocabulary is only useful if two keys never share one value: the value is
// what travels, so a collision makes one of the two unreachable forever.
function assertUniqueValues(name, obj) {
    const values = Object.values(obj);
    const seen = new Map();
    for (const [k, v] of Object.entries(obj)) {
        assert.equal(seen.has(v), false,
            `${name}: ${k} and ${seen.get(v)} both = "${v}"`);
        seen.set(v, k);
    }
    assert.equal(new Set(values).size, values.length);
}

test('no two COMMANDS, EVENTS, ERRORS, ORIGINs or CAPs share a value', () => {
    assertUniqueValues('COMMANDS', COMMANDS);
    assertUniqueValues('EVENTS',   EVENTS);
    assertUniqueValues('ERRORS',   ERRORS);
    assertUniqueValues('ORIGIN',   ORIGIN);
    assertUniqueValues('CAP',      CAP);
});

test('event types are unique, like every other wire vocabulary here', () => {
    assertUniqueValues('EVENT_TYPE', EVENT_TYPE);
});

// ── retired spellings at the CALL SITES ─────────────────────────────────────
// Everything above proves the REGISTRIES are clean: nothing declares a retired
// value, nothing defaults to one. That is not where these survive.
//
// ★ THE FOSSILS THAT PROMPTED THIS PASSED EVERY TEST ABOVE. `ORIGIN.ALERT` was
// written at three call sites in this very directory. It is not a declared key,
// so it evaluated to `undefined` — a member read on a frozen object throws
// nothing — and the command under test received `{ origin: undefined }` while
// the test's own name went on claiming it was exercising an alert. Alongside it,
// 'alert' was passed as an `initiated_by`, which RETIRED_ORIGINS exists to
// forbid. Three migrations (2036/2037/2038) removed the subsystem; the spellings
// outlived it because a retired value is only ever checked against data flowing
// IN, never against the source spelling it.
//
// So these two read the tree, in the genre imports.test.js established: the rule
// is mechanical, and the thing it guards cannot be caught by importing anything.

const SRC_ROOTS = ['shared', 'server', 'client/src', 'test'];
const ROOT      = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// This file is its own counter-example: it must NAME the retired spelling in
// order to ban it. Excluded by path so the ban list can go on being written out.
const SELF = 'test/Shared.test.js';

function sourceLines() {
    const out = [];
    for (const r of SRC_ROOTS) {
        const dir = path.join(ROOT, r);
        if (!fs.existsSync(dir)) continue;
        (function walk(d) {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                const p = path.join(d, e.name);
                if (e.isDirectory()) { if (!/node_modules|dist/.test(p)) walk(p); }
                else if (/\.(jsx?|mjs)$/.test(e.name)) {
                    const file = path.relative(ROOT, p);
                    fs.readFileSync(p, 'utf8').split('\n').forEach((text, i) => {
                        out.push({ file, line: i + 1, text });
                    });
                }
            }
        })(dir);
    }
    return out;
}

const isComment = (text) => /^\s*(\/\/|\*|\/\*)/.test(text);

test('★★ every ORIGIN./EVENT_TYPE. reference in the tree resolves to a real key', () => {
    // The exact shape of the fossil: a member that reads as deliberate, names a
    // concept that once existed, and silently yields undefined. Cheap, and it
    // false-positives on nothing — either the key is declared or it is not.
    const bad = [];
    for (const { file, line, text } of sourceLines()) {
        if (isComment(text)) continue;
        for (const m of text.matchAll(/\b(ORIGIN|EVENT_TYPE)\.([A-Z_][A-Z0-9_]*)\b/g)) {
            const registry = m[1] === 'ORIGIN' ? ORIGIN : EVENT_TYPE;
            if (!(m[2] in registry)) bad.push(`${file}:${line} -> ${m[0]}`);
        }
    }
    assert.deepEqual(bad, [], `undeclared members (they evaluate to undefined):\n${bad.join('\n')}`);
});

test('* no code spells the word the alert teardown retired entirely', () => {
    // WHY SCOPED TO ONE RETIRED VALUE, not all of RETIRED_ORIGINS: 'schedule' is
    // retired only as an ORIGIN and remains ordinary vocabulary elsewhere
    // (WatchKind.SCHEDULE, Disableable's function names), so banning that string
    // outright would fail on correct code. The word below is different —
    // migrations 2036-2038 removed the subsystem AND its name, so in this
    // codebase the bare string is always a survivor.
    //
    // YoLink is excluded because there it is the VENDOR's device status enum
    // ("normal"/"alert") arriving off the wire: their word, not ours to retire.
    const [word] = RETIRED_EVENT_TYPES;                  // the ban list is the source
    const spelled = new RegExp(`['"]${word}['"]`);

    const bad = [];
    for (const { file, line, text } of sourceLines()) {
        if (isComment(text) || /yolink/i.test(file) || file === SELF) continue;
        if (/RETIRED_(ORIGINS|EVENT_TYPES)/.test(text)) continue;   // the ban list itself
        if (spelled.test(text)) bad.push(`${file}:${line} -> ${text.trim().slice(0, 100)}`);
    }
    assert.deepEqual(bad, [], `retired spelling still written:\n${bad.join('\n')}`);
});
