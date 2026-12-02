// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// LOGIN THROTTLE — failed sign-ins, counted per EMAIL and per client ADDRESS
// ============================================================================
// Without it, anyone who can reach the port may guess passwords as fast as
// bcrypt answers, against an account that can unlock the doors.
//
// Once either key reaches `max_failures` inside `window_minutes`, that key is
// refused for `lockout_minutes` — WITHOUT a password check, so even the right
// password is turned away until it lapses.
//
// ★ Both keys, because each covers what the other cannot: the address stops one
// machine trying many emails, the email stops many machines trying one account.
// The price of the email key is that someone can lock the owner out for a while
// by guessing on purpose.
// ★★ SO THE EMAIL KEY IS SPLIT BY ORIGIN (design/Remote_Access_Design.md D18).
// With remote access the sign-in page faces the internet, where a stranger could
// keep a family locked out indefinitely — at home too, if the key were shared.
// Failures through the tunnel count under `email:<x>:remote`, LAN failures under
// `email:<x>`, and each origin checks only its own: a stranger can block remote
// sign-in for an email, never the LAN. The address key needs no split, because
// a tunnel address (the visitor's real one, IPv6 as its /64 — SocketHub) is
// never a LAN address.
// ★ An unknown email counts exactly like a known one, or the lockout itself
// would tell a registered email from an unregistered one.
// ★ A LOOPBACK ADDRESS IS NOT ONE MACHINE. Behind `tailscale serve` (the
// README's way to get HTTPS) or any reverse proxy on the box, every client
// arrives from 127.0.0.1, so the address key was one bucket for the whole
// tailnet: five wrong passwords from any device locked everyone out. With an
// email to count, a loopback address is not counted; the setup-code path has
// no email, so there it stays one bucket — only one person is setting up.
// ★★ AN ATTEMPT IS COUNTED BEFORE IT IS CHECKED (take), and a success clears the
// count. Counting after the check let every guess sent at the same moment past
// the same zero: 40 at once were all answered, against a limit of 5. take() has
// no await between reading the count and adding to it, and must never gain one.
// ★ Change Password counts under the ACCOUNT (user_id) alone, so guesses from a
// stolen session cannot lock its owner out of signing in.
// ★ Memory only: a restart clears every count.
//
// Settings are read at call time from `config.login`, so a save needs no reinit.

export class LoginThrottle {
    constructor(app) {
        this.App       = app;
        this._failures = new Map();   // key -> { count, first_at, locked_until }
    }

    /**
     * Count one attempt, unless a key is locked out.
     *
     * @returns {number} minutes until the lockout lapses; 0 = counted, go ahead
     */
    take(keys) {
        const minutes = this._lockedMinutes(keys);
        if (minutes === 0) this._count(keys);
        return minutes;
    }

    // Minutes until the longest lockout among `keys` lapses; 0 when none is locked.
    _lockedMinutes(keys) {
        const now = Date.now();
        let until = 0;
        for (const key of this._keys(keys)) {
            const entry = this._failures.get(key);
            if (entry && entry.locked_until > now) until = Math.max(until, entry.locked_until);
        }
        return until ? Math.ceil((until - now) / 60_000) : 0;
    }

    _count(keys) {
        const { max_failures, window_ms, lockout_ms } = this._settings();
        const now = Date.now();
        this._prune(now, window_ms);

        for (const key of this._keys(keys)) {
            let entry = this._failures.get(key);
            if (!entry || now - entry.first_at > window_ms) {
                entry = { count: 0, first_at: now, locked_until: 0 };
                this._failures.set(key, entry);
            }
            entry.count += 1;
            if (entry.count >= max_failures) entry.locked_until = now + lockout_ms;
        }
    }

    // The attempt succeeded: forget what was counted.
    clear(keys) {
        for (const key of this._keys(keys)) this._failures.delete(key);
    }

    // { email, address, via_tunnel } or { user_id } -> the map keys; a caller
    // with no socket has no address.
    _keys({ email, address, user_id, via_tunnel = false }) {
        const keys = [];
        if (user_id) keys.push(`user:${user_id}`);
        if (email)   keys.push(via_tunnel ? `email:${email}:remote` : `email:${email}`);
        if (address && !(email && _isLoopback(address))) keys.push(`address:${address}`);
        return keys;
    }

    _settings() {
        const login = this.App.config.login ?? {};
        return {
            max_failures: login.max_failures   ?? 5,
            window_ms:    (login.window_minutes  ?? 15) * 60_000,
            lockout_ms:   (login.lockout_minutes ?? 15) * 60_000,
        };
    }

    // Drop entries that are neither counting nor locked, so the map cannot grow
    // without bound under a stream of made-up emails.
    _prune(now, window_ms) {
        for (const [key, entry] of this._failures) {
            if (entry.locked_until <= now && now - entry.first_at > window_ms) {
                this._failures.delete(key);
            }
        }
    }
}

// 127.0.0.0/8, ::1, and the IPv4-mapped form a dual-stack socket reports.
function _isLoopback(address) {
    const bare = String(address).replace(/^::ffff:/i, '');
    return bare === '::1' || /^127\./.test(bare);
}
