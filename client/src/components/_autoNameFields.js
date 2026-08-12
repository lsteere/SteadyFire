// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _autoNameFields.js — the Auto toggle's state transition
// ============================================================================
// The rule half of _autoNameFields.jsx: the Auto button ADDS AND REMOVES THE
// MARKER AND LEAVES THE TEXT ALONE. Nothing is destroyed, so the button is
// freely reversible and there is no stash to keep.
//
// ⚠ THIS IS SAFE ONLY BECAUSE THE MARKER ALONE IS THE FLAG. `isAutoName()` tests
// the prefix and nothing else, and AutoName.pending() stores a bare marker and
// re-derives the whole string after commit — so text riding behind the marker
// never reaches the database and cannot round-trip into "··Lamp". The field
// showing `·Tuna` between the press and the save is displaying something the
// server will replace, which is what "the generator owns the whole string"
// means; it is not the field disagreeing with the record.
//
// An earlier version CLEARED the field on switch-on and kept the discarded text
// in a stash to undo it. Correct but worse to use: it destroyed something to say
// something, and the stash existed only to repair the damage.
//
// ⚠ THE BRANCH TESTS THE STATE BEING LEFT, NOT THE ONE BEING ENTERED. `auto` is
// what the field is NOW; taking that branch means turning Auto OFF. This was
// written inverted once — the same polarity trap as the dirty-nav guard, and the
// reason this is a tested pure function rather than setState in a click handler.

import { stripAutoName, markAutoName } from '../../../shared/Utils.js';

/**
 * What the field becomes when the Auto button is pressed.
 *
 * @param {object}  state
 * @param {boolean} state.auto  — is the field auto-named RIGHT NOW
 * @param {string}  state.value — what the field currently holds
 * @returns {{auto: boolean, value: string}}
 */
export function toggleAuto({ auto, value }) {
    return auto
        // TAKING THE FIELD BACK: drop the marker, keep the wording, so a derived
        // name is adopted and edited rather than retyped.
        ? { auto: false, value: stripAutoName(value) }
        // HANDING IT OVER: mark the wording. It stays on screen until the save
        // that replaces it, and pressing the button again undoes this exactly.
        : { auto: true,  value: markAutoName(String(value ?? '').trim()) };
}
