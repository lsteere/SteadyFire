// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// localPrefs.js
// ============================================================================
// Generic, key-parameterized localStorage helpers for small on-device UI
// preferences (active header filters, per-item collapse state, …). Feature-
// neutral: each caller owns its storage key and passes it in, so one copy of
// the read/write logic backs Notes, the device list, and anything else that
// remembers a bit of view state locally. Lives outside any feature's data layer
// so it gets reused instead of copy-pasted — the device-list filters used to be
// a verbatim duplicate of the notes filters before this module existed.
//
// Every read is corruption-safe: a missing or malformed value returns the
// documented empty default instead of throwing. Writes swallow failure — a UI
// preference that can't persist (quota, privacy mode) is never fatal.

// ── List (array of JSON values) ──────────────────────────────────────────────
// A missing, malformed or non-array value reads as [].
export function loadList(key) {
    try {
        const a = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(a) ? a : [];
    } catch {
        return [];
    }
}

export function saveList(key, list) {
    try {
        localStorage.setItem(key, JSON.stringify(list));
    } catch { /* ignore */ }
}

// ── Active filter keys (array of strings) ─────────────────────────────────────
// Used by the Notes header filters and the device-list filters (both store an
// array of prefix-encoded selection values). A list, under the name its
// callers ask by.
export const loadFilters = loadList;
export const saveFilters = saveList;

// ── String preference (single enum/string value) ─────────────────────────────
// One persisted string choice (e.g. a per-tab sort order). A missing value
// returns `fallback`.
export function loadString(key, fallback = '') {
    try {
        const v = localStorage.getItem(key);
        return v == null ? fallback : v;
    } catch {
        return fallback;
    }
}

export function saveString(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch { /* ignore */ }
}

// Tell `onChange` when ANOTHER tab writes or removes `key`, with what is stored
// now (null = nothing). Returns the unsubscribe.
export function onKeyChanged(key, onChange) {
    const listener = (event) => {
        if (event.key === key || event.key === null) onChange(loadString(key, null));
    };
    window.addEventListener('storage', listener);
    return () => window.removeEventListener('storage', listener);
}

// ── Removal (any key) ────────────────────────────────────────────────────────
export function removeKey(key) {
    try {
        localStorage.removeItem(key);
    } catch { /* ignore */ }
}

// ── Collapse state ({ [id]: true }; absence = expanded) ───────────────────────
// A map of the ids the user has collapsed. Holds only collapsed entries, so an
// absent id reads as expanded.
export function loadCollapsed(key) {
    try {
        const o = JSON.parse(localStorage.getItem(key) || '{}');
        return o && typeof o === 'object' ? o : {};
    } catch {
        return {};
    }
}

export function saveCollapsed(key, map) {
    try {
        localStorage.setItem(key, JSON.stringify(map));
    } catch { /* ignore */ }
}

// ── Boolean flag ('1' / '0') ──────────────────────────────────────────────────
// A single persisted on/off preference (e.g. one card's collapsed state, the
// notes-chat collapsed state). Stored as '1'/'0'; a missing or unrecognized
// value returns `fallback`.
export function loadFlag(key, fallback = false) {
    try {
        const v = localStorage.getItem(key);
        if (v === '1') return true;
        if (v === '0') return false;
    } catch { /* ignore */ }
    return fallback;
}

export function saveFlag(key, value) {
    try {
        localStorage.setItem(key, value ? '1' : '0');
    } catch { /* ignore */ }
}
