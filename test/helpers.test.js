// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// helpers.test.js
// ============================================================================
// See RoutineParam.test.js for the convention. These are the invariants of
// client/src/utils/helpers.js that other code silently depends on.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { newKey, commandLabel, paramValueLabel } from '../client/src/utils/helpers.js';

// The i18n lookup returns the key back when a string is unmapped, which is what
// makes commandLabel fall through to its spaced-words rule.
const t = (k) => k;

test('a key is never reused, whatever the prefix', () => {
    const prefixes = ['pr', 'sk', 'al', 'ak', 'ma'];
    const keys = [];
    for (let i = 0; i < 500; i++) keys.push(newKey(prefixes[i % prefixes.length]));
    assert.equal(new Set(keys).size, keys.length);
});

test('the counter is SHARED across prefixes — it does not restart per list', () => {
    // The bug this exists for: Do-schedule rows loaded from the server were
    // keyed by a per-mount useRef starting at 0, while rows added by the button
    // were keyed by a module counter — both spelling "pr-<n>". When the two
    // overlapped, patchRow edited two rows, deleteRow deleted two, and
    // expanding one opened both. A per-prefix counter reintroduces exactly that.
    const first = Number(newKey('pr').split('-')[1]);
    newKey('sk');
    newKey('al');
    const next  = Number(newKey('pr').split('-')[1]);
    assert.ok(next > first + 1,
        'a per-list counter would have handed "pr" the very next number again');
});

test('a key carries its prefix, which is a label and not an identity', () => {
    assert.match(newKey('pr'), /^pr-\d+$/);
    assert.notEqual(newKey('pr').split('-')[1], newKey('pr').split('-')[1]);
});

test('an identifier is spoken, not spelled', () => {
    // 'UnlockDoor' in front of a person is the thing the lock's own buttons
    // stopped doing; every string answer goes through the command rule.
    assert.equal(commandLabel('LockDoor', t), 'Lock Door');
    assert.equal(paramValueLabel('UnlockDoor', t), 'Unlock Door');
    assert.equal(commandLabel('', t), '');
});

test('a numeric answer passes through untouched', () => {
    // A setpoint is already readable — only strings are identifiers.
    assert.equal(paramValueLabel(73, t), 73);
    assert.equal(paramValueLabel(undefined, t), undefined);
});
