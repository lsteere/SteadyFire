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

// ── Which speaker an alert reaches (migration 2023) ─────────────────────────
// ★ EVERY FAILURE HERE HAS TO FALL TOWARDS AUDIBLE. Phase 6 is the one that can
// make a house go quiet without saying so: it stopped alerts from opening the
// sound card directly and routed them through a service instead, so anything
// that makes the service unreachable now stands between an alarm and the room.
// An alert that names a speaker gets it; an alert whose named speaker is gone
// must still sound on the one it would have used anyway.

// An annunciator resolver over a known index. `Named_` is what a human picked;
// `output_id` is what the derivation would have found on its own.
function speakers({ Named_ = null, indexed = ['Local.host.server.7232.6'], group = null } = {}) {
    const N = Object.create(Notification.prototype);
    N.App = {
        config: { default_audio_device: 'speaker' },
        Local:  { annunciatorClusterCid: () => 'Local.host.server.7232.6' },
        Group:  { getGroup: (cid) => (group && group.cluster_group_cid === cid ? group : null) },
        DeviceService: { CLUSTERS: Object.fromEntries(indexed.map(cid => [cid, {}])) },
    };
    return N._annunciatorsFor({ target_cid: Named_ });
}

test('an alert with no named speaker still sounds where it always did', () => {
    // NULL is every row until somebody picks something, so the derivation is
    // what answers for the whole existing database. It must be untouched.
    assert.deepEqual(speakers(), ['Local.host.server.7232.6']);
});

test('the speaker an alert names wins over the one it would have derived', () => {
    // The point of the column: a SpeakerHub is not an entry in audio_devices, so
    // no derivation could ever have reached it.
    const hub = 'YoLink.fab.d88b4c160400a443.1.6';
    assert.deepEqual(
        speakers({ Named_: hub, indexed: ['Local.host.server.7232.6', hub] }),
        [hub],
    );
});

test('a named speaker that is GONE falls back — it never silences the alert', () => {
    // ⚠ THE ONE THAT MATTERS. Deleted, never synced, or dark before it was ever
    // indexed: the alert still has to come out of something. Returning nothing
    // here would hand the caller an empty list, and an empty list means the
    // direct path is skipped too — silence, with a row that looks configured.
    assert.deepEqual(
        speakers({ Named_: 'YoLink.fab.deadbeef.1.6' }),
        ['Local.host.server.7232.6'],
    );
});

test('a named GROUP sounds every member that can be reached', () => {
    const a = 'Local.host.server.7232.6';
    const b = 'YoLink.fab.d88b4c160400a443.1.6';
    const group = { cluster_group_cid: 'Group.019fa704', members: [a, b] };
    assert.deepEqual(speakers({ Named_: group.cluster_group_cid, indexed: [a, b], group }), [a, b]);

    // A group whose hub is dark still sounds the speaker that is not. Dropping
    // the whole group because one member is unreachable would be the tidier
    // read and the one that leaves a house quiet.
    assert.deepEqual(speakers({ Named_: group.cluster_group_cid, indexed: [a], group }), [a]);
});

test('an emptied group falls back rather than sounding nothing', () => {
    // A group with no reachable member is indistinguishable, from the room, from
    // a deleted one — so it takes the same path.
    const group = { cluster_group_cid: 'Group.019fa704', members: [] };
    assert.deepEqual(
        speakers({ Named_: group.cluster_group_cid, group }),
        ['Local.host.server.7232.6'],
    );
});

// ── suppression reads ONE ladder ────────────────────────────────────────────
// The bug this pins is not a crash, it is a disagreement. An alert used to
// carry BOTH `priority` ('normal' | 'urgent') and `is_emergency` (0 | 1), and
// on the live database one row had drifted: "Speaker Unavailable" read urgent
// in the list while is_emergency 0 meant it never bypassed anything. Only one
// of the two was ever consulted, so the other was free to lie.
//
// Migration 2030 left one column, and these are the two facts that column has
// to keep true.

// ★ MIGRATION 2035 LEFT ONE QUESTION HERE, and it is the one the user is
// actually asked: the on/off toggle in cardNotificationPrefs. The two tests
// that stood here — a `min_level` floor and a quiet-hours window — pinned
// behaviour that no user could reach. `min_level` had no control in the client
// at all and the server wrote SERIOUS to it on every save, so it was a constant
// enforced against the person it claimed to serve; quiet hours was checked for
// email only, which makes no sound, while the annunciator it appeared to
// promise silence from is a house output with no per-user binding.

// ⚠ channel_type MUST match the channel under test. A stub holding only an
// `email` row proves nothing about audio: the lookup misses, the function
// returns false for the wrong reason, and the assertion passes whether or not
// the rule it names still exists. Break-testing caught exactly that here.
function suppressor({ is_active = null, channel_type = 'email' } = {}) {
    const N = Object.create(Notification.prototype);
    N.PREFS = new Map([['u1', is_active == null ? [] : [
        { event_type: 'system', channel_type, is_active },
    ]]]);
    return N;
}

test('an EMERGENCY alert is delivered through a switch that would stop it', () => {
    // Level 3 is the whole meaning of the rung: it overrides the user's prefs.
    const N = suppressor({ is_active: 0 });
    assert.equal(N._isSuppressed('email', { level: 3 }, 'u1', { event_type: 'system' }), false);
});

test('a channel the user switched OFF is the one thing that withholds email', () => {
    const N = suppressor({ is_active: 0 });
    assert.equal(N._isSuppressed('email', { level: 2 }, 'u1', { event_type: 'system' }), true);
    // ...and a switch left on delivers.
    assert.equal(suppressor({ is_active: 1 })
        ._isSuppressed('email', { level: 2 }, 'u1', { event_type: 'system' }), false);
});

test('a user with no pref row at all is opted IN, never dark', () => {
    // Losing a value must make the system noisier, not darker — the same rule
    // DEFAULT_RESPONSE follows.
    const N = suppressor();
    assert.equal(N._isSuppressed('email', {}, 'u1', { event_type: 'system' }), false);
});

test('★ audio is never withheld from a user preference', () => {
    // The annunciator is a HOUSE output. It has no per-user binding, so a
    // per-user switch has nothing to say about it — which is exactly why quiet
    // hours could not do what its name promised and why it is gone. The row is
    // an `audio` row that is switched OFF, so the only thing standing between
    // it and suppression is the rule this test names.
    const N = suppressor({ is_active: 0, channel_type: 'audio' });
    assert.equal(N._isSuppressed('audio', { level: 1 }, 'u1', { event_type: 'system' }), false);
});
