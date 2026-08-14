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

test('an unknown extra field is carried through untouched', () => {
    // The strip names what it removes; it does not decide anything about the
    // rest of the row. `audio_device_id` used to be listed here — the second
    // speaker field this function had missed — and migration 2031 removed the
    // column instead, which is the right end for a field that only ever
    // repeated what target_cid says. Anything else a caller sends is not this
    // function's business, and quietly nulling it would be the same mistake in
    // the other direction.
    const Saved_ = stripUnusableFields({ action_type: 'email', subject_template: 'Leak', volume: 80 });
    assert.equal(Saved_.volume, 80);
    assert.equal(Saved_.subject_template, 'Leak');
});

test('switching an audio action to another type leaves no sound behind', () => {
    // The case the hidden controls hide: the fields were filled in legitimately
    // and then the action stopped being the kind that could use them.
    const Saved_ = stripUnusableFields({ action_type: 'email', sound_type: 'file', sound_id: 'alarm.wav', subject_template: 'Leak' });
    assert.deepEqual(Saved_, { action_type: 'email', sound_type: null, sound_id: null, target_cid: null, subject_template: 'Leak' });
});

test('an audio action keeps every field, untouched', () => {
    // Same object, not a copy with the same contents — nothing is being decided
    // for the one action type that actually plays a sound.
    const Draft_ = { action_type: 'audio', sound_type: 'file', sound_id: 'alarm.wav', volume: 80 };
    assert.equal(stripUnusableFields(Draft_), Draft_);
});
