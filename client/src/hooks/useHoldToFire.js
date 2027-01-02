// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useHoldToFire — the press every hold-to-fire button uses
// ============================================================================
// ONE delay for every button that fires on a hold — a toggle (on/off,
// lock/unlock, a garage door), a tile — so a stray touch never switches
// anything. The server's setting (config.toggle_hold_ms, System Settings ›
// User Interface), reaching every client with the site settings; 0 fires on touch.
//
// ★ THE FINGER COVERS THE BUTTON. So the bar that shows a hold building is
// drawn by what is AROUND the button — its card, the tile bar, or the page
// header (.hold-btn in index.css).
// The bar reads --hold-ms from :root, set once by App (holdMsOf), because a
// property set on the button never reaches its container.
// ============================================================================

import { TOGGLE_HOLD_MS_DEFAULT } from '../../../shared/Shared.js';
import { useUser } from '../context/UserContext.js';
import { useLongPress } from './useLongPress.js';

/**
 * The server's hold delay, from the merged settings.
 *
 * @param {object|null} settings
 * @returns {number} ms
 */
export function holdMsOf(settings) {
    const ms = Number(settings?.toggle_hold_ms);
    return Number.isFinite(ms) && ms >= 0 ? ms : TOGGLE_HOLD_MS_DEFAULT;
}

/**
 * @param {Function} fire - what the hold does once held for the server's delay
 * @param {object}   [opts]
 * @param {Function} [opts.onTap] - let go too soon (useLongPress)
 * @returns {object} pointer/touch props to spread on the .hold-btn
 */
export function useHoldToFire(fire, { onTap } = {}) {
    const { settings } = useUser();
    return useLongPress(fire, { duration: holdMsOf(settings), onTap });
}
