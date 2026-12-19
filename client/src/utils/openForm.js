// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// openForm.js — a form open inside an editor's list
// ============================================================================
// A routine's step, a watch's When and a Do schedule's time-frame are edited
// the same way (user, 2026-12-19): the row opens a form on a COPY of it, ✓ puts
// the copy in the list and ✕ drops it. While one is open no other row opens or
// slides, and nothing can be added.
//
//   { mode: 'add' | 'edit', dirty, … }   `dirty` once the person changed anything
//
//   • ✓ waits until the form is complete.
//   • Back asks first, and the header Save lights, by openFormChanged.
//   • The header Save answers for an open form by openFormOnSave.
// ============================================================================

/**
 * Does the open form hold something that is not kept yet?
 *
 * Finished or not: dropping a half-filled form loses what was put in it. A new
 * one that is complete counts untouched, because Save would add it — the device
 * page opens one already filled in.
 */
export function openFormChanged(Form_, complete) {
    return !!Form_ && (!!Form_.dirty || (Form_.mode === 'add' && complete));
}

/**
 * What the header Save does about the open form.
 *
 * @param {object|null} Form_     the open form; null when none is, or one is closing
 * @param {boolean}     complete  its ✓ could keep it
 * @returns {'keep'|'skip'|'refuse'}
 *   keep    put it in the list first, as its ✓ would
 *   skip    nothing to keep: no form, or a row opened and left as it was
 *   refuse  it is unfinished: say so, and keep it open
 */
export function openFormOnSave(Form_, complete) {
    if (!Form_) return 'skip';
    if (complete) return 'keep';
    return Form_.mode === 'add' || Form_.dirty ? 'refuse' : 'skip';
}
