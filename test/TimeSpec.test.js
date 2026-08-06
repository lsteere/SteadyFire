// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// TimeSpec.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// The time spec is one vocabulary read by three parties — the server resolves
// it, the client edits it, and the broken-record rule asks whether a record can
// fire at all. `needsSun` is the question the last two share, and getting it
// wrong is invisible: a schedule that silently never fires looks exactly like
// one that has not come round yet.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { normalizeSpec, needsSun, anyNeedsSun, parseSpec, curveNeedsSun } from '../shared/TimeSpec.js';

test('only sun events need the sun', () => {
    assert.equal(needsSun({ type: 'sunrise' }), true);
    assert.equal(needsSun({ type: 'sunset'  }), true);
    assert.equal(needsSun({ type: 'fixed', time: '06:00' }), false);
    assert.equal(needsSun(null), false);
});

test('a legacy bare "HH:MM" is a FIXED time, not a sun event', () => {
    // The stored shape predates the object form and still turns up in saved
    // rows. Reading one as a sun event would report every old schedule broken
    // the moment the home location was unset.
    assert.deepEqual(normalizeSpec('21:30'), { type: 'fixed', time: '21:30' });
    assert.equal(needsSun('21:30'), false);
});

test('parseSpec reads all three stored shapes and never throws', () => {
    assert.deepEqual(parseSpec('{"type":"sunset","offset_minutes":15}'),
        { type: 'sunset', offset_minutes: 15 });
    assert.deepEqual(parseSpec({ type: 'sunrise' }), { type: 'sunrise' });
    assert.deepEqual(parseSpec('07:15'), { type: 'fixed', time: '07:15' });
    assert.equal(parseSpec('not json at all'), null);
    assert.equal(parseSpec(null), null);
});

test('an UNREADABLE spec is not counted as needing the sun', () => {
    // ⚠ The whole point: a row we cannot parse is its own defect. Counting it
    // here would tell the user to set coordinates that cannot fix it — the same
    // mistake as calling an offline device "missing".
    assert.equal(anyNeedsSun(['garbage']), false);
    assert.equal(anyNeedsSun(['06:00', '{"type":"fixed","time":"07:00"}']), false);
    assert.equal(anyNeedsSun(['06:00', '{"type":"sunrise"}']), true);
    assert.equal(anyNeedsSun([]), false);
    assert.equal(anyNeedsSun(null), false);
});

test('ONE sun point among fixed ones is enough to need the location', () => {
    // ★★ The rule that matters most here. evaluateCurveRows DROPS the point it
    // cannot resolve and evaluates the rest, so requiring EVERY row to be a sun
    // row would leave the worst case unreported: a curve that still returns a
    // value, just the wrong one, with nothing anywhere looking broken.
    const mixed = [
        { from: { type: 'fixed', time: '06:00' }, value: 20 },
        { from: { type: 'sunset' },               value: 80 },
        { from: { type: 'fixed', time: '23:00' }, value: 5  },
    ];
    assert.equal(curveNeedsSun(mixed), true);
});

test('a curve of only fixed points never needs the location', () => {
    assert.equal(curveNeedsSun([
        { from: { type: 'fixed', time: '06:00' } },
        { from: '23:00' },
    ]), false);
    assert.equal(curveNeedsSun([]),   false);
    assert.equal(curveNeedsSun(null), false);
});

test('a curve row with no spec at all does not need the location', () => {
    // A half-built row is its own defect; sending the user to set coordinates
    // would not fix it.
    assert.equal(curveNeedsSun([{ value: 50 }, { from: null }]), false);
});
