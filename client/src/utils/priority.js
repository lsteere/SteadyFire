// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// priority.js
// ============================================================================
// Single source of truth for alert priority, shared by every editor that picks
// a priority (the alert-package editor and the routine inline-alert action).
//
// There are two user-facing levels:
//   Normal     — respects notification suppression (quiet hours, channel prefs)
//   Emergency  — bypasses all suppression
//
// Storage: Emergency is is_emergency=1 (priority column 'urgent' for ordering);
// Normal is is_emergency=0 / priority 'normal'. is_emergency is the functional
// flag the delivery path checks — the priority string is informational.

// labelKey is resolved by BottomSheet via t() at render.
export const PRIORITY_OPTIONS = [
    { value: 'normal',    labelKey: 'priority.normal' },
    { value: 'emergency', labelKey: 'priority.emergency_full' },
];

// Emergency IS severity level 3 — the alert that bypasses suppression is the
// same statement as the only solid-red card in the product — so it draws from
// the severity ramp rather than its own hardcoded hex pair. Normal carries no
// severity at all, so it reads as a plain accent chip.
export const PRIORITY_STYLE = {
    normal:    { background: 'var(--accent-bg)',     color: 'var(--accent)' },
    emergency: { background: 'var(--severity-3-bg)', color: 'var(--severity-3-ink)' },
};

// UI value → DB fields ({ priority, is_emergency }).
export function priorityToDb(value) {
    return value === 'emergency'
        ? { priority: 'urgent', is_emergency: 1 }
        : { priority: 'normal', is_emergency: 0 };
}

// Stored alert row (or any { is_emergency }) → UI value.
export function priorityFromAlert(alert) {
    return alert?.is_emergency ? 'emergency' : 'normal';
}
