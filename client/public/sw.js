// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sw.js — app-shell service worker
// ============================================================================
// Hand-rolled (no build step / no Workbox) offline + fast-load cache. Only
// runs in a secure context — see the guarded registration in main.jsx; plain
// HTTP LAN users never reach this file.
//
// Strategy:
//   • navigations  → network-first, fall back to the cached shell (offline boot).
//                    Only the app itself is kept as the shell: a successful
//                    answer for / or /index.html. Before, ANY page navigated
//                    to was stored as the shell — a 404, or a standalone page
//                    such as a test page — and the phone then booted THAT
//                    offline instead of the app.
//   • /assets/*     → cache-first (Vite content-hashes these names = immutable)
//   • other GETs    → stale-while-revalidate (icons, manifest, root files)
//
// Only same-origin GETs are handled. WebSocket upgrades, POSTs, cross-origin
// requests, and Range requests (audio playback) pass straight through.
//
// PwaServer serves this file with `Cache-Control: no-store`, so the browser
// re-checks it on every load and picks up an update the moment its bytes change.
// ============================================================================

// Named from the FROZEN slug in shared/Brand.js, not the brand — public/ is
// copied verbatim (no build step reaches it), so this literal cannot import.
// A rename must never land here: it would silently orphan every cached entry.
const CACHE = 'auto-v4';        // bump this string to purge every cached entry
const SHELL = '/index.html';
const SHELL_PATHS = new Set(['/', SHELL]);   // the only navigations that are the app

// On install, precache the shell AND the assets it references (entry bundle,
// vendor chunk, CSS) by parsing index.html. This makes the app work offline
// from the very first visit rather than the second. Lazily-loaded page chunks
// are cached on demand by the fetch handler as those pages are visited.
self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE);
        try {
            const res  = await fetch(SHELL, { cache: 'no-store' });
            await cache.put(SHELL, res.clone());
            const html = await res.text();
            const urls = [...html.matchAll(/\/assets\/[^"')\s]+/g)].map((m) => m[0]);
            await cache.addAll([...new Set(urls)]);
        } catch {
            // Offline during install — runtime caching will fill in later.
        }
        await self.skipWaiting();
    })());
});

// Drop caches from previous versions and take control of open pages.
self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const names = await caches.keys();
        await Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', (event) => {
    const req = event.request;

    if (req.method !== 'GET') return;
    if (req.headers.has('range')) return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    // The helper app and how to install it: always the server's current one.
    if (url.pathname.startsWith('/helper/')) return;

    // Navigations: network-first, cached shell as the offline fallback.
    if (req.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const res = await fetch(req);
                if (res.ok && res.type === 'basic' && SHELL_PATHS.has(url.pathname)) {
                    (await caches.open(CACHE)).put(SHELL, res.clone());
                }
                return res;
            } catch {
                return (await caches.match(SHELL)) || Response.error();
            }
        })());
        return;
    }

    // Immutable hashed assets: cache-first, fall back to network on a miss.
    if (url.pathname.startsWith('/assets/')) {
        event.respondWith((async () => {
            const cached = await caches.match(req);
            if (cached) return cached;
            const res = await fetch(req);
            if (res.ok && res.type === 'basic') {
                (await caches.open(CACHE)).put(req, res.clone());
            }
            return res;
        })());
        return;
    }

    // Everything else: stale-while-revalidate.
    event.respondWith((async () => {
        const cached  = await caches.match(req);
        const network = fetch(req).then((res) => {
            if (res.ok && res.type === 'basic') {
                caches.open(CACHE).then((c) => c.put(req, res.clone()));
            }
            return res;
        }).catch(() => cached);
        return cached || network;
    })());
});
