// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// level.js
// ============================================================================
// Single source of truth for converting between a raw Matter Level Control
// value (0–254) and a user-facing percentage (0–100). Used by the device level
// slider and the brightness-by-time-of-day curve editor so the two never drift.
// ============================================================================

/** Raw Matter level (0–254) → percent (0–100). */
export function levelToPercent(raw) {
    return Math.round((Number(raw) / 254) * 100);
}

/** Percent (0–100) → raw Matter level (0–254). */
export function percentToLevel(pct) {
    return Math.round((Number(pct) / 100) * 254);
}

/** Percent (0–100) → the text a person reads. */
export function levelText(pct) {
    return `${Math.round(Number(pct))}%`;
}
