// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Timer.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★★ THE BUG THAT PRODUCED THIS DESIGN BRICKED A LIVE HOUSE. The engine used to
// hold one setTimeout per armed entry. setTimeout takes a millisecond delay and
// silently coerces anything above 2^31-1 ms (~24.8 days) to **1 ms** — it does
// not throw and it does not clamp. A "sunrise on New Year's Day" schedule armed
// 138 days out fired instantly, re-armed, fired instantly, and wrote a setpoint
// to a real thermostat on every pass of the event loop. Millions of log rows.
//
// ★ THE MILLISECONDS WERE NEVER WANTED. Every entry point takes SECONDS or an
// absolute timestamp. The delay existed only because setTimeout demands one.
// Comparing absolute times against a tick removes the whole class: there is no
// delay to overflow, no offset computed months ahead to drift, and no handle to
// go stale on cancel.
//
// These tests are about the ENGINE's scheduling, so they drive the tick directly
// (_onTick) rather than waiting on wall-clock time — a test that sleeps for a
// real second to prove a one-second tick is testing setInterval, not this code.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Timer } from '../server/classes/routine/Timer.js';

// Timer only touches `app` for logging and broadcasts on these paths.
function harness() {
    const app = {
        Database: { all: async () => [], get: async () => null, run: async () => {} },
        broadcastEvent() {},
    };
    const realLog = console.log;
    console.log = () => {};
    const T_ = new Timer(app);
    return { T_, restore: () => { console.log = realLog; T_.shutdown(); } };
}

const inDays = (n) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);

test('★★ a countdown 138 days out is NOT due, and does not fire', async () => {
    // The whole bug in one assertion. Under the old design this callback ran
    // within a millisecond of being armed, and the caller's re-arm turned that
    // into a hot loop against real hardware.
    const H = harness();
    try {
        let fired = 0;
        H.T_.startCountdown('k', inDays(138), () => { fired++; });

        H.T_._onTick();
        assert.equal(fired, 0, 'a distant edge is simply not due yet');
        assert.equal(H.T_.getCountdownFireAt('k').slice(0, 10),
            inDays(138).toISOString().slice(0, 10),
            'and it still reports the date it was asked for');
    } finally { H.restore(); }
});

test('★ the horizon costs nothing — a year out is the same as a second out', () => {
    // Stated because the previous design DID care: the distance decided whether
    // the entry worked at all. Nothing computes a delay now, so a year and a
    // second are the same comparison.
    const H = harness();
    try {
        let far = 0, near = 0;
        H.T_.startCountdown('far',  inDays(365), () => { far++; });
        H.T_.startCountdown('near', new Date(Date.now() - 1), () => { near++; });
        H.T_._onTick();
        assert.equal(far, 0);
        assert.equal(near, 1, 'the due one fires, the distant one waits');
    } finally { H.restore(); }
});

test('a countdown fires once its time has passed', () => {
    const H = harness();
    try {
        let fired = 0;
        H.T_.startCountdown('k', new Date(Date.now() - 5_000), () => { fired++; });
        H.T_._onTick();
        assert.equal(fired, 1);
    } finally { H.restore(); }
});

test('★★ an ad-hoc timer fires ONCE, however many ticks pass while it runs', async () => {
    // ⚠ THE GUARD THAT REPLACES A CLEARED HANDLE, TESTED ON THE PATH THAT NEEDS
    // IT. _fireTimer reads its row, AWAITS the command, and only deletes the row
    // at line 721 — so a device that takes longer than a second to ack would
    // have the command re-sent on every tick until it answered. That is the
    // overflow's failure reached from the other direction, and it is invisible
    // on the countdown path (_fireCountdown deletes before its first await), so
    // asserting it there proved nothing — the first draft of this test did
    // exactly that and stayed green with the guard deleted.
    const H = harness();
    try {
        let sent = 0;
        let release;
        const acking = new Promise(r => { release = r; });
        H.T_._sendCommand = async () => { sent++; await acking; };

        H.T_.TIMER_MAP['Tmr.1'] = {
            timer_cid: 'Tmr.1', timer_type: 'adhoc', target_type: 'cluster',
            target_cid: 'Matter.f.1.1.6', action: 'off',
            fire_at: new Date(Date.now() - 1).toISOString(),
        };

        H.T_._onTick();
        await new Promise(r => setImmediate(r));
        H.T_._onTick();
        H.T_._onTick();
        assert.equal(sent, 1, 'three ticks, one command — the device is still acking');

        release();
        await acking;
    } finally { H.restore(); }
});

test('cancelling is deleting the row — there is no handle to go stale', () => {
    const H = harness();
    try {
        let fired = 0;
        H.T_.startCountdown('k', new Date(Date.now() - 1), () => { fired++; });
        assert.equal(H.T_.cancelCountdown('k'), true);
        assert.equal(H.T_.getCountdownFireAt('k'), null);
        H.T_._onTick();
        assert.equal(fired, 0, 'a cancelled countdown never fires');
    } finally { H.restore(); }
});

test('re-arming the same key replaces the previous edge', () => {
    // Two rows for one key would fire twice; the map makes that impossible, but
    // the old design needed a clearTimeout to get there.
    const H = harness();
    try {
        let a = 0, b = 0;
        H.T_.startCountdown('k', new Date(Date.now() - 1), () => { a++; });
        H.T_.startCountdown('k', new Date(Date.now() - 1), () => { b++; });
        H.T_._onTick();
        assert.equal(a, 0, 'the replaced callback is gone');
        assert.equal(b, 1);
    } finally { H.restore(); }
});

test('★ a slow fire does not hold up everything else due in the same tick', async () => {
    // Not awaited inside the scan: a speaker that takes ten seconds to finish
    // must not delay a light due in the same second.
    const H = harness();
    try {
        let fast = 0;
        H.T_.startCountdown('slow', new Date(Date.now() - 1), () => new Promise(() => {}));
        H.T_.startCountdown('fast', new Date(Date.now() - 1), () => { fast++; });
        H.T_._onTick();
        assert.equal(fast, 1, 'the fast one already ran');
    } finally { H.restore(); }
});

test('a throwing handler does not stop the others, or fire again', async () => {
    const H = harness();
    try {
        let ok = 0;
        H.T_.startCountdown('bad', new Date(Date.now() - 1), () => { throw new Error('boom'); });
        H.T_.startCountdown('ok',  new Date(Date.now() - 1), () => { ok++; });
        H.T_._onTick();
        await new Promise(r => setImmediate(r));   // let the rejection settle
        assert.equal(ok, 1);
        H.T_._onTick();
        assert.equal(ok, 1, 'and nothing re-fires on the next tick');
    } finally { H.restore(); }
});

test('holds are driven by the same tick', () => {
    const H = harness();
    try {
        let fired = 0;
        H.T_.startHold('Wtch.1', 'Src.1', null, 0, () => { fired++; });
        H.T_._onTick();
        assert.equal(fired, 1, 'a zero-second hold is due immediately');
    } finally { H.restore(); }
});

test('shutdown drops what was armed, and the engine can start ticking again', () => {
    // ⚠ WHAT THIS DOES NOT PIN, STATED SO NOBODY TRUSTS IT FURTHER THAN IT GOES:
    // a leaked interval is invisible from here. shutdown() empties all three maps
    // too, so "nothing fires afterwards" stays true with the clearInterval
    // deleted, and `_tick` is set to null on that path either way — asserting
    // the field looks like proof and is not. Catching the leak would mean
    // reading Node's internal `_destroyed`, which is a worse trade than saying
    // so here. What IS pinned: the armed entries go, and the engine is left in a
    // state that can arm again.
    const H = harness();
    try {
        H.T_.startCountdown('k', new Date(Date.now() + 60_000), () => {});
        H.T_.shutdown();
        assert.deepEqual(H.T_.COUNTDOWN_MAP, {}, 'armed entries are dropped');

        let fired = 0;
        H.T_.startCountdown('k2', new Date(Date.now() - 1), () => { fired++; });
        assert.notEqual(H.T_._tick, null, 'and arming after shutdown ticks again');
        H.T_._onTick();
        assert.equal(fired, 1);
    } finally { H.restore(); }
});

test('the tick is started once, however much is armed', () => {
    // _ensureTick is called from every arming path; a second interval would mean
    // everything fires twice per second and one of them can never be cleared.
    const H = harness();
    try {
        H.T_.startCountdown('a', new Date(Date.now() + 60_000), () => {});
        const first = H.T_._tick;
        H.T_.startCountdown('b', new Date(Date.now() + 60_000), () => {});
        H.T_.startHold('Wtch.1', 'Src.1', null, 60, () => {});
        assert.equal(H.T_._tick, first, 'still the same one interval');
    } finally { H.restore(); }
});
