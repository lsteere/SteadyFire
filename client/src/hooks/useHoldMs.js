// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useHoldMs — how long a hold-to-fire button must be held
// ============================================================================
// ONE delay for every button that fires on a hold — a toggle (on/off,
// lock/unlock, a garage door), a tile — so a stray touch never switches
// anything. The house's setting (config.toggle_hold_ms, System Settings ›
// Advanced), reaching every client with the site settings; 0 fires on touch.
// ============================================================================

import { TOGGLE_HOLD_MS_DEFAULT } from '../../../shared/Shared.js';
import { useUser } from '../context/UserContext.js';

export function useHoldMs() {
    const { settings } = useUser();
    const ms = Number(settings?.toggle_hold_ms);
    return Number.isFinite(ms) && ms >= 0 ? ms : TOGGLE_HOLD_MS_DEFAULT;
}
