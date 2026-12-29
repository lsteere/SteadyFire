// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, actingPerson, requireSelfOrAdmin, requireOutranks, isBootstrapWindow, validateNewPassword } from './_shared.js';
import { siteSettings } from '../../Config.js';
import { LoginThrottle } from '../LoginThrottle.js';
import { COMMANDS, ERRORS, EVENTS, CAP, DISCLAIMER_VERSION } from '../../../../shared/Shared.js';
import { NAME as BRAND } from '../../../../shared/Brand.js';
import bcrypt from 'bcrypt';

// A deliberately vague failure for a bad email OR a bad password, so the login
// response can't be used to tell a registered email from an unregistered one
// (account enumeration). Paired with _burnPasswordCompare() below so the two
// paths also match on timing.
// An account with no password yet gets the same answer, so it carries the one
// hint such a person needs.
const _LOGIN_FAILED = 'Invalid email or password. If you were emailed a link to set your password, use it first.';

// The longest an email address can be (RFC 5321).
const _MAX_EMAIL_LENGTH = 254;

const _SETUP_CODE_WRONG = 'That setup code is not correct. It is printed at the end of the install, ' +
    'and saved in the file setup-code beside config.json.';

// Spend the same ~bcrypt time on the unknown-email path that a real password
// check costs, so response timing can't distinguish the two either. The decoy
// hash is computed once, lazily; its value never matches any real password.
let _decoyHashPromise = null;
async function _burnPasswordCompare(password) {
    if (!_decoyHashPromise) _decoyHashPromise = bcrypt.hash('decoy-not-a-real-password', 12);
    try { await bcrypt.compare(String(password ?? ''), await _decoyHashPromise); }
    catch { /* timing equalizer only — result is discarded */ }
}

// ============================================================================
// USER HANDLERS — user account and settings
// ============================================================================


// Build the password-set link a user clicks from an invite/reset email.
// Both kinds use the same ?invite=<token> param — the token's kind is known
// server-side, so the client needs only one landing path.
function _buildInviteLink(app, token) {
    const base = app.getPublicUrl();
    return `${base}/?invite=${token}`;
}

// Send an invite (new account) or reset (admin forced) email with the link.
async function _sendInviteEmail(app, recipient, token, kind) {
    const link    = _buildInviteLink(app, token);
    const isReset = kind === 'reset';
    const subject = isReset
        ? `${BRAND} — reset your password`
        : `${BRAND} — you have been invited`;
    const intro = isReset
        ? `An administrator has reset your ${BRAND} password. Use the link below to set a new one:`
        : `You have been invited to ${BRAND} home automation. Use the link below to set your password and sign in:`;
    const text = `${intro}\n\n${link}\n\nThis link will expire. If you did not expect this email, you can safely ignore it.`;
    await app.Notification.sendDirectEmail({ to: recipient, subject, text });
}

export function userHandlers(app) {
    const Throttle = new LoginThrottle(app);

    // Count this attempt, or refuse it. Before anything is looked up or awaited.
    function countAttempt(keys) {
        const locked_minutes = Throttle.take(keys);
        if (locked_minutes > 0) {
            throw new CommandError(ERRORS.LOGIN_THROTTLED,
                `Too many failed sign-in attempts. Try again in ${locked_minutes} minute(s).`);
        }
    }

    // A counted attempt that failed. Locked now means this one began it: an
    // attempt made while locked never gets this far.
    function recordRefused(keys, method, why, { account = null, connection = null } = {}) {
        app.ServerEvents?.signIn('refused', { method, why, connection,
            person: actingPerson(account), locked_minutes: Throttle.lockedMinutes(keys) });
    }

    // The signed-in person proves they know their password. Counted like a
    // sign-in, under the account, so a stolen session cannot guess freely.
    async function requireOwnPassword(current_password, user, missing = 'Current password is incorrect') {
        if (!current_password) throw new CommandError(ERRORS.PASSWORD_INCORRECT, missing);
        const throttle_keys = { user_id: user.user_id };
        countAttempt(throttle_keys);
        const valid = user.password_hash != null
            && await bcrypt.compare(String(current_password), user.password_hash);
        if (!valid) {
            recordRefused(throttle_keys, 'own_password', 'wrong_password', { account: user });
            throw new CommandError(ERRORS.PASSWORD_INCORRECT, 'Current password is incorrect');
        }
        Throttle.clear(throttle_keys);
    }

    return {

        // Find or create user.
        // - email provided: look up by email; create if new. (PWA login flow)
        // - user_id provided: existing behavior — load by UUID.
        // - neither: create anonymous user. (fallback)
        [COMMANDS.USER_GET_ALL]: async (_params, user) => {
            const rows = await app.Database.all(
                `SELECT user_id, email, display_name, role,
                        created_at, last_seen_at, last_login_at
                   FROM user_account ORDER BY email`
            );
            // Assignable roles ride along so the role picker is policy-driven —
            // never hardcoded in the client. Narrowed to what THIS caller may
            // actually grant, so the picker cannot offer a choice the guard on
            // USER_UPDATE_ROLE will refuse.
            return { users: rows, roles: app.Authz.grantableRoles(user.role) };
        },

        [COMMANDS.USER_AUTH]: async (params, user) => {
            // `site` rides alongside the user rather than inside it: it is a
            // fact about the BOX, not about this person, and burying a system
            // fact in a user record is how two things start disagreeing. Its
            // timezone USED to be a settings key (migration 2087), and the two
            // things duly disagreed: the scheduler kept the box's clock while
            // the event log rendered the reader's, so one firing printed two
            // times. Reading it is not an admin act, so it cannot come from
            // SYSTEM_CONFIG_GET — see siteSettings(). Changing it still is.
            return {
                user:     app.User.parse(user),
                site:     siteSettings(app),
            };
        },

        [COMMANDS.USER_GET]: async (params, user) => {
            // Pure lookup — NEVER creates an account. Account creation is
            // admin-only and invite-gated via USER_CREATE. A baseline user may
            // read only their own row; admins may read anyone.
            let row;
            if (params?.email) {
                const email = String(params.email).trim().toLowerCase();
                row = await app.Database.get(
                    `SELECT * FROM user_account WHERE email = ?`, [email]
                );
            } else {
                row = await app.Database.get(
                    `SELECT * FROM user_account WHERE user_id = ?`, [params?.user_id ?? '']
                );
            }
            if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'User not found');
            requireSelfOrAdmin(row.user_id, user);
            return { user: app.User.parse(row) };
        },

        [COMMANDS.USER_CREATE]: async (params, user) => {
            requireParams(params, ['email']);
            const email = String(params.email).trim().toLowerCase();
            if (!email.includes('@')) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'A valid email is required');
            }
            const role = params.role || 'user';
            if (!app.Authz.validRoles().includes(role)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Invalid role value');
            }
            // Creating an account is another way to grant a role — the same
            // ceiling applies, or the guard on USER_UPDATE_ROLE is just a detour.
            if (!app.Authz.roleAtLeast(user.role, role)) {
                throw new CommandError(ERRORS.FORBIDDEN,
                    'You cannot grant a role above your own');
            }

            let new_user;
            try {
                new_user = await app.User.createInvited(email, role, params.display_name ?? null);
            } catch (err) {
                throw new CommandError(ERRORS.INVALID_REQUEST, err.message);
            }

            // Send the invite email. If it fails, roll the account back so the
            // admin can retry cleanly (the token cascades away with the user).
            const token = await app.Session.createInviteToken(new_user.user_id, 'invite');
            try {
                await _sendInviteEmail(app, email, token, 'invite');
            } catch (err) {
                await app.User.delete(new_user.user_id).catch(() => {});
                throw new CommandError(ERRORS.INTERNAL_ERROR,
                    `User created but invite email failed: ${err.message}`);
            }

            return { user: new_user };
        },

        [COMMANDS.USER_UPDATE]: async (params, user) => {
            requireParams(params, ['user_id']);
            requireSelfOrAdmin(params.user_id, user);
            requireOutranks(app, await app.User.getById(params.user_id), user);
            let result_user = null;
            if (params.settings) {
                result_user = await app.User.update(params.user_id, params.settings);
            }
            // ★ YOUR OWN EMAIL IS HOW YOU SIGN IN, and where a reset link goes, so
            // changing it takes the password, as changing the password does: a
            // stolen session could otherwise lock its owner out. An admin
            // changing someone else's has no such password to give.
            if (params.email !== undefined && params.user_id === user.user_id
                && String(params.email).trim().toLowerCase() !== user.email) {
                await requireOwnPassword(params.current_password, user,
                    'Type your current password to change your email address');
            }
            if (params.display_name !== undefined || params.email !== undefined) {
                result_user = await app.User.updateProfile(params.user_id, {
                    display_name: params.display_name,
                    email:        params.email,
                });
            }
            if (!result_user) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Nothing to update');
            }
            return { user: result_user };
        },

        [COMMANDS.USER_UPDATE_ROLE]: async (params, user) => {
            requireParams(params, ['target_user_id', 'role']);
            if (!app.Authz.validRoles().includes(params.role)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Invalid role value');
            }

            // ★ NOBODY GRANTS WHAT THEY DO NOT HOLD. Holding `user.admin` used to
            // mean you could hand out ANY assignable role, so every admin was one
            // click from promoting themselves to dev — the role gate was a
            // suggestion. Tier comparison, never a name check: a future role sits
            // wherever its tier puts it without this line changing.
            //
            // ⚠ Do NOT try to achieve this by clearing authz_role.is_assignable on
            // dev. `_onLadder` is built from that same flag, so dev would drop off
            // the tier ladder entirely and roleAtLeast('dev', 'admin') would go
            // FALSE — stripping every real dev account of every "admin or above"
            // gate in the system. The flag means "offered in the picker"; this is
            // the lever for "may be granted".
            if (!app.Authz.roleAtLeast(user.role, params.role)) {
                throw new CommandError(ERRORS.FORBIDDEN,
                    'You cannot grant a role above your own');
            }
            // …and nobody re-ranks someone above them, which would otherwise
            // let an admin demote a dev to user.
            requireOutranks(app, await app.User.getById(params.target_user_id), user);

            const updated = await app.User.updateRole(params.target_user_id, params.role);
            // Broadcast so the affected user's open sessions update their
            // capabilities/UI live, without needing to log out and back in. The
            // server already enforces the new role on every request; this just
            // keeps the client UI in sync immediately. Send the resolved caps
            // and allowed commands so capability/command UI gates update
            // without recomputing the policy.
            app.broadcastEvent(EVENTS.USER_ROLE_CHANGED, {
                user_id:          params.target_user_id,
                role:             updated.role,
                caps:             [...app.Authz.capsForRole(updated.role)],
                allowed_commands: app.Authz.allowedCommands(updated.role),
            }, { user_id: params.target_user_id });
            return { user: updated };
        },

        [COMMANDS.USER_DELETE]: async (params, user) => {
            requireParams(params, ['user_id']);
            if (params.user_id === user.user_id) {
                throw new CommandError(ERRORS.FORBIDDEN, 'You cannot delete your own account');
            }
            // Refuse to delete the last account that can administer users
            // (self-lockout guard). Capability-based so any future role that
            // grants user-admin counts, not just the literal 'admin' token.
            const target = await app.User.getById(params.user_id);
            requireOutranks(app, target, user);
            if (target && app.Authz.hasCap(target.role, CAP.USER_ADMIN)) {
                const rows = await app.Database.all(`SELECT role FROM user_account`);
                const admin_count = rows.filter(
                    r => app.Authz.hasCap(r.role, CAP.USER_ADMIN)
                ).length;
                if (admin_count <= 1) {
                    throw new CommandError(ERRORS.FORBIDDEN, 'Cannot delete the last admin');
                }
            }
            await app.User.delete(params.user_id);
            return {};
        },

        [COMMANDS.USER_FORCE_RESET]: async (params, user) => {
            requireParams(params, ['target_user_id']);
            const target = await app.User.getById(params.target_user_id);
            if (!target) {
                throw new CommandError(ERRORS.NOT_FOUND, 'User not found');
            }
            // ★ Never your own. It clears the password, and on a box with one
            // account that leaves no password anywhere — which IS the bootstrap
            // window (isBootstrapWindow), so the next boot mints a setup code and
            // its holder can create a fresh admin. Change Password covers yourself.
            if (target.user_id === user.user_id) {
                throw new CommandError(ERRORS.FORBIDDEN,
                    'You cannot reset your own password this way — use Change Password');
            }
            requireOutranks(app, target, user);
            if (!target.email) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    'User has no email address — cannot send a reset link');
            }

            // Send the email before the destructive changes: if email fails we
            // haven't locked the user out (their existing password still works).
            const token = await app.Session.createInviteToken(target.user_id, 'reset');
            await _sendInviteEmail(app, target.email, token, 'reset');

            await app.User.clearPassword(target.user_id);
            await app.Session.invalidateAllForUser(target.user_id);
            return {};
        },

        // Lets the login page decide, before any submission, whether the
        // password box would be meaningful — during first-run bootstrap it
        // isn't (see USER_LOGIN below), and showing it there just confuses
        // whoever is claiming the very first account.
        [COMMANDS.SYSTEM_BOOTSTRAP_STATUS]: async () => {
            return { bootstrap: await isBootstrapWindow(app) };
        },

        [COMMANDS.USER_LOGIN]: async (params, _user, _token, _onProgress, connection) => {
            // `password` is intentionally NOT required here: during first-run
            // bootstrap (see below) any submitted password is ignored, so the
            // login page omits the field entirely rather than ask for one
            // that does nothing.
            requireParams(params, ['email']);

            const email = String(params.email).trim().toLowerCase();
            if (email.length > _MAX_EMAIL_LENGTH) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'That is too long to be an email address');
            }

            // Refused before any lookup, so a locked-out unknown email and a
            // locked-out real one answer alike — see LoginThrottle.
            const throttle_keys = { email, address: connection?.address, via_tunnel: connection?.via_tunnel === true };
            countAttempt(throttle_keys);

            let user = await app.Database.get(
                `SELECT * FROM user_account WHERE email = ?`, [email]
            );

            const bootstrap = await isBootstrapWindow(app);

            // The first account goes to whoever can read the box's setup code,
            // not to whoever reaches the page first — see SetupCode.
            if (bootstrap) {
                if (!app.SetupCode.matches(params.setup_code)) {
                    recordRefused(throttle_keys, 'setup_code', 'wrong_setup_code', { connection });
                    throw new CommandError(ERRORS.SETUP_CODE_INVALID, _SETUP_CODE_WRONG);
                }
                Throttle.clear(throttle_keys);
            } else {
                requireParams(params, ['password']);
            }

            if (!user) {
                // First-run bootstrap mints the very first account from this
                // email and hands it the full owner role, then sends it to
                // password setup.
                if (bootstrap) {
                    user = await app.User.getOrCreateByEmail(email);
                    // ★ ADMIN, NOT DEV. The first account owns the box and needs
                    // every operational power — users, devices, routines, server
                    // config — and `admin` carries all of them. What it must not
                    // carry is `dev.tools`: a brand-new user was landing in a
                    // developer's console, complete with an AI chat window and
                    // per-note AI flags wired to nothing.
                    //
                    // dev is not a higher grade of owner, it is a different job.
                    // It stays reachable only from an existing dev account (see
                    // USER_UPDATE_ROLE's tier guard), which on a fresh install
                    // means not at all — deliberately, for now. docs/ carries the
                    // SQL to mint one on a box that needs it.
                    await app.User.updateRole(user.user_id, 'admin');
                    return { needs_password_setup: true, user_id: user.user_id };
                }
                // Live system: an unknown email must be INDISTINGUISHABLE from a
                // valid email with the wrong password — same required params,
                // same bcrypt cost, same error — so login can't enumerate which
                // emails have accounts.
                await _burnPasswordCompare(params.password);
                recordRefused(throttle_keys, 'password', 'unknown_account', { connection });
                throw new CommandError(ERRORS.LOGIN_FAILED, _LOGIN_FAILED);
            }

            if (user.password_hash == null) {
                // Passwordless account. The ONLY way to set a password is the
                // emailed invite/reset link — except during first-run bootstrap.
                // We do NOT leak the user_id or offer open setup otherwise, nor
                // that this account is waiting for one — see _LOGIN_FAILED.
                if (bootstrap) {
                    return { needs_password_setup: true, user_id: user.user_id };
                }
                await _burnPasswordCompare(params.password);
                recordRefused(throttle_keys, 'password', 'no_password_set', { account: user, connection });
                throw new CommandError(ERRORS.LOGIN_FAILED, _LOGIN_FAILED);
            }

            // String(): bcrypt throws on anything else, and only for an account
            // that exists.
            const valid = await bcrypt.compare(String(params.password), user.password_hash);
            if (!valid) {
                recordRefused(throttle_keys, 'password', 'wrong_password', { account: user, connection });
                // Same generic error as the unknown-email path above — see _LOGIN_FAILED.
                throw new CommandError(ERRORS.LOGIN_FAILED, _LOGIN_FAILED);
            }
            Throttle.clear(throttle_keys);

            const token = await app.Session.createToken(user.user_id);
            app.ServerEvents?.signIn('signed_in', { method: 'password', person: actingPerson(user), connection });
            return {
                user:     app.User.parse(user),
                token,
                site:     siteSettings(app),            // see USER_AUTH
            };
        },

        [COMMANDS.USER_SET_PASSWORD]: async (params, _user, _token, _onProgress, connection) => {
            requireParams(params, ['new_password']);
            validateNewPassword(params.new_password);

            // Two ways in:
            //   1. invite_token — the normal path; the token identifies the user,
            //      so only the email recipient can claim/reset the account.
            //   2. user_id (tokenless) — allowed ONLY during genuine first-run
            //      bootstrap (no account has a password yet). Once the system is
            //      live this path is closed, so a passwordless account can only
            //      ever be claimed via its emailed invite/reset link.
            let user_id = params.user_id;
            if (params.invite_token) {
                const invite = await app.Session.validateInviteToken(params.invite_token);
                user_id = invite.user_id;
            }
            if (!user_id) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    'Missing user_id or invite_token');
            }

            const user = await app.Database.get(
                `SELECT * FROM user_account WHERE user_id = ?`, [user_id]
            );
            if (!user) {
                throw new CommandError(ERRORS.NOT_FOUND, 'User not found');
            }

            if (!params.invite_token) {
                if (user.password_hash != null) {
                    throw new CommandError(ERRORS.FORBIDDEN,
                        'Password already set — use change password flow');
                }
                // Tokenless claim is permitted only while bootstrapping the very
                // first account. Once any account has a password, the account
                // must be claimed using its emailed invite/reset link.
                if (!(await isBootstrapWindow(app))) {
                    throw new CommandError(ERRORS.FORBIDDEN,
                        'This account must be claimed using its emailed invite link');
                }
                // Checked again here, because this is the call that actually
                // claims the account — USER_LOGIN's check alone could be skipped.
                const throttle_keys = { address: connection?.address };
                countAttempt(throttle_keys);
                if (!app.SetupCode.matches(params.setup_code)) {
                    recordRefused(throttle_keys, 'setup_code', 'wrong_setup_code', { connection });
                    throw new CommandError(ERRORS.SETUP_CODE_INVALID, _SETUP_CODE_WRONG);
                }
                Throttle.clear(throttle_keys);
            }

            const hash = await bcrypt.hash(params.new_password, 12);
            await app.Database.run(
                `UPDATE user_account SET password_hash = ? WHERE user_id = ?`,
                [hash, user_id]
            );
            // Single-use: consume every invite/reset token for the account.
            await app.Session.clearInviteTokens(user_id);
            // The first password closes the bootstrap window for good.
            if (!params.invite_token) await app.SetupCode.retire();

            const updated_user = await app.Database.get(
                `SELECT * FROM user_account WHERE user_id = ?`, [user_id]
            );
            const token = await app.Session.createToken(updated_user.user_id);
            // Every other session ends, as for Change Password. This socket takes
            // the new one first, or the closing that follows could catch it with
            // an old one and the answer would never arrive.
            connection?.authenticated?.(updated_user, token);
            await app.Session.invalidateOthersForUser(updated_user.user_id, token);
            app.ServerEvents?.signIn('signed_in', { method: params.invite_token ? 'link' : 'setup_code',
                person: actingPerson(updated_user), connection });
            return { user: app.User.parse(updated_user), token, site: siteSettings(app) };   // see USER_AUTH
        },

        // Self-service password change for a logged-in user. Unlike
        // USER_SET_PASSWORD (invite/reset/bootstrap only), this always verifies
        // the CURRENT password first, so a hijacked session cannot silently
        // change it. Row-level: operates solely on the caller's own account.
        [COMMANDS.USER_CHANGE_PASSWORD]: async (params, user, token) => {
            requireParams(params, ['current_password', 'new_password']);

            if (user.password_hash == null) {
                // Passwordless accounts have no current password to verify —
                // they must claim via the emailed invite/reset link instead.
                throw new CommandError(ERRORS.FORBIDDEN,
                    'No password is set on this account — use the invite/reset link');
            }

            // Before the count: a new password that is too short is not a guess.
            validateNewPassword(params.new_password);

            await requireOwnPassword(params.current_password, user);

            const hash = await bcrypt.hash(params.new_password, 12);
            await app.Database.run(
                `UPDATE user_account SET password_hash = ? WHERE user_id = ?`,
                [hash, user.user_id]
            );
            await app.Session.invalidateOthersForUser(user.user_id, token);
            // A reset link still outstanding would let its holder set it again.
            await app.Session.clearInviteTokens(user.user_id);
            return {};
        },

        [COMMANDS.USER_LOGOUT]: async (_params, user, token, _onProgress, connection) => {
            await app.Session.invalidateToken(token);
            app.ServerEvents?.signIn('signed_out', { person: actingPerson(user), connection });
            return {};
        },

        // ── Handoff (design/Remote_Access_Design.md §4.4) ──────────────────
        // Signed in at home → the server's remote address, already signed in.
        // The token rides in the URL FRAGMENT, which no request ever carries,
        // so the relay and every server log never see it.
        [COMMANDS.SESSION_HANDOFF]: async (_params, user, token) => {
            if (!app.Remote?.isServing()) {
                throw new CommandError(ERRORS.INVALID_OPERATION,
                    'Remote access is not working right now. Open Server Config → Remote Access to see why.');
            }
            const handoff = app.Session.createHandoffToken(user.user_id, token);
            return { url: `${app.Remote.servingUrl()}/#handoff=${encodeURIComponent(handoff)}` };
        },

        // ★ Counted on the ADDRESS only (D18): it carries no email, and a
        // stranger's guesses must never lock a family out of the handoff.
        [COMMANDS.SESSION_REDEEM_HANDOFF]: async (params, _user, _token, _onProgress, connection) => {
            requireParams(params, ['token']);
            const throttle_keys = { address: connection?.address, via_tunnel: connection?.via_tunnel === true };
            countAttempt(throttle_keys);

            const user_id = await app.Session.redeemHandoffToken(String(params.token));
            const user = user_id == null ? null : await app.Database.get(
                `SELECT * FROM user_account WHERE user_id = ?`, [user_id]
            );
            if (!user) {
                recordRefused(throttle_keys, 'handoff', 'link_expired', { connection });
                throw new CommandError(ERRORS.FORBIDDEN,
                    'That link has expired or was already used. Sign in with your password.');
            }
            Throttle.clear(throttle_keys);

            const token = await app.Session.createToken(user.user_id);
            app.ServerEvents?.signIn('signed_in', { method: 'handoff', person: actingPerson(user), connection });
            return {
                user:     app.User.parse(user),
                token,
                site:     siteSettings(app),            // see USER_AUTH
            };
        },

        // Self-service: records that the caller has accepted the liability/
        // suitability disclaimer at its current version. Row-scoped to the
        // caller's own account, same as USER_CHANGE_PASSWORD.
        [COMMANDS.USER_ACCEPT_DISCLAIMER]: async (params, user) => {
            requireParams(params, ['disclaimer_version']);
            // Only ever record acceptance of THIS server's current disclaimer.
            // Reject a mismatch rather than storing whatever the client sends,
            // so a stale/rogue client can't record acceptance of a version it
            // wasn't actually shown (e.g. pre-accepting a future version).
            if (params.disclaimer_version !== DISCLAIMER_VERSION) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    'Disclaimer version mismatch — please reload and try again');
            }
            const now = new Date().toISOString();
            await app.Database.run(
                `UPDATE user_account SET disclaimer_accepted_at = ?, disclaimer_version = ? WHERE user_id = ?`,
                [now, DISCLAIMER_VERSION, user.user_id]
            );
            const updated = await app.Database.get(
                `SELECT * FROM user_account WHERE user_id = ?`, [user.user_id]
            );
            return { user: app.User.parse(updated) };
        },

    };
}
