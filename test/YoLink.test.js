// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// YoLink.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The trap: YOLINK'S `repeat` COUNTS REPEATS, OURS COUNTS PLAYS. Their doc
// says "0 or null means not repeat", so `repeat: 0` sounds a tone ONCE. The
// canonical argument is a number of plays with a minimum of 1, so the adapter
// subtracts one at its own edge. Get it backwards and every sound in the house
// plays one extra time — a failure that throws nothing, logs nothing, and is
// only ever noticed by someone standing next to the speaker.
//
// The conversion lives in the adapter because it is a device dialect (CLAUDE.md:
// protocol-specific logic never leaves its own file), and shared/Audio.js states
// that adapters convert at their own edge. This file is what makes that edge
// testable — _PARAM_BUILDERS is pure, so it needs no cloud, no MQTT and no
// hardware to pin.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { YoLink } from '../server/classes/protocol/YoLink.js';
import { LEVEL }  from '../shared/Severity.js';

const speakerAudio = YoLink._PARAM_BUILDERS.speaker_audio;

test('the hub is sent the repeats it was asked for, not one more', () => {
    // Since migration 2018 the canonical Repeat counts repeats, exactly as
    // YoLink's playAudio does, so this number must survive the trip unchanged.
    assert.equal(speakerAudio({ Repeat: 1 }).repeat, 1);
    assert.equal(speakerAudio({ Repeat: 3 }).repeat, 3);
    // Absent, zero and nonsense all mean one sounding (shared/Audio.js
    // playCount), which is repeat 0 here — never a silent extra sounding.
    assert.equal(speakerAudio({}).repeat,             0);
    assert.equal(speakerAudio({ Repeat: 0 }).repeat,  0);
    assert.equal(speakerAudio({ Repeat: '' }).repeat, 0);
});

test('repeat cannot exceed what playAudio documents (0-10)', () => {
    assert.equal(speakerAudio({ Repeat: 11 }).repeat,  10);
    assert.equal(speakerAudio({ Repeat: 500 }).repeat, 10);
});

test('urgency picks the tone; the hub has no other sounds', () => {
    assert.equal(speakerAudio({ Urgency: LEVEL.NOMINAL   }).tone, 'Tip');
    assert.equal(speakerAudio({ Urgency: LEVEL.NOTICE    }).tone, 'Warn');
    assert.equal(speakerAudio({ Urgency: LEVEL.SERIOUS   }).tone, 'Alert');
    assert.equal(speakerAudio({ Urgency: LEVEL.EMERGENCY }).tone, 'Emergency');
    // A picklist sends its item_id as a string, and an out-of-range value is
    // clamped rather than left to index nothing — a tone is not optional.
    assert.equal(speakerAudio({ Urgency: '3' }).tone, 'Emergency');
    assert.equal(speakerAudio({ Urgency: 42  }).tone, 'Emergency');
});

test('On arrives with no arguments and still sounds', () => {
    // On is Play with everything defaulted — the same reading the Local adapter
    // gives it. A null value must never produce params the hub would reject.
    for (const value of [null, undefined, 'On']) {
        assert.deepEqual(speakerAudio(value), { tone: 'Alert', repeat: 0 });
    }
});

test('a message rides along only when there is one', () => {
    assert.equal(speakerAudio({ Message: 'Back door open' }).message, 'Back door open');
    // An empty message must be OMITTED, not sent blank: the hub speaks its
    // message after the tone, and an empty TTS request is a request to speak.
    assert.equal('message' in speakerAudio({ Message: '' }), false);
    assert.equal('message' in speakerAudio({}),              false);
});

test('a group holding a hub and a Pi speaker sounds both, each its own way', () => {
    // The mixed-group case, which is the whole reason "All Annunciators" can
    // hold both kinds. The two Plays have DISJOINT vocabularies for what to
    // play — Local takes a Sound (a filename, it owns a directory), YoLink
    // takes an Urgency (a tone, it has four and no filesystem) — and one params
    // object carries both. Each side reads its own and never sees the other's.
    //
    // ★ THE HUB GETS THE RIGHT TONE, NOT A FALLBACK. Before migration 2030 an
    // alert's urgency was not something the request could carry, so a Sound
    // arrived with no Urgency beside it and the hub landed on SERIOUS/Alert
    // whatever the alert was. Urgency now rides on every alert Play, so an
    // emergency sounds like one on the hub while the Pi plays the named file.
    const Emergency_ = speakerAudio({ Sound: 'klaxon.wav', Volume: 80, Urgency: LEVEL.EMERGENCY });
    assert.equal(Emergency_.tone, 'Emergency');
    // A file it cannot play and a volume scale it does not document are DROPPED,
    // not rejected: a hub that errored on a Sound would take the whole group
    // down with it, and a partial delivery is still somebody hearing.
    assert.equal('sound'  in Emergency_, false);
    assert.equal('volume' in Emergency_, false);

    // The spoken case, which is what every alert shipped today actually sends:
    // Message is the one argument BOTH understand, so both speak.
    const Spoken_ = speakerAudio({ Message: 'Water detected', Volume: 80, Urgency: LEVEL.SERIOUS });
    assert.equal(Spoken_.message, 'Water detected');
    assert.equal(Spoken_.tone,    'Alert');
});

test('volume is never sent, so the hub keeps its own', () => {
    // playAudio takes a volume with NO documented range (YoLink runs 0-3 and
    // 0-5 elsewhere), so sending a percent could ask for 50 and get maximum.
    // Volume arrives later as LevelControl, where Matter's Speaker type puts it.
    assert.equal('volume' in speakerAudio({ Volume: 50 }), false);
});

// ── The busy retry ──────────────────────────────────────────────────────────
// ★ THE HUB SAYS "020104 Device is busy, try again later" AND MEANS IT. Five
// live failures (2026-08-09/10) each cleared on their own within ~5-10s, while
// the retry budget was three attempts 1.2s apart — so every one of them was
// abandoned 2.4s in and handed YoLink's raw error code to whoever pressed Play.
// What "busy" means is still unknown; that it passes is what these pin.

test('the retry budget outlasts a busy window the device recovers from', () => {
    let elapsed = 0;
    for (let attempt = 1; attempt < YoLink.BUSY_MAX_ATTEMPTS; attempt++) {
        elapsed += YoLink.busyBackoffMs(attempt);
    }
    // The last attempt must land AFTER the slowest recovery actually observed.
    // Giving up early is the whole defect; a couple of extra seconds costs a
    // sound that arrives late, which is not the same thing as one that never
    // arrives at all.
    assert.ok(elapsed >= 8_000, `retries give up after ${elapsed}ms`);
});

test('each retry asks less often than the one before', () => {
    // Not decoration: the failure at 19:50:00.627 followed a send that had
    // already spent three retries on the same device — six requests in ten
    // seconds. A fixed short interval is fast enough to be part of what keeps a
    // busy device busy, so the gap has to grow.
    let previous = 0;
    for (let attempt = 1; attempt < YoLink.BUSY_MAX_ATTEMPTS; attempt++) {
        const wait = YoLink.busyBackoffMs(attempt);
        assert.ok(wait > previous, `retry ${attempt} waited ${wait}ms, no longer than ${previous}ms`);
        previous = wait;
    }
});

test('a busy device is retried to the budget, then the failure is told', async () => {
    // Drive the real loop with the real error text, only faster: the schedule is
    // pinned above, so this is about the COUNT and about a genuine failure still
    // reaching the caller. A retry that swallowed the error would leave a house
    // believing it had been told something.
    const backoff = YoLink.busyBackoffMs;
    YoLink.busyBackoffMs = () => 0;
    try {
        const Adapter = Object.create(YoLink.prototype);
        let attempts  = 0;
        Adapter._sendCommandOnce = async () => {
            attempts++;
            throw new Error('YoLink SpeakerHub.playAudio failed: 020104 Device is busy, try again later.');
        };
        await assert.rejects(() => Adapter._sendCommand({}, {}), /Device is busy/);
        assert.equal(attempts, YoLink.BUSY_MAX_ATTEMPTS);

        // A device that recovers mid-budget is not punished for the earlier
        // refusal — the play goes through and the caller never sees an error.
        let tries = 0;
        Adapter._sendCommandOnce = async () => {
            if (++tries < 3) throw new Error('020104 Device is busy, try again later.');
            return { ok: true };
        };
        assert.deepEqual(await Adapter._sendCommand({}, {}), { ok: true });

        // A failure that is NOT transient must not be retried at all: an
        // unsupported command is not going to start working on the third ask.
        let asked = 0;
        Adapter._sendCommandOnce = async () => {
            asked++;
            throw new Error('YoLink: unsupported command Off on cluster 6');
        };
        await assert.rejects(() => Adapter._sendCommand({}, {}), /unsupported command/);
        assert.equal(asked, 1);
    } finally {
        YoLink.busyBackoffMs = backoff;
    }
});

// ── battery threshold and sensor fault (migration 2046) ─────────────────────
// Both facts were arriving in every report and being dropped, because the
// adapter had nowhere to put them. What makes them worth pinning is that each
// one fails SILENTLY and in a way no log line would show: a transform that
// returns null leaves the attribute present and permanently unknown, which
// looks exactly like a sensor that has not reported yet.

const batLow = YoLink._TRANSFORMS.bat_low;

test('bat_low turns a level into the question a watch can actually ask', () => {
    // ★ THE POINT OF THE ATTRIBUTE. 47.12 already carries the percentage, and a
    // watch cannot match "is getting low" against it — a watch matches a VALUE.
    // So the threshold has to be crossed here, once, into a boolean.
    const arg = { at_or_below: 1 };
    assert.equal(batLow(0, arg), true);
    assert.equal(batLow(1, arg), true);
    assert.equal(batLow(2, arg), false);
    assert.equal(batLow(4, arg), false);
});

test('bat_low never guesses when the level is absent', () => {
    // ⚠ null is NOT false. Structure must not depend on a value being present
    // (the rule stated over _TRANSFORMS), and a missing reading reported as
    // "battery fine" is the one wrong answer a low-battery alert can give.
    assert.equal(batLow(null,      { at_or_below: 1 }), null);
    assert.equal(batLow(undefined, { at_or_below: 1 }), null);
    assert.equal(batLow('nonsense',{ at_or_below: 1 }), null);
});

test('the threshold comes from the definition, never from this file', () => {
    // Which level counts as low is a judgement about a device, so it lives in
    // the type JSON. A definition that forgets to say still has to be safe.
    assert.equal(batLow(2, { at_or_below: 3 }), true);
    assert.equal(batLow(2, {}),                 false);
    assert.equal(batLow(1, undefined),          true);
});

test('★ bool_token passes a REAL boolean through, which is why SensorFault reuses it', () => {
    // detectorError arrives as a JSON boolean, not a status token, so no new
    // primitive was added for it — `{"true": true}` makes the existing token
    // comparison an identity. If bool_token is ever "simplified" to assume a
    // string, LeakSensor's fault flag goes null forever and nothing complains.
    const f = YoLink._TRANSFORMS.bool_token;
    assert.equal(f(true,  { true: true }), true);
    assert.equal(f(false, { true: true }), false);
    assert.equal(f(null,  { true: true }), null);
    // and the original string-token use is untouched
    assert.equal(f('alert',  { true: 'alert' }), true);
    assert.equal(f('normal', { true: 'alert' }), false);
});

// The two wire shapes, verbatim from the live account (LeakSensor.getState) and
// from the report path the header over _stateObj describes: getState nests the
// readings under `state`, MQTT reports send `state` as a bare status string and
// hoist the readings to the root. `state.alarmState.detectorError` has to be
// found in BOTH. Note the leading `state.` is STRIPPED before the walk, so the
// leaf actually resolved is `alarmState.detectorError` — depth is not the risk
// here, the two shapes are: _stateObj picks which object holds the readings,
// and getting that wrong drops the flag on one path while the other looks fine.
const GET_STATE_SHAPE = {
    online: true,
    state: {
        alarmState: { stayError: false, detectorError: true, freezeError: false, reminder: false },
        battery: 1, state: 'normal', devTemperature: 23,
    },
};
const MQTT_REPORT_SHAPE = {
    state: 'alert',
    alarmState: { stayError: false, detectorError: true, freezeError: false, reminder: false },
    battery: 1,
    loraInfo: { signal: -46 },
};

function adapter() {
    return new YoLink({ log() {} }, {});
}

test('★★ a nested reading is found in BOTH wire shapes', () => {
    // ⚠ THE FAILURE THIS PREVENTS IS SILENT. _resolveField reading undefined
    // yields null, the attribute stays present and permanently unknown, and a
    // fault the device IS reporting reads as "nothing wrong" forever.
    const A_ = adapter();
    assert.equal(A_._resolveField(GET_STATE_SHAPE,   'state.alarmState.detectorError'), true);
    assert.equal(A_._resolveField(MQTT_REPORT_SHAPE, 'state.alarmState.detectorError'), true);
    // the battery the threshold reads comes off both shapes too
    assert.equal(A_._resolveField(GET_STATE_SHAPE,   'state.battery'), 1);
    assert.equal(A_._resolveField(MQTT_REPORT_SHAPE, 'state.battery'), 1);
});

test('the leak state still reads correctly in both shapes', () => {
    // Guarding the thing the new path sits next to: 'state.state' is special-
    // cased to the status enum, and a nested-path change must not disturb it.
    const A_ = adapter();
    assert.equal(A_._resolveField(GET_STATE_SHAPE,   'state.state'), 'normal');
    assert.equal(A_._resolveField(MQTT_REPORT_SHAPE, 'state.state'), 'alert');
});

test('a fault flag that is absent stays unknown rather than reading as OK', () => {
    const A_ = adapter();
    assert.equal(A_._resolveField({ state: { battery: 4 } }, 'state.alarmState.detectorError'), undefined);
    // ...and the transform turns that into null, never false
    assert.equal(YoLink._TRANSFORMS.bool_token(undefined, { true: true }), null);
});
