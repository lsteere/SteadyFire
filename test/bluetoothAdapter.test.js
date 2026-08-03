// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// bluetoothAdapter.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The bug: `bluetooth_adapter ?? 0` made "never chosen" identical to "chose
// adapter 0". On a Pi, which has exactly one adapter at index 0, that meant the
// Apply button — gated on the draft DIFFERING from the applied value — could
// never render, so the only action that turns Bluetooth on was unreachable. The
// card meanwhile decorated hci0 as active, so it looked finished.
//
// The single-adapter case below is the one that mattered and the one no amount
// of testing on a multi-adapter host would have caught.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    appliedAdapter, isAdapterDirty, isAdapterActive,
} from '../client/src/components/_bluetoothAdapter.js';

test('unset is null, and null is not adapter 0', () => {
    assert.equal(appliedAdapter({}),                          null);
    assert.equal(appliedAdapter({ bluetooth_adapter: null }),  null);
    assert.equal(appliedAdapter(undefined),                    null);
    assert.equal(appliedAdapter({ bluetooth_adapter: 0 }),     0);
    assert.equal(appliedAdapter({ bluetooth_adapter: 1 }),     1);
});

test('a non-numeric stored value is "nothing applied", not 0', () => {
    // Anything that isn't an integer index cannot be an applied adapter, and
    // must not be laundered into one.
    assert.equal(appliedAdapter({ bluetooth_adapter: 'hci0' }), null);
    assert.equal(appliedAdapter({ bluetooth_adapter: 1.5 }),    null);
});

test('★ a single-adapter host can always apply its only adapter', () => {
    // THE BUG, exactly: one adapter at index 0, nothing applied yet. The old
    // code compared 0 !== (undefined ?? 0) → false → no button, forever.
    const applied = appliedAdapter({});           // fresh install
    assert.equal(isAdapterDirty(0, applied), true);
});

test('nothing is active until something has actually been applied', () => {
    const applied = appliedAdapter({});
    assert.equal(isAdapterActive(0, applied), false);   // was true, falsely
    assert.equal(isAdapterActive(1, applied), false);
});

test('once applied, the applied row is the active one and re-applying is not offered', () => {
    const applied = appliedAdapter({ bluetooth_adapter: 0 });
    assert.equal(isAdapterActive(0, applied), true);
    assert.equal(isAdapterActive(1, applied), false);
    assert.equal(isAdapterDirty(0, applied), false);    // no change to apply
    assert.equal(isAdapterDirty(1, applied), true);     // switching hci0 → hci1
});

test('a second adapter behaves the same way once it is the applied one', () => {
    const applied = appliedAdapter({ bluetooth_adapter: 1 });
    assert.equal(isAdapterActive(1, applied), true);
    assert.equal(isAdapterDirty(1, applied), false);
    assert.equal(isAdapterDirty(0, applied), true);
});

test('no selection yet is never dirty — there is nothing to apply', () => {
    assert.equal(isAdapterDirty(null,      null), false);
    assert.equal(isAdapterDirty(undefined, 0),    false);
});
