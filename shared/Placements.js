// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PLACEMENTS — where a reading shows (design/Ranges_Design.md §5.6)
// ============================================================================
// The vocabulary the server stores and the client resolves. Which item goes
// where by DEFAULT is the client's resolver (client/src/utils/placements.js);
// the server keeps only what a person changed.
// ============================================================================

export const PLACEMENT = Object.freeze({
    PICTURE:      'picture',        // under the picture — at most one per service
    PICTURE_PAGE: 'picture_page',   // under the picture on the page, not on cards
    CHIP:         'chip',
    HIDDEN:       'hidden',
});

export const PLACEMENTS = Object.freeze(Object.values(PLACEMENT));

/** Whether a placement puts the item under the picture (anywhere). */
export const underPicture = p => p === PLACEMENT.PICTURE || p === PLACEMENT.PICTURE_PAGE;

/** The item key of the worst level across a service's Ranges. */
export const LEVEL_ITEM = 'level';
