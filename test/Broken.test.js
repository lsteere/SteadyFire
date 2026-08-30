// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Broken.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// "What is wrong with this watch or routine", asked by the cards AND by the
// System Monitor's inventory — one rule, two callers, opposite sides of the
// wire. The alternative (a server-side SQL re-expression) was rejected as
// guaranteed to drift; these assertions are what makes the single copy safe.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    brokenCauseCids, danglingCauseCids, unavailableCauseCids,
    referencedCids, brokenSituations, recordSituations, REASON_FIX,
} from '../shared/Broken.js';
import { SITUATIONS, RESPONSE, DEFAULT_RESPONSE } from '../shared/Severity.js';

// A protocol cid resolves to its node cid, which is how a target reaches the
// device whose response it inherits.
const EP   = 'Matter.12870094331232977000.5.1';
const NODE = 'Matter.12870094331232977000.5';

test('DELETED and OFFLINE stay apart — the conflation must not come back', () => {
    // Merging them reported a device that is merely offline as "missing", which
    // is only true of one that has left the fabric, and sent the user to re-add
    // a device sitting right there.
    const record = {
        watch_cid: 'Wtch.1',
        actions: [{ is_dangling: 1, dangling_cid: 'Rout.gone' }],
        unavailable_cids: [EP],
    };
    assert.deepEqual(danglingCauseCids(record),    ['Rout.gone']);
    assert.deepEqual(unavailableCauseCids(record), [EP]);

    const { situations, dangling, unavailable } = brokenSituations(record, [], []);
    assert.equal(situations.includes(SITUATIONS.RECORD_DANGLING), true);
    assert.equal(situations.includes(SITUATIONS.TARGET_UNAVAILABLE), true);
    assert.deepEqual(dangling,    ['Rout.gone']);
    assert.deepEqual(unavailable, [EP]);

    // Both causes, deduped, for callers that want the union.
    assert.deepEqual(brokenCauseCids(record).sort(), ['Rout.gone', EP].sort());
});

test('DELETED claims the reason line when a record is both', () => {
    // It is the permanent one, and the only one needing a human edit. The cids
    // named must be the ones the sentence is about.
    const record = {
        watch_cid: 'Wtch.1',
        source_count: 1, routine_count: 1,
        actions: [{ is_dangling: 1, dangling_cid: 'Rout.gone' }],
        unavailable_cids: [EP],
    };
    const out = recordSituations(record, [], []);
    assert.equal(out.reasonKey, 'watch.broken_orphaned');
    assert.deepEqual(out.causeCids, ['Rout.gone']);
});

test('OFFLINE alone gets the offline sentence and the offline cids', () => {
    const record = {
        watch_cid: 'Wtch.1', source_count: 1, routine_count: 1,
        unavailable_cids: [EP],
    };
    const out = recordSituations(record, [], []);
    assert.equal(out.reasonKey, 'watch.broken_offline');
    assert.deepEqual(out.causeCids, [EP]);
});

test('importance is inherited from what a record TOUCHES, not from what broke it', () => {
    // A record that does nothing has no broken device at all; inheriting only
    // from broken devices left it at the default, so a half-built watch on a
    // critical sensor read the same as one on a lamp.
    const record  = { watch_cid: 'Wtch.1', source_count: 1, routine_count: 0,
                      sources: [{ target_cid: EP }] };
    const devices = [{ node_cid: NODE, importance: RESPONSE.WAKE }];

    assert.deepEqual(referencedCids(record), [EP]);
    const out = recordSituations(record, devices, []);
    assert.deepEqual(out.situations, [SITUATIONS.RECORD_NOT_CONFIGURED]);
    assert.equal(out.response, RESPONSE.WAKE);
});

test('the SAME record reports ONE response however it happens to be wrong', () => {
    // It is one property of the record, so it is computed once, before any branch.
    const devices = [{ node_cid: NODE, importance: RESPONSE.WAKE }];
    const base    = { watch_cid: 'Wtch.1', sources: [{ target_cid: EP }] };

    const doesNothing = recordSituations({ ...base, source_count: 1, routine_count: 0 }, devices, []);
    const isBroken    = recordSituations({ ...base, source_count: 1, routine_count: 1,
                                           unavailable_cids: [EP] }, devices, []);
    assert.equal(doesNothing.response, isBroken.response);
});

test('a record referencing nothing inherits nothing and lands on the default', () => {
    const out = recordSituations({ watch_cid: 'Wtch.1', source_count: 0 }, [], []);
    assert.equal(out.response, DEFAULT_RESPONSE);
    assert.equal(out.reasonKey, 'watch.broken_no_source');
});

test('structural emptiness is reported before anything else', () => {
    const noSource = recordSituations({ watch_cid: 'Wtch.1', sources: [], routines: [] }, [], []);
    assert.equal(noSource.reasonKey, 'watch.broken_no_source');

    const noRun = recordSituations(
        { watch_cid: 'Wtch.1', sources: [{ target_cid: EP }], routines: [] }, [], []);
    assert.equal(noRun.reasonKey, 'watch.broken_no_routine');

    const noAction = recordSituations({ routine_cid: 'Rout.1', actions: [] }, [], []);
    assert.equal(noAction.reasonKey, 'cardroutine.broken_no_action');

    // All three are the same tunable situation; only the sentence differs.
    for (const r of [noSource, noRun, noAction])
        assert.deepEqual(r.situations, [SITUATIONS.RECORD_NOT_CONFIGURED]);
});

test('the counts projection and the detail projection agree', () => {
    // The inventory answers from a cheap counts query; the cards from full
    // records. A branch missing on one side means the inventory can never find
    // a record inert — which is exactly the projection it uses.
    const detail = { watch_cid: 'Wtch.1', enabled: 1,
                     sources:  [{ target_cid: EP, enabled: 0 }],
                     routines: [{ routine_cid: 'Rout.1', enabled: 1 }] };
    const counts = { watch_cid: 'Wtch.1', enabled: 1,
                     source_count: 1, enabled_source_count: 0,
                     routine_count: 1, enabled_routine_count: 1 };
    assert.equal(recordSituations(detail, [], []).reasonKey, 'watch.inert_sources');
    assert.equal(recordSituations(counts, [], []).reasonKey, 'watch.inert_sources');

    const runsOff = { watch_cid: 'Wtch.1', enabled: 1,
                      source_count: 1, enabled_source_count: 1,
                      routine_count: 2, enabled_routine_count: 0 };
    assert.equal(recordSituations(runsOff, [], []).reasonKey, 'watch.inert_routines');
});

test('an ABSENT list is structural, never "all disabled"', () => {
    // An empty or missing array must not be read as every item switched off.
    const healthy = { watch_cid: 'Wtch.1', enabled: 1,
                      source_count: 1, routine_count: 1,
                      sources: [{ target_cid: EP, enabled: 1 }] };
    assert.equal(recordSituations(healthy, [], []).reasonKey, null);
    assert.deepEqual(recordSituations(healthy, [], []).situations, []);
});

test('a record disabled AS A WHOLE is not also reported as inert', () => {
    // Already shown as a disable rather than a fault.
    const parked = { watch_cid: 'Wtch.1', enabled: 0,
                     source_count: 1, enabled_source_count: 0,
                     routine_count: 1, enabled_routine_count: 1 };
    assert.equal(recordSituations(parked, [], []).reasonKey, null);
});

test('a watch surfaces the causes of the routines it runs', () => {
    // The watch still fires — the routine just skips the dead step — so it is
    // not flagged on its own account, and transitivity is how it gets told.
    const routines = [{ routine_cid: 'Rout.1',
                        actions: [{ is_dangling: 1, dangling_cid: 'Matter.gone.9.1' }],
                        unavailable_cids: [EP] }];
    const watch = { watch_cid: 'Wtch.1', source_count: 1, routine_count: 1,
                    routine_cids: ['Rout.1'] };

    assert.deepEqual(danglingCauseCids(watch, routines), ['Matter.gone.9.1']);
    assert.deepEqual(unavailableCauseCids(watch, routines), [EP]);
    // A Map is accepted as well as an array — both sides index differently.
    const asMap = new Map(routines.map(r => [r.routine_cid, r]));
    assert.deepEqual(danglingCauseCids(watch, asMap), ['Matter.gone.9.1']);
    // Without the routine list there is nothing to walk, and that is not an error.
    assert.deepEqual(danglingCauseCids(watch), []);
});

test('causes are deduped across sources, actions and nested routines', () => {
    const routines = [{ routine_cid: 'Rout.1', unavailable_cids: [EP] }];
    const watch = { watch_cid: 'Wtch.1', routine_cids: ['Rout.1'], unavailable_cids: [EP] };
    assert.deepEqual(unavailableCauseCids(watch, routines), [EP]);
});

// ── A sun-based schedule with no home location ──────────────────────────────
// The record is built correctly and still cannot fire: nothing resolves
// "sunrise" until coordinates exist. It reports through the SAME situation as
// every other record that is live and has no effect — one tunable, several
// explanations — and only the reason line distinguishes it.

test('a sun schedule with no home location does nothing, and says which', () => {
    const watch = {
        watch_cid: 'Wtch.1', source_count: 1, routine_count: 1,
        needs_home_location: 1,
    };
    const r = recordSituations(watch, [], []);
    assert.deepEqual(r.situations, [SITUATIONS.RECORD_NOT_CONFIGURED]);
    assert.equal(r.reasonKey, 'broken.no_home_location');
});

test('the same schedule is clean once the location is set', () => {
    const watch = {
        watch_cid: 'Wtch.1', source_count: 1, routine_count: 1,
        needs_home_location: 0,
    };
    assert.deepEqual(recordSituations(watch, [], []).situations, []);
});

test('a STRUCTURAL emptiness outranks the missing location', () => {
    // A watch with no sources needs a source, whatever the sun is doing. Sending
    // the user to Server Config to fix a half-built record would be a wrong
    // instruction, not merely a less useful one.
    const watch = { watch_cid: 'Wtch.1', source_count: 0, needs_home_location: 1 };
    assert.equal(recordSituations(watch, [], []).reasonKey, 'watch.broken_no_source');
});

test('the missing location outranks a dark or deleted target', () => {
    // ★ Deliberate, and the reason the branch sits above brokenSituations():
    // dangling/unavailable mean the schedule RUNS and one step of it is dead,
    // while an unresolvable time means it never runs at all. The more total
    // failure claims the sentence.
    const watch = {
        watch_cid: 'Wtch.1', source_count: 1, routine_count: 1,
        needs_home_location: 1,
        is_dangling: 1, dangling_cid: 'Rout.gone',
        unavailable_cids: [EP],
    };
    assert.equal(recordSituations(watch, [], []).reasonKey, 'broken.no_home_location');
});

test('a broken schedule is as important as what it was built to act on', () => {
    // It HAS targets, unlike a half-built record, so it inherits their response
    // rather than landing on the default — a sunrise schedule on a critical
    // device must not read like one on a porch light.
    const devices = [{ node_cid: NODE, importance: 'wake' }];
    const watch   = {
        watch_cid: 'Wtch.1', source_count: 1, routine_count: 1,
        needs_home_location: 1,
        sources: [{ target_cid: EP }],
    };
    const r = recordSituations(watch, devices, []);
    assert.equal(r.reasonKey, 'broken.no_home_location');
    assert.notDeepEqual(r.response, DEFAULT_RESPONSE);
});

test('a routine gated on a sun-anchored Allow with no home location does nothing', () => {
    // This asserted the OPPOSITE until migration 2079, on the premise that only a
    // watch names a time. A routine can now be gated on an Allow schedule, and an
    // Allow anchored to sunrise/sunset cannot be placed on the clock without a
    // home location — so the gate never opens and the routine never runs on its
    // own, looking perfectly healthy the whole time.
    const routine = { routine_cid: 'Rout.1', action_count: 1, needs_home_location: 1 };
    const r = recordSituations(routine, [], []);
    assert.deepEqual(r.situations, [SITUATIONS.RECORD_NOT_CONFIGURED]);
    assert.equal(r.reasonKey, 'broken.no_home_location');
});

test('an empty routine outranks its missing location', () => {
    // Same ordering the watch and curve branches use: doing nothing at all is the
    // more total failure and claims the reason line.
    const routine = { routine_cid: 'Rout.1', action_count: 0, needs_home_location: 1 };
    assert.equal(recordSituations(routine, [], []).reasonKey, 'cardroutine.broken_no_action');
});


// ── Curves ─────────────────────────────────────────────────────────────────
// A curve is neither a watch nor a routine: no sources, nothing to run, no
// targets. It joined this rule rather than getting one of its own, so these
// assert that the watch/routine branches do not reach it and vice versa.

test('a curve with a sun point and no home location does nothing', () => {
    const curve = { curve_cid: 'Curve.1', row_count: 3, needs_home_location: 1 };
    const r = recordSituations(curve, [], []);
    assert.deepEqual(r.situations, [SITUATIONS.RECORD_NOT_CONFIGURED]);
    assert.equal(r.reasonKey, 'broken.no_home_location');
});

test('an empty curve outranks its missing location', () => {
    const curve = { curve_cid: 'Curve.1', row_count: 0, needs_home_location: 1 };
    assert.equal(recordSituations(curve, [], []).reasonKey, 'cardcurve.broken_no_rows');
});

test('a curve of fixed points is clean with no location set', () => {
    // ★ The rule that stops this reporting every curve on an unconfigured box:
    // only a curve that NAMES a sun event needs coordinates.
    const curve = { curve_cid: 'Curve.1', row_count: 4, needs_home_location: 0 };
    assert.deepEqual(recordSituations(curve, [], []).situations, []);
});

test('a curve reads row_count from its own rows when no count is projected', () => {
    // The card passes the detail shape; the inventory passes counts. Both must
    // find an empty curve empty.
    assert.equal(recordSituations({ curve_cid: 'Curve.1', rows: [] }, [], []).reasonKey,
        'cardcurve.broken_no_rows');
    assert.equal(recordSituations(
        { curve_cid: 'Curve.1', rows: [{ from: {} }], needs_home_location: 1 }, [], []).reasonKey,
        'broken.no_home_location');
});

test('a WATCH never takes a curve reason, and a curve never takes a watch one', () => {
    // The three families share one function; a record must only ever match its
    // own branch. A watch carrying row_count 0 is not an empty curve.
    const watch = { watch_cid: 'Wtch.1', source_count: 1, routine_count: 1, row_count: 0 };
    assert.deepEqual(recordSituations(watch, [], []).situations, []);

    const curve = { curve_cid: 'Curve.1', row_count: 1, source_count: 0 };
    assert.deepEqual(recordSituations(curve, [], []).situations, []);
});

test('a schedule and a curve report the SAME reason, so it can only be worded once', () => {
    // One fault, one fix, one sentence. Two keys would be two sentences waiting
    // to drift apart on two screens.
    const sched = recordSituations(
        { watch_cid: 'W', source_count: 1, routine_count: 1, needs_home_location: 1 }, [], []);
    const curve = recordSituations(
        { curve_cid: 'C', row_count: 1, needs_home_location: 1 }, [], []);
    assert.equal(sched.reasonKey, curve.reasonKey);
    assert.equal(REASON_FIX[sched.reasonKey], 'location');
});
