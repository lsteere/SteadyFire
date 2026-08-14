// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// alertLevel.js   (was priority.js)
// ============================================================================
// How urgent an alert is, in the product's own words. Shared by every editor
// that picks one: the alert-package editor and the routine inline-alert action.
//
// ★ THERE IS ONE LADDER AND IT IS shared/Severity.js. This file used to own a
// private two-value vocabulary ('normal' | 'urgent') and a boolean beside it
// (is_emergency), which the server stored in two columns that could — and on a
// live database did — disagree. Migration 2030 collapsed all of it onto LEVEL,
// so there is nothing to convert here any more: the editor picks a LEVEL and
// the column holds it.
//
// Two rungs are offered, deliberately:
//
//   SERIOUS (2)    respects quiet hours and each user's notification prefs
//   EMERGENCY (3)  overrides them
//
// That is exactly the choice the editor always offered. NOTICE and NOMINAL are
// representable and offered by nobody — an alert that interrupts no one is a
// log line, and the system already has those.

import { LEVEL } from '../../../shared/Severity.js';

// labelKey is resolved by BottomSheet via t() at render.
export const ALERT_LEVEL_OPTIONS = [
    { value: LEVEL.SERIOUS,   labelKey: 'alert_level.serious' },
    { value: LEVEL.EMERGENCY, labelKey: 'alert_level.emergency_full' },
];

// Emergency IS severity level 3 — the alert that bypasses suppression is the
// same statement the level-3 edge makes — so it draws from the severity ramp
// rather than its own hardcoded hex pair, and follows whatever colour level 3
// is set to. Serious carries the plain accent chip.
//
// The tint is mixed here rather than taken from a token: the severity ramp
// deliberately has no -bg, because a faint fill cannot carry a hue and offering
// one is how it kept getting reintroduced onto cards. A pill is the one place
// the rule does not bite — it is captioned "Emergency" and its text is the full
// saturated colour, so the wash is decoration rather than the signal itself.
export const ALERT_LEVEL_STYLE = {
    [LEVEL.SERIOUS]:   { background: 'var(--accent-bg)', color: 'var(--accent)' },
    [LEVEL.EMERGENCY]: {
        background: 'color-mix(in srgb, var(--severity-3-pip) 12%, transparent)',
        color:      'var(--severity-3-pip)',
    },
};

/**
 * The level an alert row carries.
 *
 * A missing level resolves to SERIOUS rather than 0, for the same reason
 * DEFAULT_RESPONSE does: losing a value must make the system noisier, never
 * silently dark. An alert nobody can hear is the one failure mode worth
 * engineering against.
 *
 * @param {{level?:number}} alert
 * @returns {number} a LEVEL
 */
export function alertLevel(alert) {
    const level = Number(alert?.level);
    return Number.isFinite(level) ? level : LEVEL.SERIOUS;
}

/** i18n key for a level's short word ("Serious" / "Emergency"). */
export function alertLevelKey(level) {
    return level >= LEVEL.EMERGENCY ? 'alert_level.emergency' : 'alert_level.serious';
}
