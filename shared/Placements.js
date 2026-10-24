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
    PICTURE: 'picture',   // under the picture — at most one per service
    CHIP:    'chip',
    HIDDEN:  'hidden',
});

export const PLACEMENTS = Object.freeze(Object.values(PLACEMENT));

/** The item key of the worst level across a service's Ranges. */
export const LEVEL_ITEM = 'level';

/**
 * The item key of a timed headline's counter — "Open · 23m", how long the
 * service has been in the state it is in (design/Time_In_State_Design.md §9).
 */
export const TIME_IN_STATE_ITEM = 'time_in_state';
