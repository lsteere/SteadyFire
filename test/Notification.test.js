// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Notification.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// Resolving a sound is where two bugs of the same family landed, three days
// apart, and both reached the user as the same sentence: "Sound not found in
// ./sounds: <something that was never a filename>".
//
// The shape is always a caller handing this a KIND where a NAME belongs. It
// cannot be caught by reading the call — 'chime' and 'file' are perfectly good
// strings — only by asking what the resolver does with them.
//
// Built with Object.create so the constructor's timers, mail transport and
// player stay out of it. What is under test is a pure lookup over a map.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Notification } from '../server/classes/notification/Notification.js';

// A resolver over a known library, with a configured default that is NOT the
// first entry — so "it returned the default" cannot be confused with "it
// returned whatever came first".
function resolver({ default_sound = 'chime.wav' } = {}) {
    const N = Object.create(Notification.prototype);
    N.App = { config: { sounds_dir: './sounds', default_sound } };
    N.SOUNDS = new Map([
        ['alarm.wav', { sound_id: 'alarm.wav', file_path: 'alarm.wav', is_loopable: 0 }],
        ['chime.wav', { sound_id: 'chime.wav', file_path: 'chime.wav', is_loopable: 0 }],
    ]);
    return N;
}

test('naming no sound resolves to the configured default, not to an error', () => {
    // NULL in alert_action.sound_id means "the sound this house uses". That is
    // what lets one config key change every alert that never picked one —
    // eighteen rows spelling 'chime.wav' were what it replaced.
    assert.equal(resolver()._lookupSound(null).sound_id,      'chime.wav');
    assert.equal(resolver()._lookupSound(undefined).sound_id, 'chime.wav');
    assert.equal(resolver()._lookupSound('').sound_id,        'chime.wav');

    // It reads the setting, rather than knowing an answer of its own.
    assert.equal(resolver({ default_sound: 'alarm.wav' })._lookupSound(null).sound_id, 'alarm.wav');
});

test('a KIND is not a NAME — neither "file" nor a pre-2020 shorthand resolves', () => {
    // The two live bugs, pinned as one rule. 'file' came from a fallback that
    // read sound_type when sound_id was empty; 'chime' came from a client that
    // never learned migration 2020's spelling. Both looked like sound names and
    // neither was one.
    for (const kind of ['file', 'tts', 'chime', 'alarm']) {
        assert.throws(() => resolver()._lookupSound(kind), /Sound not found/,
            `"${kind}" resolved to a sound — a kind or a shorthand must never name one`);
    }
});

test('a sound that was NAMED and is missing throws — it does not become the default', () => {
    // The asymmetry is the point. Silence about an absent choice is helpful;
    // silence about a WRONG one would sound the chime where the user asked for
    // the klaxon, with nothing in the log saying so.
    assert.throws(() => resolver()._lookupSound('klaxon.wav'), /Sound not found in \.\/sounds: klaxon\.wav/);
});

test('a named sound resolves to itself', () => {
    assert.equal(resolver()._lookupSound('alarm.wav').sound_id, 'alarm.wav');
});
