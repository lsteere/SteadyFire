// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SchemaVersion.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The epoch lives INSIDE the version integer, so every ordering guard in
// Migrator stays a plain integer comparison. That only holds while the encoding
// is a strict round trip and while epoch boundaries sort the way the guards
// assume — a v1.x database must compare as older than any v2.x one, or a box
// mid-upgrade adopts a baseline it never earned.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { epochOf, seqOf, encodeVersion, formatSchemaVersion, EPOCH_SPAN }
    from '../shared/SchemaVersion.js';

test('encode/decode is a round trip in every epoch', () => {
    for (const [epoch, seq] of [[2, 1], [2, 2], [2, 17], [3, 1], [9, 999], [12, 4]]) {
        const v = encodeVersion(epoch, seq);
        assert.equal(epochOf(v), epoch, `epoch of ${v}`);
        assert.equal(seqOf(v),   seq,   `seq of ${v}`);
    }
});

test('epoch 1 is the historical bare range, not an encoded one', () => {
    // The original stream was numbered before epochs existed and its ledger rows
    // were never renumbered, so v33 IS v1.33 — not v0.33 and not v1.1033.
    assert.equal(epochOf(33), 1);
    assert.equal(seqOf(33),   33);
    assert.equal(formatSchemaVersion(33), '1.33');
    assert.equal(encodeVersion(1, 33), 33);
    assert.equal(epochOf(EPOCH_SPAN - 1), 1);
});

test('a later epoch always sorts above every version of an earlier one', () => {
    // This is what lets Migrator's downgrade guard and "already past it" check
    // stay integer comparisons. If it ever failed, a box at the end of epoch 1
    // would read as NEWER than a fresh epoch 2 baseline.
    const lastOfEpoch1  = encodeVersion(1, EPOCH_SPAN - 1);
    const firstOfEpoch2 = encodeVersion(2, 1);
    assert.ok(lastOfEpoch1 < firstOfEpoch2);
    assert.ok(encodeVersion(2, EPOCH_SPAN - 1) < encodeVersion(3, 1));
});

test('display form is epoch.seq', () => {
    assert.equal(formatSchemaVersion(2001), '2.1');
    assert.equal(formatSchemaVersion(2002), '2.2');
    assert.equal(formatSchemaVersion(2033), '2.33');
    assert.equal(formatSchemaVersion(3001), '3.1');
});

test('an unmigrated database reports 0, never a fabricated epoch', () => {
    assert.equal(formatSchemaVersion(0),    '0');
    assert.equal(formatSchemaVersion(null), '0');
    assert.equal(epochOf(0), 0);
    assert.equal(seqOf(0),   0);
});
