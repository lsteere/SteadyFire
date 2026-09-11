// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// appCache.js
// ============================================================================
// The app's own localStorage cache: what a reload or a cold PWA relaunch starts
// from before the socket has said anything. Lives beside App rather than inside
// it because the version wipe below has to happen at IMPORT time, before any
// state initializer reads a value the new build cannot parse.
//
// Every storage touch here is guarded. Storage can be full, or denied outright
// (then even reading `localStorage` throws) — and at import time a throw stops
// the app before React mounts: a blank page, not the crash screen.
// ============================================================================

const CACHE_PREFIX      = 'auto_cache_';
const CACHE_VERSION     = '2';
const CACHE_VERSION_KEY = CACHE_PREFIX + 'version';
const CONNECTED_KEY     = CACHE_PREFIX + 'hasConnectedBefore';

// Wipe the cache if a schema-incompatible build is loaded. Anything cached
// under the previous version is unreadable to the new code, so drop it once.
// ★ Bump it too when a cached key is RETIRED: nothing else ever deletes a key
// the code has stopped writing (2 — the old `endpoints` list).
try {
    if (localStorage.getItem(CACHE_VERSION_KEY) !== CACHE_VERSION) {
        clearCache();
        localStorage.setItem(CACHE_VERSION_KEY, CACHE_VERSION);
    }
} catch { /* no storage: nothing cached to be stale */ }

// The app cache is backed by localStorage (not sessionStorage) so it survives a
// full browser restart / PWA relaunch — otherwise the signed-in `user` is lost
// on restart and, while offline, the app can't re-auth to recover it, so every
// user-scoped view (notes, favorites, …) renders empty. The nav stack, which
// must reset each launch, lives in sessionStorage under useNavStack instead.
export function readCache(key, fallback) {
    try {
        const raw = localStorage.getItem(CACHE_PREFIX + key);
        return raw === null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
}
export function writeCache(key, value) {
    try { localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(value)); } catch {}
}

// Whether this browser session has connected before — App's test for a
// reconnect versus a first connect. SESSION-scoped (it must reset each launch),
// but kept under CACHE_PREFIX so that clearCache() sweeps it on sign-out.
export function readConnectedBefore() {
    try { return sessionStorage.getItem(CONNECTED_KEY) === '1'; } catch { return false; }
}
export function markConnectedBefore() {
    try { sessionStorage.setItem(CONNECTED_KEY, '1'); } catch {}
}

// Drop every cached value (device data, user, hasConnectedBefore, …). Used on a
// schema-version bump and on sign-out. Clears both stores: the cache proper
// lives in localStorage, the hasConnectedBefore flag in sessionStorage.
export function clearCache() {
    try { _sweep(localStorage); }   catch { /* unavailable: nothing to clear */ }
    try { _sweep(sessionStorage); } catch { /* likewise */ }
}

function _sweep(store) {
    for (const k of Object.keys(store)) {
        if (k.startsWith(CACHE_PREFIX)) store.removeItem(k);
    }
}
