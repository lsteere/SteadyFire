// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// chunkRecovery.test.js
// ============================================================================
// The invariants of client/src/utils/chunkRecovery.js. The bug behind it: a
// rebuild rotates every asset hash and deletes the old files, so a tab open
// across it 404s on the first lazy page it had not already loaded.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { isChunkLoadError, claimReload, recoverFromChunkError, retryChunk } from '../client/src/utils/chunkRecovery.js';

// sessionStorage stand-in. `fails` makes every operation throw, which is what a
// browser in privacy mode or over quota does.
function storage(fails = false) {
    const map = new Map();
    return {
        getItem: (k) => { if (fails) throw new Error('denied'); return map.get(k) ?? null; },
        setItem: (k, v) => { if (fails) throw new Error('denied'); map.set(k, v); },
    };
}

// ── What counts as a stale chunk ─────────────────────────────────────────────
// No engine gives this a code, so the wording IS the signal. All three of these
// are real strings from the browsers this runs on; losing any one of them means
// that browser gets a crash screen instead of a reload.
test('a chunk-load failure is recognised in every engine wording', () => {
    assert.ok(isChunkLoadError(new Error('error loading dynamically imported module: http://192.168.1.99:8443/assets/pageServiceDetail-qvp0yz2I.js')));
    assert.ok(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/pageHome-abc.js')));
    assert.ok(isChunkLoadError(new Error('Importing a module script failed.')));
});

test('an ordinary render error is NOT treated as a stale chunk', () => {
    // The whole reason recovery is gated on the message: reloading throws away
    // the nav stack, so a normal bug must reach the ErrorBoundary instead.
    assert.equal(isChunkLoadError(new TypeError('x is not a function')), false);
    assert.equal(isChunkLoadError(undefined), false);
    assert.equal(isChunkLoadError(null), false);
});

// ── The loop guard ───────────────────────────────────────────────────────────
test('a second failure inside the guard window does not reload again', () => {
    // A genuinely missing chunk (broken deploy) fails identically after the
    // reload. Without this the tab reloads forever.
    const s = storage();
    assert.equal(claimReload(1_000_000, s), true);
    assert.equal(claimReload(1_000_500, s), false);
    assert.equal(claimReload(1_009_999, s), false);
});

test('a tab open across many rebuilds recovers from each one', () => {
    // The guard bounds a loop, it does not spend a one-time budget: every
    // rebuild is a fresh staleness and must still reload.
    const s = storage();
    assert.equal(claimReload(1_000_000, s), true);
    assert.equal(claimReload(1_020_000, s), true);
    assert.equal(claimReload(1_040_000, s), true);
});

test('two chunks failing together produce ONE reload', () => {
    // claimReload has to decide and record atomically — if it only read, both
    // callers would see an unclaimed guard.
    const s = storage();
    const now = 1_000_000;
    const claims = [claimReload(now, s), claimReload(now, s), claimReload(now, s)];
    assert.deepEqual(claims, [true, false, false]);
});

test('storage that throws yields no reload rather than an unguarded one', () => {
    assert.equal(claimReload(1_000_000, storage(true)), false);
});

// ── The recovery decision ────────────────────────────────────────────────────
test('a stale chunk reloads; anything else is left to the caller', () => {
    let reloads = 0;
    const opts = { storage: storage(), now: 1_000_000, reload: () => { reloads++; } };

    assert.equal(recoverFromChunkError(new Error('boom'), opts), false);
    assert.equal(reloads, 0);

    assert.equal(recoverFromChunkError(new Error('error loading dynamically imported module'), opts), true);
    assert.equal(reloads, 1);
});

// ── The lazy() wrapper ───────────────────────────────────────────────────────
test('an unrecoverable import error still reaches the ErrorBoundary', async () => {
    const boom = new TypeError('Cannot read properties of undefined');
    await assert.rejects(retryChunk(() => Promise.reject(boom)), (err) => err === boom);
});

test('a working import passes its module through untouched', async () => {
    const mod = { default: 'Page' };
    assert.equal(await retryChunk(() => Promise.resolve(mod)), mod);
});
