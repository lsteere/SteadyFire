// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// routineTarget.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// _resolveActionTarget turns a stored target into the device an action actually
// reaches. Two of the three answers are SENTINELS resolved at execution time,
// and both exist for the same reason: the right device is not knowable when the
// row is written.
//
//   '@watch'   — whatever device fired this run.
//   '@speaker' — whatever the default speaker is RIGHT NOW.
//
// ★★ '@speaker' IS THE ANSWER TO A MIGRATION PROBLEM, and that is why it is
// pinned here. An `audio` alert action with target_cid NULL meant "the default
// speaker at fire time". Converting one into a routine `command` needs a target,
// and the derivation is outputEndpointId — a hash inside the Local adapter that
// no SQL expression reproduces. Migration 2031 hit this exact wall, answered it
// with a boot-time reconcile, and the reconcile was deleted a release later as a
// decoy. The sentinel needs no hash in SQL and no reconcile.
//
// ⚠ THE POINT IS THAT IT IS NOT CACHED. A baked cid would freeze the speaker
// that was default on migration day; the sentinel follows the setting. A test
// that only checked "it resolves to something" would pass against a cache.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Routine } from '../server/classes/routine/Routine.js';

// Only what _resolveActionTarget touches. Local.annunciatorClusterCid is the
// REAL derivation's entry point — stubbed to echo which output it was asked
// about, so a test can tell "asked again" from "answered from memory".
function resolver({ default_audio_device = 'hw:0,0', Local = undefined } = {}) {
    const Asked_ = [];
    const app = {
        config: { default_audio_device },
        Local: Local === undefined
            ? { annunciatorClusterCid: (id) => { Asked_.push(id); return id ? `Local.host.server.${id}.6` : null; } }
            : Local,
    };
    return { Rt_: new Routine(app), Asked_, app };
}

test('a normal target is returned untouched', () => {
    const { Rt_ } = resolver();
    assert.equal(
        Rt_._resolveActionTarget({ target_cid: 'Matter.1.2.3.6' }, {}),
        'Matter.1.2.3.6');
});

test("'@watch' resolves to the device that fired this run", () => {
    const { Rt_ } = resolver();
    assert.equal(
        Rt_._resolveActionTarget({ target_cid: '@watch' }, { source_cluster_cid: 'Matter.1.9.1.6' }),
        'Matter.1.9.1.6');
});

test("'@watch' with no firing device resolves to null, so the caller can skip", () => {
    // A manual run has no source. Guessing a device here would act on something
    // nobody named.
    const { Rt_ } = resolver();
    assert.equal(Rt_._resolveActionTarget({ target_cid: '@watch' }, {}), null);
});

test("★★ '@speaker' resolves through the adapter, from the CURRENT default", () => {
    const { Rt_, Asked_, app } = resolver({ default_audio_device: 'hw:1,0' });
    assert.equal(
        Rt_._resolveActionTarget({ target_cid: '@speaker' }, {}),
        'Local.host.server.hw:1,0.6');

    // ⚠ The setting changes; the next resolve must FOLLOW it. This is the whole
    // reason the sentinel beats a cid baked in by the migration.
    app.config.default_audio_device = 'hw:2,0';
    assert.equal(
        Rt_._resolveActionTarget({ target_cid: '@speaker' }, {}),
        'Local.host.server.hw:2,0.6');

    assert.deepEqual(Asked_, ['hw:1,0', 'hw:2,0'], 'the adapter is asked every time');
});

test("★ '@speaker' resolves to null when nothing can answer, never to a guess", () => {
    // Three ways to have no speaker, and all of them must skip the action
    // rather than send a Play at a cid nobody owns. Falling towards silence is
    // correct HERE precisely because the alternative is commanding a stranger.
    assert.equal(resolver({ default_audio_device: null }).Rt_
        ._resolveActionTarget({ target_cid: '@speaker' }, {}), null);

    assert.equal(resolver({ Local: undefined, default_audio_device: '' }).Rt_
        ._resolveActionTarget({ target_cid: '@speaker' }, {}), null);

    // Local adapter absent entirely (Matter-only install).
    assert.equal(resolver({ Local: null }).Rt_
        ._resolveActionTarget({ target_cid: '@speaker' }, {}), null);
});

test('an unknown @sentinel is NOT silently treated as a device', () => {
    // It comes back as itself, which then fails to resolve as a cid downstream
    // and is logged. The trap being avoided is a sentinel typo ('@speakers')
    // quietly becoming a literal target_cid that matches nothing and reports
    // success. Documents current behaviour so a future sentinel adds a branch
    // here rather than inventing a second dispatch.
    const { Rt_ } = resolver();
    assert.equal(Rt_._resolveActionTarget({ target_cid: '@speakers' }, {}), '@speakers');
});
