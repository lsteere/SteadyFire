// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// RoutineParam.test.js
// ============================================================================
// THE CONVENTION, since this is the first test file:
//
//   • Runner is `node --test` (stdlib). Run every test with `npm test` from the
//     repo root. No framework, no dependency — CLAUDE.md's "as few third-party
//     packages as possible" leaves room for exactly one option and this is it.
//   • One file per module under test, named for it, living in test/.
//   • Only modules that load under plain node belong here: shared/ and
//     client/src/utils/ import nothing but each other — no React, no DOM, no
//     socket, no SQLite. A .jsx file cannot be imported and is out of scope
//     until its pure half moves to a .js sibling.
//
// WHAT EARNS A TEST. Not coverage — INVARIANTS. Every assertion below already
// existed as a sentence in a comment somewhere; a comment is a rule enforced by
// whoever remembers it, and this repo has repeatedly proved that isn't enough.
// The standing rule going forward: a bug fix ships with the assertion that
// would have caught it. That way each bug is spent once instead of recurring.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    isMark, referenceParams, referenceValue, hasParam, marksCommand,
    bindCommand, bindParams, routineDisplayName, runKey,
} from '../shared/RoutineParam.js';
import { buildCid }                        from '../shared/Utils.js';
import { ENTITY, isEntityPrefix, parseId } from '../shared/cid.js';

test('the mark is exact — ordinary text is not a question', () => {
    assert.equal(isMark('?'), true);
    assert.equal(isMark('??'), false);
    assert.equal(isMark('Where?'), false);
});

test('a caller value round-trips, and absence is undefined not null', () => {
    assert.equal(referenceValue(referenceParams(72)), 72);
    assert.equal(referenceValue(referenceParams('LockDoor')), 'LockDoor');
    assert.equal(referenceValue(referenceParams(null)), undefined);
    assert.equal(referenceValue(null), undefined);
    // null is a legitimate ANSWER for a nullable argument, and must stay
    // distinguishable from "no answer given" — which is what refuses the run.
    assert.equal(referenceValue('{"value":null}'), null);
});

test('an unbound mark returns null so the caller SKIPS rather than sending "?"', () => {
    const marked = '{"attribute_id":17,"value":"?"}';
    assert.deepEqual(bindParams(marked, 72), { attribute_id: 17, value: 72 });
    assert.equal(bindParams(marked, undefined), null);
    assert.equal(bindCommand({ action_type: 'command', command: '?' }, undefined), null);
});

test('unmarked rows pass through untouched', () => {
    // Safe to run over every action of every routine; the overwhelming
    // majority are untouched and cost one shallow scan.
    assert.deepEqual(bindParams('{"attribute_id":17,"value":68}', 72), { attribute_id: 17, value: 68 });
    assert.equal(bindCommand({ action_type: 'command', command: 'On' }, 'ignored'), 'On');
});

test('an ATTRIBUTE named "?" is not a question (asked of the row, not the column)', () => {
    // A write_attribute row stores its attribute's NAME in `command`.
    assert.equal(marksCommand({ action_type: 'command',         command: '?' }), true);
    assert.equal(marksCommand({ action_type: 'write_attribute', command: '?' }), false);
});

test('hasParam sees BOTH homes of the mark', () => {
    // A setpoint's mark sits in params; a lock's sits in the command column.
    assert.equal(hasParam([{ action_type: 'command', command: '?' }]), true);
    assert.equal(hasParam([{ params: '{"value":"?"}' }]), true);
    assert.equal(hasParam([{ params: '{"value":72}' }]), false);
});

test('binding ANSWERS the mark, never erases it', () => {
    // "…Setpoint (72)" would be indistinguishable from a routine that always
    // sets 72 — the one thing a reader needs to be able to tell apart.
    assert.equal(routineDisplayName('Cool To', true, 73), 'Cool To ?=73');
    assert.equal(routineDisplayName('Cool To', true), 'Cool To ?');
    assert.equal(routineDisplayName('Cool To', false), 'Cool To');
    // An auto-derived name already ends in the mark — the LAST "?" is the slot.
    assert.equal(routineDisplayName('Thermostat — Setpoint (?)', true, 72),
                 'Thermostat — Setpoint (?=72)');
});

test('the re-entrancy key separates one routine run at two values', () => {
    // Keyed on the routine alone, one of two time-frames running the same
    // routine at 72 and 73 would be silently dropped with only a log line.
    assert.notEqual(runKey('Routine.1', 72), runKey('Routine.1', 73));
    assert.equal(runKey('Routine.1', undefined), 'Routine.1');
});

test('buildCid mints only declared prefixes, and throws otherwise', () => {
    const cid = buildCid(ENTITY.WATCH_SOURCE);
    assert.equal(parseId(cid).type_id, ENTITY.WATCH_SOURCE);
    assert.equal(isEntityPrefix(ENTITY.WATCH_SOURCE), true);
    assert.equal(isEntityPrefix('NotARealEntity'), false);
    assert.throws(() => buildCid('NotARealEntity'));
});
