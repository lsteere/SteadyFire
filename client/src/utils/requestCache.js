// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// requestCache.js
// ============================================================================
// "Ask the server for X, but don't ask twice." One mechanism, two behaviours,
// chosen by the TTL:
//
//   ttl 0  — DEDUPE ONLY. Concurrent askers for the same key share one in-flight
//            request; the entry is dropped the moment it settles, so the next
//            ask goes to the server. Use when the answer can change under you.
//   ttl >0 — DEDUPE + CACHE. A settled answer is reused for that long.
//
// Two components had grown the dedupe half independently: a schedule with ten
// frames running the same routine fired ten identical descriptor requests at
// once, and every temperature card fires its own telemetry request on mount, so
// remounting a 17-sensor list re-asked all seventeen. The map is the same map;
// only the TTL differs.
//
// A REJECTED request is never cached — only fulfilled values are stored — so a
// failure during a network blip does not stick for the rest of the TTL.
// ============================================================================

/**
 * @param {number} ttl_ms - how long a settled answer stays good (0 = dedupe only)
 * @returns {Function} request(key, run) → Promise, where run() starts the ask
 */
export function createRequestCache(ttl_ms = 0) {
    const inFlight = new Map();   // key → the promise everyone shares
    const settled  = new Map();   // key → { at, value }   (only when ttl_ms > 0)

    return function request(key, run) {
        if (ttl_ms > 0) {
            const hit = settled.get(key);
            if (hit && Date.now() - hit.at < ttl_ms) return Promise.resolve(hit.value);
            if (hit) settled.delete(key);
        }

        const pending = inFlight.get(key);
        if (pending) return pending;

        const p = run()
            .then(value => {
                if (ttl_ms > 0) settled.set(key, { at: Date.now(), value });
                return value;
            })
            .finally(() => inFlight.delete(key));

        inFlight.set(key, p);
        return p;
    };
}
