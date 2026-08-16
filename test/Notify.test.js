// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Notify.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// The rules a Tell Someone step is built from. They are pure and they are read
// by BOTH ends — the editor decides what to show from them, the executor decides
// what to send from them — so what these pin is that the two cannot disagree
// about what a step means. That agreement is the whole reason the file exists;
// the merged action's predecessor was two rows that drifted apart in every
// single instance on the live database.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    NOTIFY_CHANNELS, usesSpeaker, needsMessage, needsAudience, soundArg,
    playArgApplies, notifyProblem, normalizeAudience, readAudience,
    AUDIENCE_EVERYONE,
} from '../shared/Notify.js';

// ── the sound channel's empty answer ────────────────────────────────────────

test('★★ unticking "sound" writes the EMPTY sound, it does not omit the field', async () => {
    // THE LOAD-BEARING ONE. Local.getArgApplies decides Repeat-vs-Duration from
    // the Sound VALUE: '' sits on the Repeat side deliberately, so a step that
    // only speaks can still be asked to say it twice. An ABSENT Sound instead
    // resolves to the server's configured default and lands on whichever side
    // THAT sound happens to be on — so omitting the field would make "say it
    // twice" appear and disappear according to which .wav is the default.
    assert.equal(soundArg(['tts'], 'alarm.wav'), '',
        'a sound picked and then unticked must not survive as a value');
    assert.equal(soundArg(['tts'], undefined), '');
    assert.equal(soundArg(['sound', 'tts'], 'alarm.wav'), 'alarm.wav');
});

test('the Sound argument is offered only when the sound channel is on', () => {
    assert.equal(playArgApplies(['sound'], 'Sound'), true);
    assert.equal(playArgApplies(['tts'],   'Sound'), false);
    // Volume belongs to the output, not to either part of the announcement.
    assert.equal(playArgApplies(['tts'],   'Volume'), true);
    // Nothing speaker-shaped applies when no speaker is addressed at all.
    assert.equal(playArgApplies(['email'], 'Volume'), false);
});

test('★★ Play\'s own Message argument is NEVER offered — the step has one already', () => {
    // THE BUG THIS PINS: `Message` is a genuine Play argument on both Local and
    // YoLink, so rendering the fetched schema put a SECOND message box on the
    // form — below the annunciator, after the first one — and whatever was typed
    // into it was overwritten on the way out, because the executor fills it from
    // the step's own sentence. Two boxes for one sentence, one of them inert.
    for (const channels of [['tts'], ['sound', 'tts'], ['sound']]) {
        assert.equal(playArgApplies(channels, 'Message'), false,
            `Message must not be offered for ${channels.join('+')}`);
    }
});

test('★ Urgency is YoLink\'s spelling of Sound, and is gated with it', () => {
    // An output with a filesystem names a FILE; one without keeps the urgency
    // rung, and that rung is what picks the tone. Both answer "what noise", so
    // a step that makes none must not be asked either question.
    assert.equal(playArgApplies(['sound', 'tts'], 'Urgency'), true);
    assert.equal(playArgApplies(['tts'],          'Urgency'), false,
        'a step that only speaks chooses no tone');
});

// ── what a step needs before it can be saved or sent ────────────────────────

test('★ a sound alone needs no words', () => {
    // The one genuinely wordless announcement in the house is a siren. Demanding
    // a sentence for it would make it unsaveable, which is why splitting `sound`
    // out from `tts` was worth doing rather than folding both into one toggle.
    assert.equal(needsMessage(['sound']), false);
    assert.equal(notifyProblem({ channels: ['sound'], annunciator_cid: 'Local.host.server.1.6' }), null);

    for (const c of ['app_notification', 'email', 'tts']) {
        assert.equal(needsMessage([c]), true, `${c} puts a sentence in front of somebody`);
    }
});

test('a step that cannot be delivered names WHY', () => {
    assert.equal(notifyProblem({ channels: [] }), 'no_channel');
    assert.equal(notifyProblem({ channels: ['carrier_pigeon'] }), 'unknown_channel');
    assert.equal(notifyProblem({ channels: ['email'], message: 'x' }), 'no_audience');
    assert.equal(notifyProblem({ channels: ['tts'], message: 'x' }), 'no_annunciator');
    assert.equal(notifyProblem({ channels: ['app_notification'], message: '   ' }), 'no_message',
        'whitespace is not a sentence');
    assert.equal(notifyProblem({
        channels: ['app_notification', 'email', 'sound', 'tts'],
        audience: ['all'], annunciator_cid: 'Local.host.server.1.6', message: 'Leak!',
    }), null);
});

test('only the email asks who', () => {
    // The app inbox is one shared board — ack clears it for everyone — so a
    // "Who" on an app-only step would promise targeting that nothing performs.
    assert.equal(needsAudience(['app_notification', 'sound', 'tts']), false);
    assert.equal(needsAudience(['email']), true);
});

test('a speaker is addressed by either speaker channel', () => {
    assert.equal(usesSpeaker(['sound']), true);
    assert.equal(usesSpeaker(['tts']), true);
    assert.equal(usesSpeaker(['app_notification', 'email']), false);
});

// ── audience ────────────────────────────────────────────────────────────────

test('★ Everyone is a superset, not a peer', () => {
    // "Everyone, and also Larry" promises a narrowing that does not happen.
    // Collapsed HERE rather than only in the picker, so an API write and a stale
    // tab land on the same list the picker would have produced.
    assert.deepEqual(normalizeAudience(['all', 'role:admin', 'user:User.1']), [AUDIENCE_EVERYONE]);
    assert.deepEqual(normalizeAudience(['role:admin', 'role:admin']), ['role:admin'],
        'and a list never repeats itself');
});

test('an audience splits into the three things a resolver looks up', () => {
    assert.deepEqual(readAudience(['role:admin', 'user:User.1', 'role:dev']), {
        everyone: false, roles: ['admin', 'dev'], user_ids: ['User.1'],
    });
    // Everyone having collapsed the list, the other two arms are empty — the
    // resolver must not union a role list that the user's choice discarded.
    assert.deepEqual(readAudience(['all', 'role:admin']),
        { everyone: true, roles: [], user_ids: [] });
});

test('the channel list is what the senders are keyed on', () => {
    // app_notification and email ARE Notification._dispatch's action_type values.
    // Renaming either here silently stops the sender being found.
    assert.deepEqual(NOTIFY_CHANNELS, ['app_notification', 'email', 'sound', 'tts']);
});

// ── the default-speaker sentinel ────────────────────────────────────────────

test('★★ the default-speaker sentinel is a named answer, not a raw string', async () => {
    // THE BUG THIS PINS was a UI one with data consequences. '@speaker' means
    // "the house's default speaker, whichever that is when this fires" — the one
    // answer that cannot be computed in SQL, and the reason a routine follows a
    // changed default instead of freezing a snapshot of it. The annunciator
    // picker listed only concrete speakers, so a stored sentinel rendered as the
    // literal "@speaker"; read as junk in a list of real device names, it was
    // hand-replaced with one specific speaker on routine after routine. Nothing
    // broke — the following just stopped, permanently and invisibly.
    //
    // Named in shared/cid.js so the editor can recognise what it is holding.
    const { TARGET, isTargetSentinel } = await import('../shared/cid.js');
    assert.equal(TARGET.SPEAKER, '@speaker');
    assert.ok(isTargetSentinel(TARGET.SPEAKER));
    assert.ok(isTargetSentinel(TARGET.WATCH));
    assert.equal(isTargetSentinel('Local.host.server.5787.6'), false,
        'a real speaker is not a sentinel');
});
