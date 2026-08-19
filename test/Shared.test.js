// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Shared.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// The wire vocabulary — commands, events, errors, origins, capabilities — plus
// the message builders both sides construct with. A duplicated or renamed key
// here is a request that silently never matches its handler.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    COMMANDS, EVENTS, ERRORS, ORIGIN, RETIRED_ORIGINS, CAP, DAYS,
    isOrigin, userCan, canRun,
    EVENT_TYPE, LIVE_EVENT_TYPES, RETIRED_EVENT_TYPES, DEFAULT_EVENT_TYPE, isEventType,
    buildRequest, buildSuccess, buildError, buildProgress, buildEvent,
    formatPascalCase, formatDurationHMS,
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

test('a retired origin is never re-mintable', () => {
    // Kept so a surviving row can be named as retired rather than reported as a
    // rename that got away from us — but it must not come back as writable.
    for (const dead of RETIRED_ORIGINS) {
        assert.equal(isOrigin(dead), false, `${dead} is writable again`);
        assert.equal(Object.values(ORIGIN).includes(dead), false);
    }
});

test('isOrigin accepts every declared origin and nothing else', () => {
    for (const o of Object.values(ORIGIN)) assert.equal(isOrigin(o), true, o);
    assert.equal(isOrigin('made-up'), false);
    assert.equal(isOrigin(undefined), false);
    assert.equal(isOrigin(null), false);
});

test('the day bitmask matches Date.getDay() bit order', () => {
    // Shared by the server's day_of_week modifier and the client's day chips; a
    // shift here moves every schedule by a day.
    assert.equal(DAYS.SUNDAY,    1 << 0);
    assert.equal(DAYS.MONDAY,    1 << 1);
    assert.equal(DAYS.SATURDAY,  1 << 6);
    // All seven, or'd, occupy exactly seven bits.
    const all = Object.values(DAYS).reduce((m, b) => m | b, 0);
    assert.equal(all, 0b1111111);
});

test('a request and its response carry the SAME id', () => {
    // The id is how a reply finds its caller; builders exist so it cannot drift.
    const req = buildRequest('req-1', COMMANDS.WATCH_GET_ALL, { a: 1 });
    assert.deepEqual(req, { id: 'req-1', command: COMMANDS.WATCH_GET_ALL, params: { a: 1 } });
    assert.equal(buildSuccess('req-1').id, req.id);
    assert.equal(buildError('req-1', ERRORS.NOT_FOUND, 'gone').id, req.id);
    assert.equal(buildProgress('req-1', 'working').id, req.id);
});

test('success, error and progress are told apart by ONE field', () => {
    assert.equal(buildSuccess('1').success,  true);
    assert.equal(buildError('1', 'E', 'm').success, false);
    // Progress is neither — null, so `if (success)` and `if (!success)` both
    // skip it rather than one of them resolving the request early.
    assert.equal(buildProgress('1', 'm').success, null);
});

test('builders default their payloads rather than emitting undefined', () => {
    assert.deepEqual(buildRequest('1', 'c').params, {});
    assert.deepEqual(buildSuccess('1').data, {});
    assert.deepEqual(buildEvent(EVENTS.DEVICE_STATE_CHANGED).data, {});
    assert.deepEqual(buildError('1', 'CODE', 'msg').error, { code: 'CODE', message: 'msg' });
});

test('an event carries no id — it is broadcast, not a reply', () => {
    const ev = buildEvent(EVENTS.DEVICE_STATE_CHANGED, { x: 1 });
    assert.equal('id' in ev, false);
    assert.deepEqual(ev, { event: EVENTS.DEVICE_STATE_CHANGED, data: { x: 1 } });
});

test('an ungated control is visible; a gated one needs the capability', () => {
    const user = { caps: [CAP.READ], allowed_commands: [COMMANDS.WATCH_GET_ALL] };
    assert.equal(userCan(user, CAP.READ), true);
    assert.equal(userCan(user, CAP.SYSTEM_ADMIN), false);
    assert.equal(userCan(user, null), true);       // no capability named = ungated
    assert.equal(canRun(user, COMMANDS.WATCH_GET_ALL), true);
    assert.equal(canRun(user, COMMANDS.WATCH_CREATE), false);
    assert.equal(canRun(user, null), true);
});

test('a user with no resolved lists is denied, never allowed by default', () => {
    // Both gates are UI-only and the server re-checks — but a missing list must
    // still fail closed, or a pre-login render shows the admin menu.
    for (const u of [null, undefined, {}, { caps: null }, { caps: 'read' }]) {
        assert.equal(userCan(u, CAP.SYSTEM_ADMIN), false);
        assert.equal(canRun(u, COMMANDS.WATCH_CREATE), false);
    }
});

test('PascalCase spacing handles acronyms', () => {
    assert.equal(formatPascalCase('OnOff'), 'On Off');
    assert.equal(formatPascalCase('LevelControl'), 'Level Control');
    assert.equal(formatPascalCase('CarbonMonoxideConcentrationMeasurement'),
                 'Carbon Monoxide Concentration Measurement');
    assert.equal(formatPascalCase('OccupiedCoolingSetpoint'), 'Occupied Cooling Setpoint');
    // An acronym run keeps together: "RMSVoltage" must not become "R M S Voltage".
    assert.equal(formatPascalCase('RMSVoltage'), 'RMS Voltage');
    // Falsy in, falsy out — never the string "undefined".
    assert.equal(formatPascalCase(''), '');
    assert.equal(formatPascalCase(null), null);
});

test('a duration skips zero parts but is never empty', () => {
    assert.equal(formatDurationHMS(75), '1m 15s');
    assert.equal(formatDurationHMS(3600), '1h');
    assert.equal(formatDurationHMS(3661), '1h 1m 1s');
    assert.equal(formatDurationHMS(3605), '1h 5s');   // zero minutes omitted
    assert.equal(formatDurationHMS(0), '0s');
});

test('a nonsense duration reads as zero, not NaN', () => {
    assert.equal(formatDurationHMS(-5), '0s');
    assert.equal(formatDurationHMS(null), '0s');
    assert.equal(formatDurationHMS(undefined), '0s');
    assert.equal(formatDurationHMS('abc'), '0s');
    assert.equal(formatDurationHMS('90'), '1m 30s');  // numeric strings still work
});

// ── notification event types ────────────────────────────────────────────────
// The bug these pin was not a crash and produced no log line. The server
// defaulted a notification's event_type to 'alert' — a value the preference
// matrix has never offered — so the row was written, delivered, and stored under
// a key with no switch anywhere in the UI. It outlived the subsystem it was
// named for by three migrations, because nothing checked a string against a list
// that lived on the other side of the wire (in a .jsx the server cannot import).

test('★★ the default event type is one the system actually offers', () => {
    // THE assertion. 'alert' passes every other test in this file — it is a
    // string, it is unique, it is spelled consistently — and fails only this
    // one: is it a member of the set the preference matrix renders?
    assert.equal(isEventType(DEFAULT_EVENT_TYPE), true,
        `DEFAULT_EVENT_TYPE "${DEFAULT_EVENT_TYPE}" is not a declared event type`);
});

test('a retired event type is never writable again', () => {
    // The same rule RETIRED_ORIGINS carries: a survivor must read as retired,
    // not be quietly re-adopted as a current value.
    for (const retired of RETIRED_EVENT_TYPES) {
        assert.equal(isEventType(retired), false,
            `"${retired}" is retired but still declared as current`);
        assert.notEqual(DEFAULT_EVENT_TYPE, retired,
            `the default event type is the retired "${retired}"`);
    }
    assert.ok(RETIRED_EVENT_TYPES.includes('alert'),
        'alert must stay on the retired list — it names three migrations of history');
});

test('every live event type is a declared one, and the default is live', () => {
    for (const key of LIVE_EVENT_TYPES) {
        assert.equal(isEventType(key), true, `LIVE_EVENT_TYPES names undeclared "${key}"`);
    }
    // A default nothing emits would be as unreachable as 'alert' was.
    assert.ok(LIVE_EVENT_TYPES.includes(DEFAULT_EVENT_TYPE),
        'the default event type must be one the server actually emits');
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
