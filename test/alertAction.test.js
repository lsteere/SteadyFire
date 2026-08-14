// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// alertAction.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// Migration 2022 cleared eighteen sounds off rows that have no sender to play
// them. This is the half that stops the editor writing them back — and it is
// the half that can regress silently, because the controls are already hidden
// for those action types. Nothing on screen would look wrong.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { stripUnusableFields } from '../client/src/utils/alertAction.js';

test('a non-audio action is saved without a sound, however the draft was seeded', () => {
    // The seed is `sound_type: 'file'` for every new action regardless of type
    // — which is how fifteen app_notification rows came to name chime.wav.
    for (const action_type of ['app_notification', 'email', 'sms']) {
        const Saved_ = stripUnusableFields({
            action_type, sound_type: 'file', sound_id: 'chime.wav',
            target_cid: 'Group.019fa704-d502-7439-8c8b-fe09505cd282',
        });
        assert.equal(Saved_.sound_type, null, `${action_type} kept a sound kind`);
        assert.equal(Saved_.sound_id,   null, `${action_type} kept a sound`);
        // The speaker an alert names is audio's field too (migration 2023). An
        // email that names one is the same decoy a sound on an email was: dead
        // on the row, and kept current by every migration that touches speakers.
        assert.equal(Saved_.target_cid, null, `${action_type} kept an annunciator`);
    }
});

test('a non-audio action is saved without an audio device either', () => {
    // The speaker field this function MISSED. `audio_device_id` is the same
    // pointer one generation older — the Pi output an alert named before it
    // could name a service — and it was left out when target_cid was added, so
    // an email switched over from audio kept a speaker on it after all. Exactly
    // the decoy the rest of the function exists to prevent, hiding behind the
    // newer field's name.
    for (const action_type of ['app_notification', 'email', 'sms']) {
        const Saved_ = stripUnusableFields({
            action_type, audio_device_id: 'hw:0,0', target_cid: null,
        });
        assert.equal(Saved_.audio_device_id, null, `${action_type} kept an audio device`);
    }
});

test('switching an audio action to another type leaves no sound behind', () => {
    // The case the hidden controls hide: the fields were filled in legitimately
    // and then the action stopped being the kind that could use them.
    const Saved_ = stripUnusableFields({ action_type: 'email', sound_type: 'file', sound_id: 'alarm.wav', subject_template: 'Leak' });
    assert.deepEqual(Saved_, { action_type: 'email', sound_type: null, sound_id: null, target_cid: null, audio_device_id: null, subject_template: 'Leak' });
});

test('an audio action keeps every field, untouched', () => {
    // Same object, not a copy with the same contents — nothing is being decided
    // for the one action type that actually plays a sound.
    const Draft_ = { action_type: 'audio', sound_type: 'file', sound_id: 'alarm.wav', volume: 80 };
    assert.equal(stripUnusableFields(Draft_), Draft_);
});
