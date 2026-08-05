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
//
// ★★ The facts are now split BY OWNER: bleReadiness() answers for the host's
// radio, matterReadiness() for matterjs-server's ability to use it. Every
// invariant below survived that split — they moved to the function that owns
// them, which is the point. A status that names the wrong owner is a bug even
// when its colour is right.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    bleReadiness, matterReadiness, matterBleGaps, orderGaps, BLE_GAPS, MATTER_GAPS,
} from '../shared/CommissionReadiness.js';

// Matter's BLE half, all good — the only shape allowed to be clean.
const BLE_OK = {
    can_scan: true, middleware_ble: true, env_wired: true,
    adapter_chosen: true, adapter_present: true,
};

// A fully working Matter: link up, a network to hand out, BLE usable.
const READY = { link_up: true, wifi_credentials: true, ...BLE_OK };

// ============================================================================
// THE SPLIT — who owns which failure
// ============================================================================

test('★★ a healthy radio is NOT blamed for a broken Matter BLE deployment', () => {
    // THE MISATTRIBUTION BUG. Four of the six facts "Bluetooth" used to report
    // were about matterjs-server — its capability, its unit, its env file, what
    // it says. So a perfectly good controller showed a fault under a heading
    // that named the wrong owner, and the message read as nonsense: "Bluetooth
    // is off in the Matter server".
    // ⚠ The Matter facts are handed to bleReadiness ON PURPOSE. Asserting the
    // host reads 'up' when they are merely ABSENT proves nothing — it has to
    // ignore them when they are present and screaming, which is the only shape
    // the old code got wrong.
    const broken = { can_scan: false, middleware_ble: false, env_wired: false,
                     adapter_chosen: false, adapter_present: false };

    const host   = bleReadiness({ radio_powered: true, radio_tooling: true, ...broken });
    const matter = matterReadiness({ link_up: true, wifi_credentials: true, ...BLE_OK, ...broken });

    assert.equal(host.state, 'up', 'the Pi radio is fine and must say so');
    assert.deepEqual(host.gaps, [], 'and must not carry the middleware\'s problems');
    assert.equal(matter.state, 'degraded');
    assert.ok(matter.gaps.includes(BLE_GAPS.NO_CAPABILITY));
    assert.ok(matter.gaps.includes(BLE_GAPS.NOT_WIRED));
});

test('★ Matter BLE trouble is DEGRADED, never DOWN', () => {
    // The link is up and every commissioned device keeps working; what is lost
    // is adding new ones. Red here would cry wolf at a healthy house, and an
    // ignored monitor is the original bug.
    for (const broken of [
        { can_scan: false }, { middleware_ble: false }, { middleware_ble: null },
        { adapter_present: false },
    ]) {
        const Out = matterReadiness({ ...READY, ...broken });
        assert.notEqual(Out.state, 'down', JSON.stringify(broken));
        assert.equal(Out.state, 'degraded', JSON.stringify(broken));
    }
});

// ============================================================================
// HOST RADIO — bleReadiness
// ============================================================================

test('a powered radio is up, and that is the whole question it answers', () => {
    const Out = bleReadiness({ radio_powered: true });
    assert.equal(Out.state, 'up');
    assert.deepEqual(Out.gaps, []);
});

test('no controller is "not configured", not a fault', () => {
    // A host with no Bluetooth hardware has no problem to report.
    const Out = bleReadiness({ radio_powered: null });
    assert.equal(Out.state, 'not_configured');
    assert.deepEqual(Out.gaps, [BLE_GAPS.NO_RADIO]);
});

test('a powered-off radio is down and says so', () => {
    const Out = bleReadiness({ radio_powered: false });
    assert.equal(Out.state, 'down');
    assert.deepEqual(Out.gaps, [BLE_GAPS.RADIO_OFF]);
});

test('★ missing bluez blames the PACKAGE, not the hardware', () => {
    // Without bluez there is no bluetoothctl, so power is unknowable. Reporting
    // NO_RADIO here accused a Pi with a perfectly good controller, and pointed
    // the user at the one thing they could not fix.
    const Out = bleReadiness({ radio_tooling: false, radio_powered: null });
    assert.equal(Out.state, 'not_configured');
    assert.deepEqual(Out.gaps, [BLE_GAPS.NO_TOOLING]);
});

test('evidence beats inference — a radio in visible use outranks an unreadable one', () => {
    // bluetoothctl genuinely reports no default controller while another process
    // holds the adapter, so "cannot see it" must not become "it is not there"
    // in the middle of a working commission.
    assert.equal(bleReadiness({ radio_powered: null, ble_in_use: true }).state, 'up');
    assert.equal(bleReadiness({ radio_tooling: false, radio_powered: null, ble_in_use: true }).state, 'up');
});

test('but a definitively OFF radio is never overruled by that evidence', () => {
    // A radio we can positively see is off is also evidence, and it is fresher.
    const Out = bleReadiness({ radio_powered: false, ble_in_use: true });
    assert.equal(Out.state, 'down');
    assert.ok(Out.gaps.includes(BLE_GAPS.RADIO_OFF));
});

test('★ INVARIANT: no host fact combination yields a down radio with no reason', () => {
    const AXES = [true, false, null];
    let downs  = 0;

    for (const radio_powered of AXES)
    for (const radio_tooling of AXES)
    for (const ble_in_use of [true, false]) {
        const Facts = { radio_powered, radio_tooling, ble_in_use };
        const Out   = bleReadiness(Facts);
        if (Out.state !== 'down') continue;
        downs++;
        assert.ok(Out.gaps.length > 0, `down with no reason for ${JSON.stringify(Facts)}`);
    }

    assert.ok(downs > 0, 'the sweep never hit a down state — it proves nothing');
});

// ============================================================================
// MATTER'S USE OF BLUETOOTH — matterBleGaps
// ============================================================================

test('★ a powered radio alone is NOT enough — the whole original bug', () => {
    // Exactly the fresh-install shape: radio on, nothing else in place. The
    // radio is no longer even consulted here, which is the correction.
    const gaps = matterBleGaps({
        can_scan: false, middleware_ble: false, env_wired: false, adapter_chosen: false,
    });
    assert.ok(gaps.includes(BLE_GAPS.NO_CAPABILITY));
    assert.ok(gaps.includes(BLE_GAPS.NOT_WIRED));
    assert.ok(gaps.includes(BLE_GAPS.NO_ADAPTER));
});

test('a missing capability is never clean, even with everything else right', () => {
    // The silent killer: matter.js scans raw HCI, finds nothing, reports nothing.
    assert.deepEqual(matterBleGaps({ ...BLE_OK, can_scan: false }), [BLE_GAPS.NO_CAPABILITY]);
});

test('★ an unverifiable capability must not turn into a green tick', () => {
    // THE REGRESSION THIS GUARDS. can_scan used to come from `getcap`, which
    // lives in libcap2-bin — absent on some hosts. A definite false must stay a
    // gap no matter how healthy everything downstream looks, because a process
    // without CAP_NET_RAW scans and finds nothing, silently, forever.
    assert.deepEqual(matterBleGaps({ ...BLE_OK, can_scan: false }), [BLE_GAPS.NO_CAPABILITY]);
    // And an unreadable one still defers to the evidence rather than inventing a fault.
    assert.deepEqual(matterBleGaps({ ...BLE_OK, can_scan: null }), []);
});

test('★★ a chosen adapter that is GONE is caught, not believed', () => {
    // THE FALSE GREEN, observed on a real host: a USB dongle was selected
    // (hci1), then unplugged. config kept pointing at it, and matterjs-server
    // went on reporting bluetooth_enabled TRUE for an adapter that no longer
    // existed — so the pip was green while discovery found nothing.
    //
    // ⚠ Note middleware_ble is TRUE here. That flag means an id was ACCEPTED,
    // never that BLE works, and treating it as proof is what let this through.
    const gaps = matterBleGaps({ ...BLE_OK, adapter_present: false });
    assert.deepEqual(gaps, [BLE_GAPS.ADAPTER_MISSING]);
});

test('an unenumerable adapter list accuses nobody', () => {
    // null is "could not look" — a host without hciconfig must not be told its
    // adapter vanished. Only a definite absence accuses.
    assert.deepEqual(matterBleGaps({ ...BLE_OK, adapter_present: null }), []);
});

test('middleware BLE off is never clean, whatever the host says', () => {
    const gaps = matterBleGaps({ ...BLE_OK, middleware_ble: false, env_wired: false });
    assert.ok(gaps.includes(BLE_GAPS.NOT_WIRED));
});

test('a hand-wired unit is not scolded for the config it bypassed', () => {
    // BLE is genuinely running, but the unit has no EnvironmentFile because
    // someone passed --bluetooth-adapter directly. That is a fix, not a fault.
    assert.deepEqual(matterBleGaps({ ...BLE_OK, env_wired: false }), []);
});

test('a degraded state always carries a reason', () => {
    // Middleware off with nothing upstream to blame still names a gap — a
    // warning with no explanation is the failure this whole module replaced.
    assert.deepEqual(matterBleGaps({ ...BLE_OK, middleware_ble: false }), [BLE_GAPS.MIDDLEWARE_OFF]);
});

test('★ an unanswering middleware says so — it does not claim BLE is off', () => {
    // The shipped bug: getCommissionFacts threw, every fact came back missing,
    // and `middleware_ble: null` fell through every branch. Bluetooth went red
    // with an EMPTY gap list — no error, no card fault — on a box that was
    // commissioning devices fine. Unknown is a reason; silence is not.
    assert.deepEqual(matterBleGaps({ ...BLE_OK, middleware_ble: null }), [BLE_GAPS.MIDDLEWARE_UNKNOWN]);
});

test('★ INVARIANT: no fact combination degrades Matter without naming a reason', () => {
    // Exhaustive rather than illustrative, because the bug above was not a
    // wrong branch — it was a hole BETWEEN the branches, and only the whole
    // space proves there is no other one.
    const AXES = [true, false, null];
    let degraded = 0;

    for (const can_scan of AXES)
    for (const middleware_ble of AXES)
    for (const env_wired of AXES)
    for (const adapter_chosen of AXES)
    for (const adapter_present of AXES) {
        const Facts = { link_up: true, wifi_credentials: true,
                        can_scan, middleware_ble, env_wired, adapter_chosen, adapter_present };
        const Out   = matterReadiness(Facts);
        assert.notEqual(Out.state, 'down', `BLE trouble must never be down: ${JSON.stringify(Facts)}`);
        if (Out.state !== 'degraded') continue;
        degraded++;
        assert.ok(Out.gaps.length > 0, `degraded with no reason for ${JSON.stringify(Facts)}`);
    }

    assert.ok(degraded > 0, 'the sweep never hit a degraded state — it proves nothing');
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

test('everything good is the only shape allowed to be clean', () => {
    assert.deepEqual(matterReadiness(READY), { state: 'up', gaps: [] });
});

test('★ a live link is NOT enough — no credentials means nothing can be onboarded', () => {
    // The other green tick on the tester's Pi: matterjs-server connected, and
    // not one device could be commissioned.
    const Out = matterReadiness({ ...READY, wifi_credentials: false, thread_credentials: false });
    assert.equal(Out.state, 'degraded');
    assert.ok(Out.gaps.includes(MATTER_GAPS.NO_CREDENTIALS));
    assert.ok(Out.gaps.includes(MATTER_GAPS.NO_WIFI));
});

test('missing credentials are DEGRADED, never DOWN', () => {
    // Every already-commissioned device still works. Painting this red would
    // cry wolf at a healthy system, and an ignored monitor is the original bug.
    const Out = matterReadiness({ ...READY, wifi_credentials: false, thread_credentials: false });
    assert.notEqual(Out.state, 'down');
});

test('WiFi-only and Thread-only are both complete configurations', () => {
    // A home with no Thread devices is not missing anything. Demanding both
    // would nag every correctly-configured install forever.
    assert.deepEqual(
        matterReadiness({ ...READY, wifi_credentials: true, thread_credentials: false }),
        { state: 'up', gaps: [] },
    );
    assert.deepEqual(
        matterReadiness({ ...READY, wifi_credentials: false, thread_credentials: true }),
        { state: 'up', gaps: [] },
    );
});

test('a dead link subsumes everything it cannot report on', () => {
    // Credentials AND the BLE facts are equally unreadable through a dead link,
    // so neither is guessed at.
    const Out = matterReadiness({
        link_up: false, wifi_credentials: false, thread_credentials: false,
        can_scan: false, middleware_ble: false,
    });
    assert.equal(Out.state, 'down');
    assert.deepEqual(Out.gaps, [MATTER_GAPS.LINK_DOWN]);
});

test('Matter switched off reports nothing rather than faults', () => {
    assert.deepEqual(matterReadiness({ link_up: null }), { state: 'not_configured', gaps: [] });
});

test('unknown credentials are not absent credentials', () => {
    // Nulls must never be read as "missing" — that would fault a server whose
    // middleware simply had not answered yet.
    assert.deepEqual(
        matterReadiness({ ...READY, wifi_credentials: null, thread_credentials: null }),
        { state: 'up', gaps: [] },
    );
});
