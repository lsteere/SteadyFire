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

test('volume is never sent, so the hub keeps its own', () => {
    // playAudio takes a volume with NO documented range (YoLink runs 0-3 and
    // 0-5 elsewhere), so sending a percent could ask for 50 and get maximum.
    // Volume arrives later as LevelControl, where Matter's Speaker type puts it.
    assert.equal('volume' in speakerAudio({ Volume: 50 }), false);
});
