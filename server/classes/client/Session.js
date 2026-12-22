// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SESSION
// ============================================================================
// Manages session tokens for the home automation server.
//
// Mounted on App.Session. Each token row links a long-lived token string to
// a user_account row and an expiration timestamp. Expired tokens are pruned
// once at startup; runtime validation also rejects expired rows.
//
// session_token columns:
//   token_id, user_id, expires_at, created_at
//
// ★★ token_id HOLDS A DIGEST, NEVER THE TOKEN (session_token and invite_token
// alike). The database and every bootable backup of it would otherwise hold a
// working sign-in for every account. The caller keeps the token; a lookup
// digests what it was shown. A row inserted by hand (mcp-bridge/README.md's
// bridge token) is digested at the next boot by _digestStoredTokens.
// ============================================================================

import { createHash } from 'node:crypto';
import { log, buildCid } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';

// Minimum staleness before validateToken rewrites last_seen_at, so "last active"
// tracking costs at most one DB write per user per window (not one per request).
const _SEEN_THROTTLE_MS = 5 * 60 * 1000;

// Marks a stored digest, so a raw token left in a row is told apart from one.
const _DIGEST_PREFIX = 'sha256:';

// The tables whose token_id is a bearer secret.
const _TOKEN_TABLES = ['session_token', 'invite_token'];

// Handoff tokens one account may hold at once; the oldest goes first.
const _HANDOFF_PER_USER = 5;

// A token is a random string, not a password, so one unsalted hash is enough:
// nothing short enough to guess is ever fed to it.
function _digest(token) {
    return _DIGEST_PREFIX + createHash('sha256').update(String(token)).digest('hex');
}

export class Session {
    constructor(App) {
        this.App = App;
        this._handoffs = new Map();   // digest -> { user_id, expires_at }
    }

    // ========================================================================
    // INITIALIZE
    // ========================================================================

    async initialize() {
        const pruned   = await this.pruneExpired();
        const digested = await this._digestStoredTokens();
        log(this.App, 'INFO', 'Session',
            `Initialized — pruned ${pruned} expired token(s)` +
            (digested ? `, digested ${digested} stored in the clear` : ''));
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    async createToken(user_id) {
        const token      = buildCid(ENTITY.TOKEN);
        const expiry_days = this.App.config.session?.token_expiry_days ?? 90;
        const now        = new Date();
        const expires_at = new Date(now.getTime() + expiry_days * 24 * 60 * 60 * 1000).toISOString();
        const created_at = now.toISOString();

        await this.App.Database.run(
            `INSERT INTO session_token (token_id, user_id, expires_at, created_at)
             VALUES (?, ?, ?, ?)`,
            [_digest(token), user_id, expires_at, created_at]
        );

        // Every token creation is a credential auth — record it as a login.
        // This is the single chokepoint for login (password login, set-password,
        // and invite claim all mint a token here).
        await this.App.Database.run(
            `UPDATE user_account SET last_login_at = ? WHERE user_id = ?`,
            [created_at, user_id]
        );

        return token;
    }

    async validateToken(token) {
        const row = await this.App.Database.get(
            `SELECT u.*, s.expires_at AS _token_expires_at
               FROM session_token s
               JOIN user_account u ON u.user_id = s.user_id
              WHERE s.token_id = ?`,
            [_digest(token)]
        );

        if (!row) {
            throw new Error('Session token not found');
        }

        const expires_at = row._token_expires_at;
        if (new Date(expires_at).getTime() <= Date.now()) {
            throw new Error(`Session token expired at ${expires_at}`);
        }

        delete row._token_expires_at;
        // For the socket it signs in, which stops hearing broadcasts then (SocketHub).
        row.session_expires_at = expires_at;

        // Resolved capability set for this request — used by the command gate
        // and row-level checks (and reflects the caller's CURRENT role, read
        // fresh here on every authenticated command).
        row.caps = this.App.Authz ? this.App.Authz.capsForRole(row.role) : new Set();

        // Throttled "last active" tracking. validateToken runs on every
        // authenticated command, so only write when the stored value is stale
        // by more than the throttle window — avoids a DB write per request.
        const last_seen = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
        if (Date.now() - last_seen > _SEEN_THROTTLE_MS) {
            const now = new Date().toISOString();
            await this.App.Database.run(
                `UPDATE user_account SET last_seen_at = ? WHERE user_id = ?`,
                [now, row.user_id]
            );
            row.last_seen_at = now;
        }

        return row;
    }

    // Every revocation also tells the transports, or a signed-out socket would
    // go on hearing broadcasts until its next command (SocketHub).
    async invalidateToken(token) {
        await this.App.Database.run(
            `DELETE FROM session_token WHERE token_id = ?`,
            [_digest(token)]
        );
        this.App.forgetSessions?.({ token });
    }

    // Sign a user out everywhere except the session asking — a password change
    // keeps the device it was made on and ends every other one, or a stolen
    // session would outlive the password it was stolen with.
    async invalidateOthersForUser(user_id, keep_token) {
        const result = await this.App.Database.run(
            `DELETE FROM session_token WHERE user_id = ? AND token_id <> ?`,
            [user_id, _digest(keep_token)]
        );
        this.App.forgetSessions?.({ user_id, except_token: keep_token });
        return result?.changes ?? 0;
    }

    // Delete every session token for a user — used by admin force-reset to log
    // the user out of all devices.
    async invalidateAllForUser(user_id) {
        const result = await this.App.Database.run(
            `DELETE FROM session_token WHERE user_id = ?`,
            [user_id]
        );
        this.App.forgetSessions?.({ user_id });
        return result?.changes ?? 0;
    }

    async pruneExpired() {
        const now = new Date().toISOString();
        const result = await this.App.Database.run(
            `DELETE FROM session_token WHERE expires_at < ?`,
            [now]
        );
        await this.App.Database.run(
            `DELETE FROM invite_token WHERE expires_at < ?`,
            [now]
        );
        return result?.changes ?? 0;
    }

    // ========================================================================
    // INVITE / RESET TOKENS
    // ========================================================================
    // Single-use tokens emailed to a user so only the recipient can set their
    // password. kind 'invite' (new account) or 'reset' (admin forced a reset).
    // Expiry windows come from config.invite.

    async createInviteToken(user_id, kind) {
        const token  = buildCid(ENTITY.INVITE);
        const invite = this.App.config.invite ?? {};
        const now    = new Date();
        const ms = kind === 'reset'
            ? (invite.reset_expiry_hours ?? 24) * 60 * 60 * 1000
            : (invite.invite_expiry_days ?? 7) * 24 * 60 * 60 * 1000;
        const expires_at = new Date(now.getTime() + ms).toISOString();

        await this.App.Database.run(
            `INSERT INTO invite_token (token_id, user_id, kind, expires_at, created_at)
             VALUES (?, ?, ?, ?, ?)`,
            [_digest(token), user_id, kind, expires_at, now.toISOString()]
        );
        return token;
    }

    // Returns the token row { token_id, user_id, kind, ... } or throws if the
    // token is unknown or expired.
    async validateInviteToken(token) {
        const row = await this.App.Database.get(
            `SELECT * FROM invite_token WHERE token_id = ?`, [_digest(token)]
        );
        if (!row) {
            throw new Error('Invite link is invalid');
        }
        if (new Date(row.expires_at).getTime() <= Date.now()) {
            throw new Error('Invite link has expired');
        }
        return row;
    }

    // Remove all invite/reset tokens for a user — called once a password is set.
    async clearInviteTokens(user_id) {
        await this.App.Database.run(
            `DELETE FROM invite_token WHERE user_id = ?`, [user_id]
        );
    }

    // ========================================================================
    // HANDOFF TOKENS (design/Remote_Access_Design.md §4.4)
    // ========================================================================
    // A signed-in person at home asks for one, and the app opens the server's
    // remote address carrying it in the URL fragment, where it is swapped for
    // an ordinary session. Single-use, short-lived, bound to the one user.
    // ★ MEMORY ONLY: a restart voids every outstanding one, which costs a tap,
    // and nothing that signs someone in is ever written to disk.
    // ★★ IT DIES WITH THE SESSION IT WAS ASKED FOR ON. Redeeming one mints a
    // full session, so a stolen one that kept a fresh handoff in hand outlived
    // the password change or forced reset meant to end it. Checked when it is
    // redeemed, against the session row, so every way a session ends is covered.

    createHandoffToken(user_id, session_token) {
        const now = Date.now();
        this._pruneHandoffs(now);
        // A bound on what one account can hold: each tap of Open mints one.
        const mine = [...this._handoffs.entries()].filter(([, h]) => h.user_id === user_id);
        if (mine.length >= _HANDOFF_PER_USER) this._handoffs.delete(mine[0][0]);

        const token   = buildCid(ENTITY.TOKEN);
        const seconds = this.App.config.session?.handoff_seconds ?? 60;
        this._handoffs.set(_digest(token), {
            user_id, session_id: _digest(session_token), expires_at: now + seconds * 1000,
        });
        return token;
    }

    // The user_id it was issued to, or null when it is unknown, used or expired,
    // or the session that asked for it is gone. Consumed on the first look,
    // whatever the answer.
    async redeemHandoffToken(token) {
        const key   = _digest(token);
        const entry = this._handoffs.get(key);
        this._handoffs.delete(key);
        if (!entry || entry.expires_at <= Date.now()) return null;
        const row = await this.App.Database.get(
            `SELECT 1 AS ok FROM session_token WHERE token_id = ? AND user_id = ? AND expires_at > ?`,
            [entry.session_id, entry.user_id, new Date().toISOString()]
        );
        return row ? entry.user_id : null;
    }

    _pruneHandoffs(now) {
        for (const [key, h] of this._handoffs) if (h.expires_at <= now) this._handoffs.delete(key);
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    // Replace any token stored in the clear with its digest: rows written
    // before tokens were digested, and a bridge token inserted by hand. Every
    // holder stays signed in, because what they present digests to the new row.
    async _digestStoredTokens() {
        let count = 0;
        for (const table of _TOKEN_TABLES) {
            const rows = await this.App.Database.all(
                `SELECT token_id FROM ${table} WHERE token_id NOT LIKE ?`, [`${_DIGEST_PREFIX}%`]);
            for (const { token_id } of rows) {
                await this.App.Database.run(
                    `UPDATE ${table} SET token_id = ? WHERE token_id = ?`, [_digest(token_id), token_id]);
                count++;
            }
        }
        return count;
    }
}
