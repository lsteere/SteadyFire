// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Notes.js — which notes the code agent works from, and who may change them
// ============================================================================
// A flag hands a note to the notes agent as work: a flagged card, or a to-do
// card with a flagged item. What the agent reads — the title, the body, the
// to-do items and their text — must be what a holder of dev.tools wrote, or
// anyone a card is shared with could put words in the agent's instructions.
// Everything else on the card (done, star, sharing, order, archiving) stays
// open to everyone who can see it.
//
// The server enforces it (Note.js); the client draws the same card read-only.
// ============================================================================

/** True when the card is work for the agent. `card.items` are its to-do rows. */
export function isFlaggedNote(card) {
    return !!card?.flagged || (card?.items || []).some(it => it?.flagged);
}

/** True when this caller may not change what the agent reads on this card. */
export function noteTextLocked(card, can_flag) {
    return !can_flag && isFlaggedNote(card);
}
