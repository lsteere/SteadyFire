// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ConfigRestart.js — which config saves restart the server
// ============================================================================
// ONE rule, two sides. The server restarts after a save that touches one of
// these (server Config.write); the settings pages warn before they send one
// (design/Save_Rules_Design.md §4.2). A client keeping its own list would
// agree with the server by hand only — and a restart nobody was warned about
// takes the house offline mid-tune.
//
// ⚠ `location` is NOT a restart key, deliberately: moving the coordinates
// re-arms the sun-relative fire times in place. The ZONE is the one field in
// it that restarts, and only when it changes — the schedule engines have
// already computed their next instants from the old clock.
// ============================================================================

export const RESTART_KEYS = ['port', 'pwaPort', 'matterServerUrl', 'matter', 'db', 'yolink'];

/**
 * Whether saving `patch` restarts the server.
 *
 * @param {object}  patch            - a SYSTEM_CONFIG_SET patch
 * @param {?string} current_timezone - the zone in force before the save
 */
export function patchRestarts(patch, current_timezone) {
    const tz = patch?.location?.timezone;
    if (tz != null && tz !== current_timezone) return true;
    return RESTART_KEYS.some(k => Object.prototype.hasOwnProperty.call(patch ?? {}, k));
}
