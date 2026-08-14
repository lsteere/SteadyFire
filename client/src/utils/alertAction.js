// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ALERT ACTION RULES
// ============================================================================
// What an alert action may carry, given what it IS. Pure, so the test suite can
// load it — the editor beside it owns the controls and nothing else.
// ============================================================================

/**
 * Drop the fields this action_type has no sender for.
 *
 * ⚠ HIDDEN IS NOT THE SAME AS NOT SAVED, and that gap is the whole bug. The
 * editor shows sound controls only for an audio action, but the draft is seeded
 * with sound_type 'file' whatever the action turns out to be, and switching an
 * existing audio action to email leaves its sound behind. So every
 * app_notification and email row was written carrying a sound — fifteen and
 * three of them respectively in the live database, and `Notification._dispatch`
 * gives each action_type exactly ONE sender, so not one was ever read.
 *
 * ★ WHY IT IS WORTH A FUNCTION AND A TEST. Dead data on a row is not inert: it
 * is a decoy. Migration 2020 renamed every sound in the system and dutifully
 * kept those eighteen dead values current, which is precisely what made them
 * look like the place an alert's sound comes from. Migration 2022 cleared them;
 * this stops them coming back.
 *
 * Only audio actions are exempted rather than each other type being listed —
 * a new action_type must EARN a sound by having something that plays one.
 *
 * `target_cid` (the annunciator an alert names, migration 2023) belongs to the
 * same set and for the same reason: an email has no speaker, so a speaker named
 * on one is a value nothing will ever read and everything will keep current.
 *
 * `audio_device_id` is the same field one generation older — the Pi output an
 * alert used to name before it could name a service. It is on its way out
 * entirely (the annunciator a row derives from it is now written to target_cid
 * at boot), but while the column exists it must be stripped here too: it was
 * the one speaker field this function missed, which is precisely how a decoy
 * survives a cleanup.
 */
export function stripUnusableFields(Draft_) {
    if (!Draft_) return Draft_;
    if (Draft_.action_type === 'audio') return Draft_;
    return { ...Draft_, sound_type: null, sound_id: null, target_cid: null, audio_device_id: null };
}
