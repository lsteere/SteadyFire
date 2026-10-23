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
// ============================================================================

import { log, buildCid } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';

// Minimum staleness before validateToken rewrites last_seen_at, so "last active"
// tracking costs at most one DB write per user per window (not one per request).
const _SEEN_THROTTLE_MS = 5 * 60 * 1000;

export class Session {
    constructor(App) {
        this.App = App;
    }

    // ========================================================================
    // INITIALIZE
    // ========================================================================

    async initialize() {
        const pruned = await this.pruneExpired();
        log(this.App, 'INFO', 'Session', `Initialized — pruned ${pruned} expired token(s)`);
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
            [token, user_id, expires_at, created_at]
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
            [token]
        );

        if (!row) {
            throw new Error(`Session token not found: ${token}`);
        }

        const expires_at = row._token_expires_at;
        if (new Date(expires_at).getTime() <= Date.now()) {
            throw new Error(`Session token expired at ${expires_at}`);
        }

        delete row._token_expires_at;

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
            [token]
        );
        this.App.forgetSessions?.({ token });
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
            [token, user_id, kind, expires_at, now.toISOString()]
        );
        return token;
    }

    // Returns the token row { token_id, user_id, kind, ... } or throws if the
    // token is unknown or expired.
    async validateInviteToken(token) {
        const row = await this.App.Database.get(
            `SELECT * FROM invite_token WHERE token_id = ?`, [token]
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
}
