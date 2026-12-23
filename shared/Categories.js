// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Categories.js
// ============================================================================
// What an organizer category may be (migration 5049): the colours offered and
// the kinds that always have one. The app's pickers and the server's save check
// read the same lists.
//
// ★ A colour is stored by NAME and drawn from index.css ([data-category]), so
//   its exact shade can change without touching a row. The eight were chosen to
//   stay apart from each other under red/green colour blindness, and from the
//   yellow and red that say how near a reminder is — which is why there is no
//   red, yellow or plain green. Adding one means checking it against the rest.
// ============================================================================

export const CATEGORY_COLORS = Object.freeze(
    ['sky', 'teal', 'navy', 'lavender', 'purple', 'orange', 'brown', 'gray']);

// The rows that are always there, one per kind of date nobody picks a category
// for: only their colour can be changed. Everything else has `kind` null.
export const CATEGORY_KIND = Object.freeze({ HOLIDAY: 'holiday', SPECIAL: 'special', TODO: 'todo' });

export const MAX_CATEGORY_NAME = 40;
