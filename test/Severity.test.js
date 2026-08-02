// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Severity.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// Severity is derived on BOTH sides of the wire and never stored, so a drift
// here shows up as two screens disagreeing about the same record rather than as
// a crash. These assertions pin the rules the module's own header calls out.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    LEVEL, RESPONSE, DEFAULT_RESPONSE, OFFLINE_ALERT_KEY,
    SITUATIONS, CONFIGURABLE_SITUATIONS, COMPARISON_OPERATORS,
    levelOfResponse, situationsForNode, situationsForRecord,
    matchesCondition, resolveResponse, inheritResponse,
    severityOf, rollup, auditSituations,
} from '../shared/Severity.js';

test('every declared situation resolves to a level — the boot audit', () => {
    // Replaces the old proof that a 24-cell matrix was complete: a situation in
    // neither set would silently refuse to colour.
    assert.deepEqual(auditSituations(), []);
});

test('response maps one-to-one onto level, with no lookup table', () => {
    assert.equal(levelOfResponse(RESPONSE.IGNORE), LEVEL.NOMINAL);
    assert.equal(levelOfResponse(RESPONSE.SHOW),   LEVEL.NOTICE);
    assert.equal(levelOfResponse(RESPONSE.NOTIFY), LEVEL.SERIOUS);
    assert.equal(levelOfResponse(RESPONSE.WAKE),   LEVEL.EMERGENCY);
});

test('losing a setting makes the system NOISIER, never silently dark', () => {
    // An unreadable or missing value resolves to the default, not to 0.
    assert.equal(levelOfResponse(undefined), levelOfResponse(DEFAULT_RESPONSE));
    assert.equal(levelOfResponse('not-a-response'), levelOfResponse(DEFAULT_RESPONSE));
    assert.notEqual(levelOfResponse(undefined), LEVEL.NOMINAL);
    assert.equal(resolveResponse(null), DEFAULT_RESPONSE);
    assert.equal(resolveResponse({ importance: RESPONSE.WAKE }), RESPONSE.WAKE);
});

test('only Notify and Wake name an alert — Ignore and Show fire nothing', () => {
    assert.equal(OFFLINE_ALERT_KEY[RESPONSE.NOTIFY], 'node.offline');
    assert.equal(OFFLINE_ALERT_KEY[RESPONSE.WAKE],   'node.offline.critical');
    assert.equal(RESPONSE.IGNORE in OFFLINE_ALERT_KEY, false);
    assert.equal(RESPONSE.SHOW   in OFFLINE_ALERT_KEY, false);
});

test('a DISABLED device reports nothing — switching it off must not alarm', () => {
    // The third of device disable's three gates. Without it, silencing a device
    // would PRODUCE the alarm it was silenced to stop.
    assert.deepEqual(situationsForNode({ status: 0, enabled: 0 }), []);
    assert.deepEqual(situationsForNode({ status: 2, enabled: 1 }), [SITUATIONS.NODE_OFFLINE]);
    assert.deepEqual(situationsForNode({ status: 1, enabled: 1 }), []);
    assert.deepEqual(situationsForNode(null), []);
});

test('a record inherits the LOUDEST response of what it touches', () => {
    assert.equal(inheritResponse([RESPONSE.IGNORE, RESPONSE.WAKE, RESPONSE.SHOW]), RESPONSE.WAKE);
    assert.equal(inheritResponse([RESPONSE.IGNORE, RESPONSE.SHOW]), RESPONSE.SHOW);
    // Referencing nothing inherits nothing and falls to the default.
    assert.equal(inheritResponse([]), DEFAULT_RESPONSE);
    assert.equal(inheritResponse(undefined), DEFAULT_RESPONSE);
    // An unrecognised value must not outrank a real one.
    assert.equal(inheritResponse(['nonsense', RESPONSE.SHOW]), RESPONSE.SHOW);
});

test('an unknown situation contributes NOTHING, never a default level', () => {
    // This runs in the client render path: an unrecognised key must degrade to
    // "nothing shown", never to a blank screen or an invented level.
    assert.deepEqual(severityOf(['no.such.situation'], RESPONSE.WAKE),
                     { level: LEVEL.NOMINAL, situation_key: null });
    assert.equal(severityOf([], RESPONSE.WAKE).level, LEVEL.NOMINAL);
    assert.equal(severityOf(undefined, RESPONSE.WAKE).level, LEVEL.NOMINAL);
});

test('the worst situation wins, and says which one it was', () => {
    const worst = severityOf(
        [SITUATIONS.SUBSYSTEM_DEGRADED, SITUATIONS.NODE_OFFLINE], RESPONSE.WAKE);
    assert.equal(worst.level, LEVEL.EMERGENCY);
    assert.equal(worst.situation_key, SITUATIONS.NODE_OFFLINE);
});

test('a configurable situation takes its level from the response', () => {
    assert.equal(severityOf([SITUATIONS.NODE_OFFLINE], RESPONSE.IGNORE).level, LEVEL.NOMINAL);
    assert.equal(severityOf([SITUATIONS.NODE_OFFLINE], RESPONSE.WAKE).level,   LEVEL.EMERGENCY);
    // A display-only situation ignores the response entirely.
    assert.equal(severityOf([SITUATIONS.SUBSYSTEM_DOWN], RESPONSE.IGNORE).level, LEVEL.SERIOUS);
    // An opted-out subsystem is not a problem — this is what stops it alarming forever.
    assert.equal(severityOf([SITUATIONS.SUBSYSTEM_NOT_CONFIGURED], RESPONSE.WAKE).level,
                 LEVEL.NOMINAL);
});

test('the record situations are configurable, not constants', () => {
    // They were constants once; that discarded the inherited importance and
    // tinted a water-main watch like a porch-light one. Do not put them back.
    for (const key of [SITUATIONS.RECORD_DANGLING, SITUATIONS.TARGET_UNAVAILABLE,
                       SITUATIONS.RECORD_NOT_CONFIGURED, SITUATIONS.NODE_OFFLINE]) {
        assert.equal(CONFIGURABLE_SITUATIONS.has(key), true, key);
    }
});

test('rollup is MAX — the reason the scale is numeric', () => {
    assert.equal(rollup([LEVEL.NOMINAL, LEVEL.EMERGENCY, LEVEL.NOTICE]), LEVEL.EMERGENCY);
    assert.equal(rollup([]), LEVEL.NOMINAL);
    assert.equal(rollup(undefined), LEVEL.NOMINAL);
});

test('a dangling flag and an offline target are reported SEPARATELY', () => {
    const nodesOf = (cid) => (cid === 'dark' ? [{ status: 2, importance: RESPONSE.WAKE }] : []);
    const both = situationsForRecord({ is_dangling: 1 }, ['dark'], nodesOf);
    assert.equal(both.situations.includes(SITUATIONS.RECORD_DANGLING), true);
    assert.equal(both.situations.includes(SITUATIONS.TARGET_UNAVAILABLE), true);
    // The offline target's own response reaches the caller for the reason line.
    assert.equal(both.response, RESPONSE.WAKE);
});

test('an unknown operator matches NOTHING, never everything', () => {
    assert.equal(matchesCondition({ comparison_operator: 'wat', internal_value: 1 }, 1), false);
});

test('a missing value never matches', () => {
    assert.equal(matchesCondition({ comparison_operator: 'eq', internal_value: 1 }, null), false);
    assert.equal(matchesCondition({ comparison_operator: 'eq', internal_value: 1 }, undefined), false);
    // Non-numeric input to a numeric operator is false, not NaN-truthy.
    assert.equal(matchesCondition({ comparison_operator: 'gt', internal_value: 1 }, 'abc'), false);
});

test('the comparison vocabulary behaves as a watch source expects', () => {
    assert.equal(matchesCondition({ comparison_operator: 'eq',  internal_value: '1' }, 1), true);
    assert.equal(matchesCondition({ comparison_operator: 'ne',  internal_value: '1' }, 2), true);
    assert.equal(matchesCondition({ comparison_operator: 'gte', internal_value: 5 }, 5), true);
    assert.equal(matchesCondition({ comparison_operator: 'lt',  internal_value: 5 }, 5), false);
    const band = { comparison_operator: 'between', internal_value: 10, threshold_value: 20 };
    assert.equal(matchesCondition(band, 10), true);
    assert.equal(matchesCondition(band, 21), false);
    const out = { comparison_operator: 'outside', internal_value: 10, threshold_value: 20 };
    assert.equal(matchesCondition(out, 21), true);
    assert.equal(matchesCondition(out, 15), false);
    // Default operator is eq.
    assert.equal(matchesCondition({ internal_value: '7' }, 7), true);
});

test('every operator the vocabulary declares is actually implemented', () => {
    // A declared-but-unhandled operator would fall to the default branch and
    // match nothing — silently, for every watch using it.
    for (const op of COMPARISON_OPERATORS) {
        const rule = { comparison_operator: op, internal_value: 5, threshold_value: 10 };
        const matched = [1, 5, 7, 10, 99].some(v => matchesCondition(rule, v));
        assert.equal(matched, true, `${op} matched nothing at all`);
    }
});
