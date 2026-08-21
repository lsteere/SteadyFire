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
// holding `·Tuna` between the press and the save is holding something the server
// will replace, which is what "the generator owns the whole string" means; it is
// not the field disagreeing with the record. The marker rides in the VALUE only —
// fieldText() below keeps it out of the box the user types in.
//
// An earlier version CLEARED the field on switch-on and kept the discarded text
// in a stash to undo it. Correct but worse to use: it destroyed something to say
// something, and the stash existed only to repair the damage.
//
// ⚠ THE BRANCH TESTS THE STATE BEING LEFT, NOT THE ONE BEING ENTERED. `auto` is
// what the field is NOW; taking that branch means turning Auto OFF. This was
// written inverted once — the same polarity trap as the dirty-nav guard, and the
// reason this is a tested pure function rather than setState in a click handler.
//
// TYPING IS THE SAME TRANSITION, ASKED FOR A DIFFERENT WAY. `editAutoName` takes
// the field back on the first keystroke, so the button is a shortcut rather than
// a toll gate. Intent has to be an EDIT and not focus: the hero's rename input
// carries autoFocus, so treating focus as intent would strip Auto off every name
// merely by opening its editor.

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

/**
 * What the field becomes when the user TYPES INTO it — the incoming text is what
 * the input now holds, marker and all.
 *
 * Stripping is the whole rule, and it covers every caret position without a case
 * for each: typed at the end, the marker is still leading and comes off; typed
 * in front of it or backspaced away, it is no longer leading and the strip is a
 * no-op on text that is already unmarked. Both land unmarked and claimed, which
 * is the only outcome that matters — a marked name is one the server rewrites on
 * save, so text the user is typing must not keep the marker.
 *
 * ⚠ ONLY THE FIRST EDIT TRANSITIONS. Once `auto` is false this returns the text
 * untouched, so a second keystroke cannot re-strip a `·` the user has since typed
 * mid-name, and the marker never has to be defended against its own control.
 *
 * @param {object}  state
 * @param {boolean} state.auto  — was the field auto-named BEFORE this keystroke
 * @param {string}  state.value — what the input holds NOW
 * @returns {{auto: boolean, value: string}}
 */
export function editAutoName({ auto, value }) {
    return auto
        ? { auto: false, value: stripAutoName(value) }
        : { auto, value };
}

/**
 * The text a field SHOWS — the wording without the marker in front of it.
 *
 * ★ THE MARKER IS THE TOGGLE'S, NOT THE TEXT BOX'S. It is still stored in the
 * string (that is the flag, and nothing about the record changes), but the input
 * is bound to this instead of to the raw value, so the marker is drawn once — on
 * the Auto button beside the field, which already carries the same glyph.
 *
 * ⚠ THIS IS WHAT KEEPS THE CARET STILL, and it is the whole reason the rule
 * exists. Typing into an auto field takes it back by stripping the marker, so the
 * string the owner handed back used to be a character SHORTER than the one just
 * typed. React rewrites a controlled input whose value no longer matches, and the
 * browser drops the caret at the END — so on the first keystroke of every rename
 * the caret jumped out from wherever it had been placed. With the marker never in
 * the box, the take-back has nothing left to remove: what is typed and what is
 * shown are the same string, and a caret cannot move across an unchanged value.
 * A repair that put the caret back would have been a second mechanism defending
 * against the first.
 *
 * ⚠ ONLY WHILE AUTO. An unmarked value is shown exactly as it is — stripAutoName
 * also trims, and trimming a field on every keystroke would eat the space the
 * user is typing between two words.
 */
export function fieldText({ auto, value }) {
    return auto ? stripAutoName(value) : (value ?? '');
}
