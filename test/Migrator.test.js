// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Migrator.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ Consolidation is the one migration decision that is destructive when wrong,
// and all three of its outcomes are silent failures if they land on the wrong
// database: running a baseline on a populated box trashes it, recording one on a
// half-migrated box leaves a schema nobody built, and refusing a box that was
// actually ready blocks a boot for no reason.
//
// The old squash was made to work by hand-emptying schema_migrations so the
// pre-migration adopt-at-head path would fire — which accepts ANY schema without
// checking. The rule below is what replaced that: adoption has to be earned by a
// ledger that proves it reached the superseded version.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Migrator } from '../server/classes/storage/Migrator.js';

// _planPending reads nothing off `this`, so a bare instance is enough.
const planner = Object.create(Migrator.prototype);
const plan    = (pending, appliedVersions) => planner._planPending(
    pending,
    new Map(appliedVersions.map(v => [v, { version: v }])),
    appliedVersions.length ? Math.max(...appliedVersions) : 0
);

const baseline = { version: 2001, name: 'baseline', file: '2001_baseline.sqlite.sql', supersedes: 33 };
const seed     = { version: 2002, name: 'seed',     file: '2002_seed.sqlite.sql',     supersedes: 33 };
const ordinary = { version: 2003, name: 'add-thing', file: '2003_add-thing.sql',      supersedes: null };

const epoch1 = Array.from({ length: 33 }, (_, i) => i + 1);

test('a fresh install RUNS the consolidation — that is what it is for', () => {
    const steps = plan([baseline, seed], []);
    assert.deepEqual(steps.map(s => s.run), [true, true]);
});

test('a database already past the superseded version RECORDS it, runs nothing', () => {
    const steps = plan([baseline, seed], epoch1);
    assert.deepEqual(steps.map(s => s.run), [false, false]);
});

test('a database stranded below the superseded version is REFUSED', () => {
    // The files that would carry it the rest of the way were pruned with the
    // epoch. Neither running nor skipping the baseline yields a correct schema,
    // so the only honest move is to stop and name the stepping stone.
    assert.throws(
        () => plan([baseline, seed], epoch1.slice(0, 20)),
        (err) => {
            assert.match(err.message, /v2\.1/);       // what could not be applied
            assert.match(err.message, /v1\.33/);      // what it needs first
            assert.match(err.message, /v1\.20/);      // where it actually is
            return true;
        });
});

test('landing exactly ON the superseded version is enough to adopt', () => {
    // Boundary: >= not >. A box at precisely v1.33 has done all the work the
    // consolidation reproduces, and must not be told to install anything.
    assert.deepEqual(plan([baseline], epoch1).map(s => s.run), [false]);
    assert.throws(() => plan([baseline], epoch1.slice(0, 32)));   // one short
});

test('ordinary migrations always run, whatever the ledger says', () => {
    // Only a file carrying @supersedes gets the adopt/refuse treatment. A normal
    // migration has no such claim, so it can only ever be executed.
    assert.deepEqual(plan([ordinary], []).map(s => s.run),     [true]);
    assert.deepEqual(plan([ordinary], epoch1).map(s => s.run), [true]);
    assert.deepEqual(plan([ordinary], [2001, 2002]).map(s => s.run), [true]);
});

test('a consolidation adopted mid-stream still lets later migrations run', () => {
    // The upgrade a live box actually takes: adopt 2001/2002, then apply 2003.
    const steps = plan([baseline, seed, ordinary], epoch1);
    assert.deepEqual(steps.map(s => s.run), [false, false, true]);
});
