// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Audio.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// These rules decide whether a siren sounds for ten minutes or for six seconds,
// and whether a shriek can be cut off. Both failure modes are silent: nothing
// throws when a duration is quietly dropped or a repeat quietly becomes zero —
// the house is just less loud than the user asked for, at the worst moment to
// find out. Each assertion pins a ⚠ rule stated in shared/Audio.js.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { playPlan, playCount, loopCount, preempts } from '../shared/Audio.js';
import { LEVEL } from '../shared/Severity.js';

test('duration belongs to loopable sounds, and is ignored by the rest', () => {
    assert.deepEqual(
        playPlan({ is_loopable: true, duration_ms: 600_000 }),
        { mode: 'until', count: 0, duration_ms: 600_000 },
    );
    // A chime asked to run for ten minutes plays ONCE rather than seaming its
    // strike 100 times — and must not fail, since a stale duration can arrive
    // from a routine authored when the sound was a different one.
    assert.deepEqual(
        playPlan({ is_loopable: false, duration_ms: 600_000 }),
        { mode: 'count', count: 1, duration_ms: null },
    );
});

test('a loopable sound with no duration still plays exactly once', () => {
    // This is what keeps an existing alert that plays alarm.wav sounding the
    // way it does today. A loopable sound is not a self-starting siren.
    assert.deepEqual(
        playPlan({ is_loopable: true }),
        { mode: 'count', count: 1, duration_ms: null },
    );
});

test('a duration that is not a positive number is not a duration', () => {
    for (const bad of [0, -1, null, undefined, NaN, Infinity, 'soon', {}]) {
        assert.equal(playPlan({ is_loopable: true, duration_ms: bad }).mode, 'count',
            `duration_ms=${String(bad)} should not produce an until-plan`);
    }
});

test('zero plays means once — clamping up is the only safe direction', () => {
    // ⚠ A 0 is always an untouched field or a leaked device dialect (YoLink
    // documents repeat:0 as "play once"). Reading it literally would swallow
    // an alarm silently, which is the one outcome this system must not have.
    assert.equal(playCount(0), 1);
    assert.equal(playCount(-5), 1);
    assert.equal(playCount(null), 1);
    assert.equal(playCount(undefined), 1);
    assert.equal(playCount('nonsense'), 1);
    assert.equal(playCount(NaN), 1);
});

test('a real repeat count survives, whole', () => {
    assert.equal(playCount(1), 1);
    assert.equal(playCount(3), 3);
    assert.equal(playCount('4'), 4);
    assert.equal(playCount(2.9), 2);   // floor — never round a play into existence
});

test('a duration becomes a clip COUNT, so the device cannot pace the loop', () => {
    // Found by playing a 200ms clip for 1s into ALSA's null sink, which
    // consumes instantly: with the loop bounded only by a wall-clock check and
    // stream backpressure, it wrote 140,410 clips — 449 MB — in that second.
    // A real sound card hid it behind a 64 KB pipe. Deriving the count from the
    // clip's own length is what makes the plan identical on every device.
    assert.equal(loopCount(1000, 200), 5);
    assert.equal(loopCount(600_000, 6000), 100);   // ten minutes of a 6s siren
});

test('a partial last cycle is finished, never cut', () => {
    // A seamless loop truncated mid-cycle is heard as a fault; overshooting by
    // part of one clip is not. So this rounds up.
    assert.equal(loopCount(700, 200), 4);
    assert.equal(loopCount(100, 200), 1);
});

test('a clip of no length yields one play, not an infinite loop', () => {
    // A malformed WAV divides to Infinity. Failing as one quiet sound is
    // survivable; spinning the loop forever is not.
    for (const bad of [0, -1, null, undefined, NaN, Infinity, 'x']) {
        assert.equal(loopCount(10_000, bad), 1, `clip_ms=${String(bad)} must not spin`);
    }
    for (const bad of [0, -1, null, undefined, NaN, 'x']) {
        assert.equal(loopCount(bad, 200), 1, `duration_ms=${String(bad)} should play once`);
    }
});

test('only an emergency preempts, and never another emergency', () => {
    assert.equal(preempts(LEVEL.EMERGENCY, LEVEL.NOTICE),  true);
    assert.equal(preempts(LEVEL.EMERGENCY, LEVEL.SERIOUS), true);
    assert.equal(preempts(LEVEL.EMERGENCY, LEVEL.NOMINAL), true);
    // Two emergencies are both worth hearing — the second queues.
    assert.equal(preempts(LEVEL.EMERGENCY, LEVEL.EMERGENCY), false);
    // Nothing below emergency ever cuts anything off.
    assert.equal(preempts(LEVEL.SERIOUS, LEVEL.NOMINAL), false);
    assert.equal(preempts(LEVEL.NOTICE,  LEVEL.NOMINAL), false);
    assert.equal(preempts(LEVEL.NOMINAL, LEVEL.NOMINAL), false);
});
