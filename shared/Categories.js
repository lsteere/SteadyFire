// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Categories.js
// ============================================================================
// What an organizer category may be (migration 5049): the colours offered and
// the kinds that always have one. The app's pickers and the server's save check
// read the same lists.
//
// ★ The categories and their names are one list for the whole server; the colour
//   each wears is every person's own choice (organizer_category_color, migration
//   6004), starting from the one it was made with. So a migration that replaces
//   a colour has BOTH tables to put right.
//
// ★ A colour is stored by NAME and drawn from index.css ([data-category]), so
//   its exact shade can change without touching a row. The eight were chosen to
//   stay apart from each other under red/green colour blindness, and from the
//   yellow and red that say how near a reminder is — which is why there is no
//   plain green. Red and lemon are there by choice (user, 2026-12-27; they took
//   the places of brown, migration 5057, and navy, 6003). Adding one means
//   checking it against the rest, and by HUE too: lavender measured well apart
//   from purple but only by being lighter, and the two were still confused
//   (user, 2026-12-22; mint took its place, migration 5050).
// ============================================================================

export const CATEGORY_COLORS = Object.freeze(
    ['sky', 'teal', 'lemon', 'mint', 'purple', 'orange', 'red', 'gray']);

// The rows that are always there, one per kind of date nobody picks a category
// for: only their colour can be changed. Everything else has `kind` null.
export const CATEGORY_KIND = Object.freeze({ HOLIDAY: 'holiday', SPECIAL: 'special', TODO: 'todo' });

export const MAX_CATEGORY_NAME = 40;
