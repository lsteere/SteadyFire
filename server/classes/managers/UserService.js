// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// USER SERVICE
// ============================================================================
// Manages user accounts and per-user settings.
//
// Responsibilities:
// - createInvited: admin-only, invite-gated account creation (the normal path).
// - getOrCreateByEmail: finds existing user or creates one with defaults. Now
//   reserved for genuine first-run bootstrap (see Commands USER_LOGIN); it must
//   NOT be exposed on any post-bootstrap network path — accounts are otherwise
//   created only via createInvited.
// - update: merges a settings patch into the stored settings JSON.
// - delete: removes a user record.
//
// Default settings applied at record creation (not at SQL level):
//   theme                "light"
//   time_format          "12h"
//   date_format          "MDY"
//   temperature          "C"
//   developer_mode       0
//   show_quick_note_fab  0
//   show_nav_bar         1   (the bottom nav bar; the client reads ABSENT as 1
//                             too, so accounts predating the setting get it)
//   system_monitor_on_home "when_needed"  (a new user should not have to
//                               find a setting to learn something is wrong;
//                               NEW accounts only, existing ones keep their
//                               stored choice — migration 2029 wrote it.
//                               "never" is the other one; "always" is retired
//                               (migration 3029). The client enum is
//                               monitorVisibility.js)
//
// ⚠ TIMEZONE IS NOT HERE, and must not come back (migration 2087). It is one
// fact about the house, not about a person, and it lives in
// config.location.timezone beside the coordinates — the same clock answers
// "when is sunset" and "when is 8:00 PM". time_format and date_format stay
// here because 12h-vs-24h really is a reading preference. The zone reaches a
// client alongside the user row, the way ai_agent does (see USER_AUTH).
// ============================================================================

import { log, buildCid, parseJsonObject } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { REMOVED_HOW } from './RemovedNames.js';

function defaultSettings() {
    return {
        theme:                'light',
        time_format:          '12h',
        date_format:          'MDY',
        temperature:          'C',
        developer_mode:       0,
        show_quick_note_fab:  0,
        // The bottom nav bar, on by default. ⚠ This stamps NEW accounts only —
        // every account that predates the setting has no key here at all, so
        // the client treats "absent" as on too (see navBar.jsx). The default
        // has to be stated in both places or the two disagree about what an
        // account that never chose is asking for.
        show_nav_bar:         1,
        system_monitor_on_home: 'when_needed',
    };
}

export class UserService {
    constructor(app) {
        this.app = app;
    }

    // Notification holds in-memory maps of user rows (role checks, display
    // settings) and per-user prefs. Every user_account write must refresh them
    // or delivery decisions run on stale data until restart — role-targeted
    // email following old roles, deleted users still receiving mail. Loaders
    // never throw.
    //
    // ★ SINCE 2043 THIS ALSO CARRIES THE ADDRESS, and that is the reason the fix
    // needed no sync code of its own: `emailAddressOf` reads user_account.email
    // out of the very map every write here already refreshes. A second table
    // would have needed a write-through on create AND on every email change —
    // two places to miss, and missing either one reproduces the bug.
    async _refreshNotificationUsers({ deleted = false } = {}) {
        await this.app.Notification?._loadUsers?.();
        if (deleted) {
            // notification_pref rows cascade on user delete — drop them from
            // memory too.
            await this.app.Notification?._loadPrefs?.();
        }
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * Find user by email, updating last_seen_at, or create a new record with
     * that email. Email is stored normalized to lowercase.
     *
     * @param {string} email
     * @returns {object} user row with settings as parsed object
     */
    async getOrCreateByEmail(email) {
        const normalized = email.trim().toLowerCase();
        const now = new Date().toISOString();

        const row = await this.app.Database.get(
            `SELECT * FROM user_account WHERE email = ?`, [normalized]
        );
        if (row) {
            await this.app.Database.run(
                `UPDATE user_account SET last_seen_at = ? WHERE user_id = ?`,
                [now, row.user_id]
            );
            return this.parse({ ...row, last_seen_at: now });
        }

        // Create new user with server-generated UUID, email, and full defaults
        const new_id   = buildCid(ENTITY.USER);
        const settings = defaultSettings();
        await this.app.Database.run(
            `INSERT INTO user_account (user_id, email, settings, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)`,
            [new_id, normalized, JSON.stringify(settings), now, now]
        );
        log(this.app, 'INFO', 'UserService', `New user created by email: ${new_id}`);
        await this._refreshNotificationUsers();
        return this.getById(new_id);
    }

    /**
     * Merge a partial settings patch into stored settings and persist.
     * Throws if user_id does not exist.
     *
     * @param {string} user_id
     * @param {object} patch — partial settings object
     * @returns {object} updated user row with settings as parsed object
     */
    async update(user_id, patch) {
        const row = await this._requireUser(user_id, '*');

        const current  = parseJsonObject(row.settings);
        const settings = { ...current, ...patch };
        const now      = new Date().toISOString();

        await this.app.Database.run(
            `UPDATE user_account SET settings = ?, last_seen_at = ? WHERE user_id = ?`,
            [JSON.stringify(settings), now, user_id]
        );
        log(this.app, 'INFO', 'UserService', `User settings updated: ${user_id}`);
        await this._refreshNotificationUsers();   // delivery reads this map
        return this.parse({ ...row, settings: JSON.stringify(settings), last_seen_at: now });
    }

    /**
     * Update a user's profile fields (display_name and/or email).
     * Pass undefined to leave a field unchanged; display_name may be null to
     * clear it. Email is normalized, must be valid, and must not belong to
     * another account. Throws if user_id does not exist.
     *
     * @param {string} user_id
     * @param {object} fields — { display_name?, email? }
     * @returns {object} updated user row with settings as parsed object
     */
    async updateProfile(user_id, { display_name, email } = {}) {
        await this._requireUser(user_id);

        const sets = [];
        const vals = [];
        if (display_name !== undefined) {
            sets.push('display_name = ?');
            vals.push(display_name || null);
        }
        if (email !== undefined) {
            const normalized = String(email).trim().toLowerCase();
            if (!normalized.includes('@')) throw new Error('A valid email is required');
            const taken = await this.app.Database.get(
                `SELECT user_id FROM user_account WHERE email = ? AND user_id != ?`,
                [normalized, user_id]
            );
            if (taken) throw new Error('Email already in use by another account');
            sets.push('email = ?');
            vals.push(normalized);
        }
        if (sets.length === 0) throw new Error('Nothing to update');

        await this.app.Database.run(
            `UPDATE user_account SET ${sets.join(', ')} WHERE user_id = ?`,
            [...vals, user_id]
        );
        log(this.app, 'INFO', 'UserService', `User profile updated: ${user_id}`);
        await this._refreshNotificationUsers();   // email targeting lives here
        return this.getById(user_id);
    }

    /**
     * Delete a user account.
     * Throws if user_id does not exist.
     *
     * @param {string} user_id
     */
    async delete(user_id) {
        await this._requireUser(user_id);
        await this.app.RemovedNames.record([user_id], REMOVED_HOW.DELETED);
        await this.app.Database.run(`DELETE FROM user_account WHERE user_id = ?`, [user_id]);
        // Their tokens cascade with the row; their open sockets must stop
        // hearing broadcasts too (SocketHub).
        this.app.forgetSessions?.({ user_id });
        log(this.app, 'INFO', 'UserService', `User deleted: ${user_id}`);
        await this._refreshNotificationUsers({ deleted: true });
    }

    /**
     * Find a user by user_id. Returns null if not found.
     *
     * @param {string} user_id
     * @returns {object|null} parsed user row, or null
     */
    async getById(user_id) {
        const row = await this.app.Database.get(
            `SELECT * FROM user_account WHERE user_id = ?`, [user_id]
        );
        return row ? this.parse(row) : null;
    }

    /**
     * Is an AI agent actually wired up to this box?
     *
     * ★ THE ANSWER IS ALREADY IN THE DATA — no setting, no config flag. An agent
     * reaches us through mcp-bridge, which authenticates as an 'ai'-role account
     * using a session token (AUTO_MCP_TOKEN). A live token IS the configuration;
     * anything else would be a second place for the same truth to be wrong.
     *
     * ⚠ The ACCOUNT existing is not enough, which is the whole reason this asks
     * about tokens: 2002_seed shipped one on every install (see migration 2006).
     * Presence of the row proved only that a seed ran.
     *
     * Used to decide whether the AI surface — the notes chat window, the per-note
     * AI flags — is shown at all. A chat window wired to nothing is furniture.
     *
     * @returns {Promise<boolean>}
     */
    async hasActiveAiAgent() {
        const row = await this.app.Database.get(
            `SELECT 1 AS present
               FROM user_account u
               JOIN session_token t ON t.user_id = u.user_id
              WHERE u.role = 'ai' AND t.expires_at > ?
              LIMIT 1`,
            [new Date().toISOString()]
        );
        return !!row;
    }

    /**
     * Update the role column for a user account.
     * Throws if user_id does not exist.
     *
     * @param {string} user_id
     * @param {string} role — ampersand-delimited privilege string e.g. "user&admin"
     * @returns {object} updated user row with settings as parsed object
     */
    async updateRole(user_id, role) {
        await this._requireUser(user_id);
        await this.app.Database.run(
            `UPDATE user_account SET role = ? WHERE user_id = ?`, [role, user_id]
        );
        log(this.app, 'INFO', 'UserService', `User role updated: ${user_id} → ${role}`);
        await this._refreshNotificationUsers();   // role-targeted email + inbox admin filter
        return this.getById(user_id);
    }

    /**
     * Create a new, invited user: email + role, no password. The account is
     * claimed later via an invite token (see Session.createInviteToken).
     * Throws if the email is already taken.
     *
     * @param {string} email
     * @param {string} role          — ampersand-delimited privilege string
     * @param {string|null} display_name
     * @returns {object} the created user row, parsed
     */
    async createInvited(email, role, display_name = null) {
        const normalized = email.trim().toLowerCase();
        const existing = await this.app.Database.get(
            `SELECT user_id FROM user_account WHERE email = ?`, [normalized]
        );
        if (existing) throw new Error(`A user with email ${normalized} already exists`);

        const new_id   = buildCid(ENTITY.USER);
        const settings = defaultSettings();
        const now      = new Date().toISOString();
        await this.app.Database.run(
            `INSERT INTO user_account
                (user_id, email, display_name, settings, role, created_at, last_seen_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [new_id, normalized, display_name, JSON.stringify(settings), role, now, now]
        );
        log(this.app, 'INFO', 'UserService', `Invited user created: ${new_id} (${normalized})`);
        await this._refreshNotificationUsers();
        return this.getById(new_id);
    }

    /**
     * Clear a user's password hash, forcing them back through the
     * set-password flow on next login. Throws if user_id does not exist.
     *
     * @param {string} user_id
     */
    async clearPassword(user_id) {
        await this._requireUser(user_id);
        await this.app.Database.run(
            `UPDATE user_account SET password_hash = NULL WHERE user_id = ?`, [user_id]
        );
        log(this.app, 'INFO', 'UserService', `Password cleared (force reset): ${user_id}`);
    }

    /**
     * The account, or a refusal — the four-line preamble every mutator opened
     * with. Five copies of "read it, throw if it is not there" is five chances
     * for one of them to word the refusal differently or, worse, to forget it
     * and write an UPDATE that silently matches no rows and reports success.
     *
     * `columns` is a hardcoded caller literal, never anything a user supplies:
     * most callers want existence only, and update() wants the row itself.
     *
     * @param {string} user_id
     * @param {string} [columns] SQL column list to read back
     * @returns {Promise<object>} the row
     */
    async _requireUser(user_id, columns = 'user_id') {
        const row = await this.app.Database.get(
            `SELECT ${columns} FROM user_account WHERE user_id = ?`, [user_id]
        );
        if (!row) throw new Error(`User not found: ${user_id}`);
        return row;
    }

    // Parse a raw user_account database row into the canonical user shape
    // (settings as a populated object with all defaults filled in), merging
    // settings with defaults so missing keys are always filled in (handles
    // null, empty, or partial settings).
    //
    // Public because handlers that fetched the row themselves parse it through
    // here too — a private twin behind a one-line `parse()` alias was two names
    // for one function, which is one more than this shape can ever need.
    //
    // ★★ THIS IS THE SHAPE THAT LEAVES THE SERVER, so it never carries the
    // password hash. Every user a client receives is built here, and every row
    // it is built from is a `SELECT *`. The hash used to ride along: USER_AUTH
    // sent it on every connect and the client cached it in localStorage. The
    // three things that need it — login, set-password, change-password — read
    // it from their own row or the session row, never from this shape.
    parse(row) {
        const { password_hash: _secret, ...fields } = row;
        const parsed = parseJsonObject(fields.settings);
        const out = { ...fields, settings: { ...defaultSettings(), ...parsed } };
        // Resolved capability list + allowed-command list for client-side UI
        // gating (userCan / canRun). The server still re-checks every request
        // from the role string; these are convenience only.
        out.caps             = this.app.Authz ? [...this.app.Authz.capsForRole(row.role)] : [];
        out.allowed_commands = this.app.Authz ? this.app.Authz.allowedCommands(row.role)  : [];
        return out;
    }
}
