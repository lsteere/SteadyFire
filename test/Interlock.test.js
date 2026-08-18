// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Interlock.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// An interlock is the only rule in the system whose job is to REFUSE, and every
// way of getting it wrong is silent in the same direction: the command goes
// through and a bolt is thrown into an open door frame. Nothing raises, nothing
// logs a fault, and the house looks like it did what it was told.
//
// That asymmetry is why these assertions exist at all. Each one pins a ⚠ or ★
// rule stated in shared/Interlock.js or shared/Shared.js, and each was checked
// by breaking the property deliberately and watching it go red.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { evaluateInterlocks } from '../shared/Interlock.js';
import { COMMAND_STATUS, isStepFailure } from '../shared/Shared.js';

/** "The door must read Closed." */
const closedRule = (over = {}) => ({
    target_cid:          'Matter.1.5.1.69.0',
    comparison_operator: 'eq',
    internal_value:      'Closed',
    enabled:             1,
    ...over,
});

// ── Fail-closed ─────────────────────────────────────────────────────────────

test('an unreadable target REFUSES — an unknown door is an open door', () => {
    // ★ The rule the whole feature rests on, and the reason there is no
    // dangling-flag column: an offline sensor, a sensor taken out of service,
    // one that has never reported, and one that was DELETED all arrive here as
    // a null value, and all four must refuse. Reading a stale last-known value
    // instead would let a lock latch on the word of a sensor dead for a week.
    for (const unknown of [null, undefined]) {
        assert.equal(evaluateInterlocks([closedRule()], () => unknown).blocked, true);
    }
});

test('the polarity is PERMIT-ON-MATCH, not block-on-match', () => {
    // Inverting these two reads the same to a skim and fails OPEN on every
    // unreadable sensor — the exact bug the test above cannot catch on its own.
    assert.equal(evaluateInterlocks([closedRule()], () => 'Closed').blocked, false);
    assert.equal(evaluateInterlocks([closedRule()], () => 'Open').blocked,   true);
});

test('an operator nobody recognises REFUSES', () => {
    // matchesCondition answers false for an unknown operator ("unknown operator
    // matches nothing, never everything"), and permit-on-match turns that into
    // a refusal. A typo in a rule must never widen what is allowed.
    const rule = closedRule({ comparison_operator: 'roughly' });
    assert.equal(evaluateInterlocks([rule], () => 'Closed').blocked, true);
});

// ── AND-ing ─────────────────────────────────────────────────────────────────

test('every enabled rule must pass — rows are AND-ed', () => {
    const rules = [
        closedRule(),
        closedRule({ target_cid: 'Matter.1.6.1.69.0', internal_value: 'Dry' }),
    ];
    const values = { 'Matter.1.5.1.69.0': 'Closed', 'Matter.1.6.1.69.0': 'Dry' };

    assert.equal(evaluateInterlocks(rules, cid => values[cid]).blocked, false);

    // One of two failing is enough. A guard that needed ALL of them to fail
    // would permit the command whenever a second rule was added.
    values['Matter.1.6.1.69.0'] = 'Wet';
    const verdict = evaluateInterlocks(rules, cid => values[cid]);
    assert.equal(verdict.blocked, true);
    assert.equal(verdict.target_cid, 'Matter.1.6.1.69.0');   // names the one that refused
});

test('a disabled rule is the ONLY way an interlock stops applying', () => {
    for (const off of [0, false]) {
        assert.equal(
            evaluateInterlocks([closedRule({ enabled: off })], () => null).blocked, false);
    }
    // No rules at all is not a refusal either — absence means unguarded.
    assert.equal(evaluateInterlocks([], () => null).blocked, false);
    assert.equal(evaluateInterlocks(null, () => null).blocked, false);
});

test('a numeric interlock compares as a number, not as text', () => {
    // Interlocks are not limited to binary sensors: a charger gated on panel
    // draw is the same shape. String comparison would make "9" >= "40" false
    // and "100" < "40" true — both wrong, and both wrong in the permissive
    // direction for one of the two operators.
    const underLimit = closedRule({ comparison_operator: 'lt', internal_value: '40' });
    assert.equal(evaluateInterlocks([underLimit], () => 9).blocked,   false);
    assert.equal(evaluateInterlocks([underLimit], () => 100).blocked, true);
});

// ── What the routine engine does with a refusal ─────────────────────────────

test('a refused command is a FAILED step; every other outcome keeps its old path', () => {
    // ★ The user's rule (2026-08-18): a blocked step is a failure and must obey
    // the action's "If this fails". This is the whole policy, and the risk it
    // guards against is the reverse — a refusal tallied as a step that ran,
    // reporting a lock as latched when the bolt never moved.
    assert.equal(isStepFailure(COMMAND_STATUS.SUPPRESSED_INTERLOCK), true);

    // ⚠ Behaviour of every pre-existing status is preserved EXACTLY. Adding one
    // of these to the failure set would start failing routines that have worked
    // for months — VERIFIED especially, which is what a state-verified command
    // returns on success.
    for (const ok of [COMMAND_STATUS.SENT, COMMAND_STATUS.VERIFIED,
                      COMMAND_STATUS.ALREADY_IN_STATE, COMMAND_STATUS.COMMAND_PENDING,
                      COMMAND_STATUS.SUPPRESSED_DISABLED, COMMAND_STATUS.SUPPRESSED_OVERRIDE]) {
        assert.equal(isStepFailure(ok), false, `${ok} must not fail a step`);
    }
});

test('an unrecognised status FAILS, but a missing one does not', () => {
    // ⚠ A gate added later is a failure until somebody classifies it — the same
    // fail-closed reading the interlock itself uses.
    assert.equal(isStepFailure('suppressed_something_new'), true);

    // ...while the paths that produce no status at all (a dry run, a group
    // fan-out reporting through its own settling) never sent anything to
    // classify, and must not be turned into failures by this.
    assert.equal(isStepFailure(undefined), false);
    assert.equal(isStepFailure(null),      false);
});
