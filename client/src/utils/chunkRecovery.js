// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// chunkRecovery.js
// ============================================================================
// Recovery from a lazy page chunk that no longer exists on the server.
//
// ⚠ The failure this exists for: a build rotates EVERY content hash and deletes
// the previous `assets/` files (Vite's emptyOutDir). A browser tab open across
// that rebuild still holds the OLD module graph, so the first navigation to a
// page it had not already loaded requests a chunk the server no longer has —
// `pageDeviceDetail-<oldhash>.js` 404s, the dynamic import rejects, React.lazy
// throws through Suspense, and the user gets the crash screen for what is only
// a stale tab. Hash rotation is correct and cannot be avoided; the client has to
// be able to recover from it.
//
// The recovery is a reload: the fresh index.html names the current hashes. Code
// that no longer exists cannot be run, so there is nothing gentler to try — a
// retry of the same URL fails identically. The cost is the in-memory nav stack,
// which is why this fires ONLY for a chunk-load failure and never as a general
// error handler.
//
// ⚠ Guarded against a reload loop. If the chunk is genuinely missing (a broken
// deploy rather than a stale tab) the reload lands on the same 404, so a second
// failure inside the guard window is left to the ErrorBoundary instead of
// reloading forever. The window is short so a tab left open across many rebuilds
// still recovers from each one.
// ============================================================================

const GUARD_KEY = 'chunk-reload-at';
const GUARD_MS  = 10000;

// Every engine words this differently and none of them expose a code:
// Firefox "error loading dynamically imported module", Chrome "Failed to fetch
// dynamically imported module", Safari "Importing a module script failed".
const CHUNK_ERROR = /dynamically imported module|module script failed/i;

export function isChunkLoadError(error) {
    return CHUNK_ERROR.test(String(error?.message ?? error ?? ''));
}

// Decide AND record in one step, so two chunks failing together can't both see
// an unclaimed guard and reload twice. A storage that throws (privacy mode,
// quota) yields false: no guard means no way to stop a loop, and a crash screen
// beats a reload cycle.
export function claimReload(now, storage) {
    try {
        const last = Number(storage.getItem(GUARD_KEY)) || 0;   // null store throws here

        if (now - last < GUARD_MS) return false;
        storage.setItem(GUARD_KEY, String(now));
        return true;
    } catch {
        return false;
    }
}

// Resolved through a call, not a bare reference: reading `sessionStorage` is
// itself a throw where storage is denied outright (a sandboxed iframe), which
// would turn a recoverable 404 into a different, fatal error. A null store is
// the no-guard case claimReload already refuses to reload on.
function defaultStorage() {
    try {
        return sessionStorage;
    } catch {
        return null;
    }
}

// Returns whether a reload was started, so callers know to stop rather than
// surface the error.
export function recoverFromChunkError(error, {
    storage = defaultStorage(),
    now     = Date.now(),
    reload  = () => window.location.reload(),
} = {}) {
    if (!isChunkLoadError(error))  return false;
    if (!claimReload(now, storage)) return false;
    reload();
    return true;
}

// Wraps the import function a lazy page is built from. On an unrecoverable
// error the original rejection is preserved for the ErrorBoundary.
export function retryChunk(load) {
    // The reload is in flight but does not stop this tick. Resolving or
    // rejecting now would paint the crash screen for the instant before the
    // page goes away, so this promise is deliberately left pending.
    const untilReload = () => new Promise(() => {});

    return load().then(
        // ⚠ No module at all is the OTHER way a missing chunk arrives: the
        // listener below prevented Vite's rethrow, so the import RESOLVES, to
        // undefined, with its reload already in flight.
        (Module_) => Module_ ?? untilReload(),
        (error) => {
            if (!recoverFromChunkError(error)) throw error;
            return untilReload();
        },
    );
}

// Vite preloads a lazy chunk's dependencies before importing it, and a preload
// that 404s fails there rather than in the import — same stale-tab cause, so it
// gets the same recovery. preventDefault stops Vite's default rethrow.
export function installChunkRecovery() {
    window.addEventListener('vite:preloadError', (event) => {
        if (recoverFromChunkError(event?.payload)) event.preventDefault();
    });
}
