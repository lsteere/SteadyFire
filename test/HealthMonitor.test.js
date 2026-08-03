// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// HealthMonitor.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The bug these exist for: a fresh install reported subsystems it had simply
// never been given as BROKEN. The Thread border router — a documented-manual
// step — went red and fired an outage notification on every new box, and email
// was not reported at all, so a new user could not tell "never set up" from
// "silently failing".
//
// The rule under test is one rule, wherever it appears:
//
//   ★ NOT CONFIGURED IS NOT DOWN. Absence of a thing the user never asked for
//     is not a fault, must never alert, and must be visibly distinct from the
//     same subsystem being genuinely broken.
//
// _evaluate turns the probe's three-valued answer into the state a pip shows,
// so the probes are tested through it — a probe returning the right value that
// _evaluate then paints red would pass a narrower test and fail the user.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { HealthMonitor } from '../server/classes/managers/HealthMonitor.js';

// A monitor with no timer running and a fail_threshold of 1, so one bad probe
// is enough to declare down — the debounce is not what's under test here.
function monitor(App = {}) {
    return new HealthMonitor({ config: { health: { fail_threshold: 1 } }, ...App });
}

// Drive one subsystem through _evaluate and read back the state getStatus shows.
async function stateAfter(H, key, probeResult) {
    await H._evaluate(key, probeResult, false);
    return H.getStatus().find(Row => Row.key === key).state;
}

// ── email ────────────────────────────────────────────────────────────────────

test('★ email with no credentials is not_configured, never down', async () => {
    const H = monitor({
        Notification: {
            channelUnavailable: () => 'Email is not configured on this server',
            emailHealthy:       () => true,
        },
    });
    assert.equal(H._isEmailReady(), null);
    assert.equal(await stateAfter(H, 'email', H._isEmailReady()), 'not_configured');
});

test('email configured and believed working is up', async () => {
    const H = monitor({
        Notification: { channelUnavailable: () => null, emailHealthy: () => true },
    });
    assert.equal(H._isEmailReady(), true);
    assert.equal(await stateAfter(H, 'email', H._isEmailReady()), 'up');
});

test('★ email configured and REFUSING us is down — the case worth a red pip', async () => {
    // The distinction the whole subsystem exists to draw: credentials that are
    // absent are a non-event, credentials that are rejected are an outage.
    const H = monitor({
        Notification: { channelUnavailable: () => null, emailHealthy: () => false },
    });
    assert.equal(H._isEmailReady(), false);
    assert.equal(await stateAfter(H, 'email', H._isEmailReady()), 'down');
});

test('email with no Notification stack at all is not_configured', async () => {
    assert.equal(monitor()._isEmailReady(), null);
});

// ── the shared rule ──────────────────────────────────────────────────────────

test('★ INVARIANT: an indeterminate probe never alerts, for any subsystem', async () => {
    // null is the one answer that must be inert: it clears the failure count,
    // reports not_configured, and — the part that reached a real user — fires
    // nothing. The border router returned false instead of null on a box where
    // otbr-agent was never installed, and every new install got an outage
    // notification for hardware it did not have.
    for (const { key, alerting } of HealthMonitor.SUBSYSTEMS) {
        const fired = [];
        const H = monitor();
        H._fire = async (...args) => { fired.push(args); };

        // Down first, so a naive implementation has a transition to announce.
        await H._evaluate(key, false, alerting);
        fired.length = 0;

        await H._evaluate(key, null, alerting);
        assert.equal(H.getStatus().find(r => r.key === key).state, 'not_configured');
        assert.deepEqual(fired, [], `${key} alerted on an indeterminate probe`);
    }
});
