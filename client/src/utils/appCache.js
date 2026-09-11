// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// appCache.js
// ============================================================================
// The app's own localStorage cache: what a reload or a cold PWA relaunch starts
// from before the socket has said anything. Lives beside App rather than inside
// it because the version wipe below has to happen at IMPORT time, before any
// state initializer reads a value the new build cannot parse.
// ============================================================================

// ⚠ CACHE_PREFIX IS EXPORTED FOR ONE READER. App keeps the session-scoped
// hasConnectedBefore flag in sessionStorage under this same prefix, so that
// clearCache() below sweeps it on sign-out; the prefix itself is still defined
// only here.
export const CACHE_PREFIX = 'auto_cache_';
const CACHE_VERSION    = '2';
const CACHE_VERSION_KEY = CACHE_PREFIX + 'version';

// Wipe the cache if a schema-incompatible build is loaded. Anything cached
// under the previous version is unreadable to the new code, so drop it once.
// ★ Bump it too when a cached key is RETIRED: nothing else ever deletes a key
// the code has stopped writing (2 — the old `endpoints` list).
if (localStorage.getItem(CACHE_VERSION_KEY) !== CACHE_VERSION) {
    clearCache();
    localStorage.setItem(CACHE_VERSION_KEY, CACHE_VERSION);
}

// The app cache is backed by localStorage (not sessionStorage) so it survives a
// full browser restart / PWA relaunch — otherwise the signed-in `user` is lost
// on restart and, while offline, the app can't re-auth to recover it, so every
// user-scoped view (notes, favorites, …) renders empty. Session-scoped state
// that must reset each launch (hasConnectedBefore, the nav stack) uses
// sessionStorage directly and is intentionally NOT routed through here.
export function readCache(key, fallback) {
    try {
        const raw = localStorage.getItem(CACHE_PREFIX + key);
        return raw === null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
}
export function writeCache(key, value) {
    try { localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(value)); } catch {}
}
// Drop every cached value (device data, user, hasConnectedBefore, …). Used on a
// schema-version bump and on sign-out. Clears both stores: the cache proper
// lives in localStorage, but the session-scoped hasConnectedBefore flag shares
// CACHE_PREFIX in sessionStorage and must be wiped on sign-out too.
export function clearCache() {
    for (const store of [localStorage, sessionStorage]) {
        for (const k of Object.keys(store)) {
            if (k.startsWith(CACHE_PREFIX)) store.removeItem(k);
        }
    }
}
