// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// WatchKind.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ A Watch and a Do Schedule share the `watch` table — a storage decision the
// user never agreed to. Filing schedules under "Watch" has come back repeatedly
// because the rule used to be written in two places and a THIRD consumer never
// learned it existed. It has one home now; this is what keeps it there.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { watchKindOf, isScheduleSql, WATCH_KIND, SCHEDULE_FIRE_MODE }
    from '../shared/WatchKind.js';

const clock  = { fire_mode: SCHEDULE_FIRE_MODE };
const device = { fire_mode: 'change' };

test('a record is a Schedule only when EVERY source fires on the clock', () => {
    assert.equal(watchKindOf([clock]),         WATCH_KIND.SCHEDULE);
    assert.equal(watchKindOf([clock, clock]),  WATCH_KIND.SCHEDULE);
    // One device condition and it is a Watch.
    assert.equal(watchKindOf([clock, device]), WATCH_KIND.WATCH);
    assert.equal(watchKindOf([device]),        WATCH_KIND.WATCH);
});

test('an empty schedule is not a schedule', () => {
    // Calling a half-built record a Schedule files it under a page its author
    // never opened.
    assert.equal(watchKindOf([]),        WATCH_KIND.WATCH);
    assert.equal(watchKindOf(null),      WATCH_KIND.WATCH);
    assert.equal(watchKindOf(undefined), WATCH_KIND.WATCH);
});

test('a source with no fire_mode at all is a device condition', () => {
    assert.equal(watchKindOf([{}]), WATCH_KIND.WATCH);
});

test('the SQL predicate expresses the same rule as the function', () => {
    // They sit a screen apart precisely so they cannot drift a repository apart.
    const sql = isScheduleSql('w');
    assert.match(sql, new RegExp(SCHEDULE_FIRE_MODE));
    assert.match(sql, /w\.watch_cid/);
    // The no-sources guard — COUNT(*) > 0 — must be present, or a watch with no
    // sources would satisfy "all sources are clock sources" vacuously and be
    // classified as a Schedule, contradicting watchKindOf.
    assert.match(sql, />\s*0/);
    // The caller supplies the alias; it must actually be used.
    assert.match(isScheduleSql('foo'), /foo\.watch_cid/);
});
