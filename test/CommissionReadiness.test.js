// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CommissionReadiness.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The bug these exist for: the System Monitor showed Bluetooth AND Matter UP,
// both with green ticks, on a server that could not commission a single device.
// Bluetooth asked one question — is the radio powered — and Matter asked one
// question — is the WebSocket connected. Both are true on every host that has
// ever failed this way.
//
// A wrong answer here is invisible in the worst way: it does not error, it
// reassures. So the assertions below are mostly about what must NOT be green.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    bleReadiness, matterReadiness, orderGaps, BLE_GAPS, MATTER_GAPS,
} from '../shared/CommissionReadiness.js';

// Everything good — the only shape allowed to be green.
const READY = {
    radio_powered: true, can_scan: true, middleware_ble: true,
    env_wired: true, adapter_chosen: true, ble_consumer: true,
};

test('green means a device could actually be commissioned right now', () => {
    const Out = bleReadiness(READY);
    assert.equal(Out.state, 'up');
    assert.deepEqual(Out.gaps, []);
});

test('★ a powered radio alone is NOT enough — the whole original bug', () => {
    // Exactly the fresh-install shape: radio on, nothing else in place.
    const Out = bleReadiness({
        radio_powered: true, can_scan: false, middleware_ble: false,
        env_wired: false, adapter_chosen: false,
    });
    assert.equal(Out.state, 'down');
    assert.ok(Out.gaps.includes(BLE_GAPS.NO_CAPABILITY));
    assert.ok(Out.gaps.includes(BLE_GAPS.NOT_WIRED));
});

test('a missing capability is never green, even with everything else right', () => {
    // The silent killer: matter.js scans raw HCI, finds nothing, reports nothing.
    const Out = bleReadiness({ ...READY, can_scan: false });
    assert.equal(Out.state, 'down');
    assert.deepEqual(Out.gaps, [BLE_GAPS.NO_CAPABILITY]);
});

test('middleware BLE off is never green, whatever the host says', () => {
    const Out = bleReadiness({ ...READY, middleware_ble: false, env_wired: false });
    assert.equal(Out.state, 'down');
    assert.ok(Out.gaps.includes(BLE_GAPS.NOT_WIRED));
});

test('no controller is "not configured", not a fault', () => {
    // A host with no Bluetooth hardware has no problem to report.
    const Out = bleReadiness({ radio_powered: null });
    assert.equal(Out.state, 'not_configured');
    assert.deepEqual(Out.gaps, [BLE_GAPS.NO_RADIO]);
});

test('a powered-off radio is down and says so', () => {
    const Out = bleReadiness({ ...READY, radio_powered: false, middleware_ble: false });
    assert.equal(Out.state, 'down');
    assert.ok(Out.gaps.includes(BLE_GAPS.RADIO_OFF));
});

test('indeterminate is not a gap — an unreadable fact accuses nobody', () => {
    // No getcap on the host: we cannot prove the capability either way. The
    // middleware reporting BLE up is the evidence that settles it.
    const Out = bleReadiness({ ...READY, can_scan: null });
    assert.equal(Out.state, 'up');
    assert.deepEqual(Out.gaps, []);
});

test('nothing consuming BLE reports the radio only, and invents no gaps', () => {
    // Installed with --no-matter: an unwired unit is not a problem anyone has.
    const Out = bleReadiness({
        radio_powered: true, can_scan: false, middleware_ble: false,
        env_wired: false, adapter_chosen: false, ble_consumer: false,
    });
    assert.equal(Out.state, 'up');
    assert.deepEqual(Out.gaps, []);
});

test('a hand-wired unit is not scolded for the config it bypassed', () => {
    // BLE is genuinely running, but the unit has no EnvironmentFile because
    // someone passed --bluetooth-adapter directly. That is a fix, not a fault.
    const Out = bleReadiness({ ...READY, env_wired: false });
    assert.equal(Out.state, 'up');
    assert.deepEqual(Out.gaps, []);
});

test('a red pip always carries a reason', () => {
    // Middleware off with nothing upstream to blame still names a gap — a red
    // pip with no explanation is the failure this whole module replaced.
    const Out = bleReadiness({ ...READY, middleware_ble: false });
    assert.equal(Out.state, 'down');
    assert.deepEqual(Out.gaps, [BLE_GAPS.MIDDLEWARE_OFF]);
});

test('★ an unanswering middleware is red but says so — it does not claim BLE is off', () => {
    // The shipped bug: getCommissionFacts threw, every fact came back missing,
    // and `middleware_ble: null` fell through every branch. Bluetooth went red
    // with an EMPTY gap list — no error, no card fault — on a box that was
    // commissioning devices fine. Unknown is a reason; silence is not.
    const Out = bleReadiness({ ...READY, middleware_ble: null });
    assert.equal(Out.state, 'down');
    assert.deepEqual(Out.gaps, [BLE_GAPS.MIDDLEWARE_UNKNOWN]);
});

test('★ INVARIANT: no combination of facts can produce a red pip with no gaps', () => {
    // Exhaustive rather than illustrative, because the bug above was not a
    // wrong branch — it was a hole BETWEEN the branches, and only the whole
    // space proves there is no other one.
    const AXES = [true, false, null];
    let downs  = 0;

    for (const radio_powered of AXES)
    for (const can_scan of AXES)
    for (const middleware_ble of AXES)
    for (const env_wired of AXES)
    for (const adapter_chosen of AXES) {
        const Facts = { radio_powered, can_scan, middleware_ble,
                        env_wired, adapter_chosen, ble_consumer: true };
        const Out   = bleReadiness(Facts);
        if (Out.state !== 'down') continue;
        downs++;
        assert.ok(Out.gaps.length > 0,
            `down with no reason for ${JSON.stringify(Facts)}`);
    }

    assert.ok(downs > 0, 'the sweep never hit a down state — it proves nothing');
});

test('gaps list in fix order, not discovery order', () => {
    assert.deepEqual(
        orderGaps([BLE_GAPS.NO_ADAPTER, BLE_GAPS.NO_CAPABILITY, BLE_GAPS.RADIO_OFF]),
        [BLE_GAPS.RADIO_OFF, BLE_GAPS.NO_CAPABILITY, BLE_GAPS.NO_ADAPTER],
    );
});

// ============================================================================
// MATTER — the destination half
// ============================================================================

test('★ a live link is NOT enough — no credentials means nothing can be onboarded', () => {
    // The other green tick on the tester's Pi: matterjs-server connected, and
    // not one device could be commissioned.
    const Out = matterReadiness({ link_up: true, wifi_credentials: false, thread_credentials: false });
    assert.equal(Out.state, 'degraded');
    assert.ok(Out.gaps.includes(MATTER_GAPS.NO_CREDENTIALS));
    assert.ok(Out.gaps.includes(MATTER_GAPS.NO_WIFI));
});

test('missing credentials are DEGRADED, never DOWN', () => {
    // Every already-commissioned device still works. Painting this red would
    // cry wolf at a healthy system, and an ignored monitor is the original bug.
    const Out = matterReadiness({ link_up: true, wifi_credentials: false, thread_credentials: false });
    assert.notEqual(Out.state, 'down');
});

test('WiFi-only and Thread-only are both complete configurations', () => {
    // A home with no Thread devices is not missing anything. Demanding both
    // would nag every correctly-configured install forever.
    assert.deepEqual(
        matterReadiness({ link_up: true, wifi_credentials: true, thread_credentials: false }),
        { state: 'up', gaps: [] },
    );
    assert.deepEqual(
        matterReadiness({ link_up: true, wifi_credentials: false, thread_credentials: true }),
        { state: 'up', gaps: [] },
    );
});

test('a dead link subsumes the credentials it cannot report on', () => {
    const Out = matterReadiness({ link_up: false, wifi_credentials: false, thread_credentials: false });
    assert.equal(Out.state, 'down');
    assert.deepEqual(Out.gaps, [MATTER_GAPS.LINK_DOWN]);   // no credential guesswork
});

test('Matter switched off reports nothing rather than faults', () => {
    assert.deepEqual(matterReadiness({ link_up: null }), { state: 'not_configured', gaps: [] });
});

test('unknown credentials are not absent credentials', () => {
    // Nulls must never be read as "missing" — that would fault a server whose
    // middleware simply had not answered yet.
    assert.deepEqual(
        matterReadiness({ link_up: true, wifi_credentials: null, thread_credentials: null }),
        { state: 'up', gaps: [] },
    );
});

// ============================================================================
// "I cannot see it" is not "it is not there"
// ============================================================================

test('★ missing bluez blames the PACKAGE, not the hardware', () => {
    // Without bluez there is no bluetoothctl, so power is unknowable. Reporting
    // NO_RADIO here accused a Pi with a perfectly good controller, and pointed
    // the user at the one thing they could not fix.
    const Out = bleReadiness({ radio_tooling: false, radio_powered: null });
    assert.equal(Out.state, 'not_configured');
    assert.deepEqual(Out.gaps, [BLE_GAPS.NO_TOOLING]);
});

test('working BLE is never nagged about tooling it did not need', () => {
    // The middleware holding an adapter proves both that a radio exists and
    // that it works, whatever the host tools can or cannot tell us.
    const Out = bleReadiness({ ...READY, radio_tooling: false, radio_powered: null });
    assert.equal(Out.state, 'up');
    assert.deepEqual(Out.gaps, []);
});

test('★ an unverifiable capability must not turn into a green tick', () => {
    // THE REGRESSION THIS GUARDS. can_scan used to come from `getcap`, which
    // lives in libcap2-bin — absent on some hosts. A definite false must stay a
    // gap no matter how healthy everything downstream looks, because a process
    // without CAP_NET_RAW scans and finds nothing, silently, forever.
    assert.equal(bleReadiness({ ...READY, can_scan: false }).state, 'down');
    // And an unreadable one still defers to the evidence rather than inventing a fault.
    assert.equal(bleReadiness({ ...READY, can_scan: null }).state, 'up');
});

test('evidence beats inference — a proven-working radio outranks an unreadable one', () => {
    const Out = bleReadiness({ ...READY, radio_powered: null });
    assert.equal(Out.state, 'up');
});

test('but a definitively OFF radio is never overruled by the middleware', () => {
    // middleware_ble can lag reality; a radio we can positively see is off is a
    // hard fact and must win.
    const Out = bleReadiness({ ...READY, radio_powered: false });
    assert.equal(Out.state, 'down');
    assert.ok(Out.gaps.includes(BLE_GAPS.RADIO_OFF));
});
