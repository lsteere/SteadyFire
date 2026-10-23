// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, PUBLIC_COMMANDS } from './_shared.js';
import { COMMANDS, EVENTS, ERRORS, CAP } from '../../../../shared/Shared.js';
import { Authz } from '../../managers/Authz.js';
import { log } from '../../../../shared/Utils.js';

// ============================================================================
// AUTHZ HANDLERS — Security Policy editor (dev tools)
// ============================================================================
// authz.get returns the raw policy tables plus the registered-command universe
// so the editor can flag drift in both directions (policy rows with no
// handler, handlers with no policy row). authz.update replaces the whole
// policy transactionally, re-loads Authz, and pushes every account's refreshed
// capability/command set to its live sessions over the same USER_ROLE_CHANGED
// channel the role-change path uses — no client-side changes needed.

const _NAME_RE = /^[a-z][a-z0-9_]*$/;          // role names: single lowercase token
const _CAP_RE  = /^[a-z][a-z0-9_.]*$/;         // capabilities: dotted lowercase token

export function authzHandlers(app) {

    // Snapshot the policy tables (shared by get and update's return value).
    async function readPolicy() {
        const roles = await app.Database.all(
            `SELECT role_name, extends_role, is_assignable, tier
               FROM authz_role ORDER BY tier`);
        const grants = await app.Database.all(
            `SELECT role_name, capability FROM authz_role_grant
              ORDER BY role_name, capability`);
        const commands = await app.Database.all(
            `SELECT command, capability FROM authz_command ORDER BY command`);
        return { roles, grants, commands };
    }

    return {

        [COMMANDS.AUTHZ_GET]: async (_params, _user) => {
            const policy = await readPolicy();
            // The real command universe = registered handlers. Public commands
            // bypass authorization entirely, so they are not part of the policy.
            const known_commands = Object.keys(app.Commands.handlers)
                .filter(c => !PUBLIC_COMMANDS.has(c)).sort();
            // Capability vocabulary offered by the pickers — everything the
            // current policy already uses (no hardcoded privilege lists).
            const capabilities = [...new Set([
                ...policy.grants.map(g => g.capability),
                ...policy.commands.map(c => c.capability),
            ])].sort();
            // Roles currently held by accounts — the editor hides Delete for
            // these (the update guard would reject removing them anyway).
            const in_use = await app.Database.all(
                `SELECT DISTINCT role FROM user_account`);
            return { ...policy, known_commands, capabilities,
                     roles_in_use: in_use.map(r => r.role) };
        },

        [COMMANDS.AUTHZ_UPDATE]: async (params, user) => {
            requireParams(params, ['roles', 'grants', 'commands']);
            const { roles, grants, commands } = params;
            const fail = (msg) => { throw new CommandError(ERRORS.INVALID_REQUEST, msg); };

            if (![roles, grants, commands].every(Array.isArray)) {
                fail('roles, grants, and commands must be arrays');
            }

            // ── Shape validation ────────────────────────────────────────────
            const role_names = new Set();
            for (const r of roles) {
                if (!_NAME_RE.test(r?.role_name ?? '')) fail(`Invalid role name "${r?.role_name}"`);
                if (role_names.has(r.role_name))        fail(`Duplicate role "${r.role_name}"`);
                role_names.add(r.role_name);
                if (!Number.isInteger(r.tier) || r.tier < 1) fail(`Role "${r.role_name}" needs an integer tier ≥ 1`);
                if (r.extends_role != null && r.extends_role === r.role_name) {
                    fail(`Role "${r.role_name}" cannot extend itself`);
                }
            }
            for (const r of roles) {
                if (r.extends_role != null && !role_names.has(r.extends_role)) {
                    fail(`Role "${r.role_name}" extends unknown role "${r.extends_role}"`);
                }
            }
            // Reject extends cycles outright (the runtime resolver tolerates
            // them, but a cycle in a saved policy is always an authoring error).
            const extendsOf = new Map(roles.map(r => [r.role_name, r.extends_role ?? null]));
            for (const name of role_names) {
                const seen = new Set();
                for (let cur = name; cur != null; cur = extendsOf.get(cur)) {
                    if (seen.has(cur)) fail(`Role "${name}" is part of an extends cycle`);
                    seen.add(cur);
                }
            }

            for (const g of grants) {
                if (!role_names.has(g?.role_name))   fail(`Grant references unknown role "${g?.role_name}"`);
                if (!_CAP_RE.test(g?.capability ?? '')) fail(`Invalid capability "${g?.capability}"`);
            }
            const cmd_names = new Set();
            for (const c of commands) {
                if (typeof c?.command !== 'string' || !c.command.trim()) fail('Command rows need a command name');
                if (cmd_names.has(c.command))            fail(`Duplicate command "${c.command}"`);
                cmd_names.add(c.command);
                if (!_CAP_RE.test(c?.capability ?? '')) fail(`Invalid capability "${c?.capability}" on "${c.command}"`);
            }

            // ── Fail-closed protections (evaluated against the DRAFT) ───────
            const draft_caps = Authz.resolveRoleCaps(roles, grants);
            const accounts   = await app.Database.all(`SELECT user_id, role FROM user_account`);

            // Every role in use must survive — deleting a role out from under
            // its accounts would silently strip them to zero capabilities.
            for (const role of new Set(accounts.map(a => a.role))) {
                if (!role_names.has(role)) fail(`Role "${role}" is still assigned to accounts and cannot be removed`);
            }

            // Self-lockout: the caller's role must still be able to run
            // authz.update, or this save would be the last edit anyone makes.
            const update_cap = commands.find(c => c.command === COMMANDS.AUTHZ_UPDATE)?.capability
                ?? 'system.admin';   // fail-closed default, mirrors Authz.requiredCap
            if (!draft_caps.get(user.role)?.has(update_cap)) {
                fail('This change would remove your own access to the policy editor');
            }

            // Last-admin: someone must still be able to administer users.
            const has_admin = accounts.some(a => draft_caps.get(a.role)?.has(CAP.USER_ADMIN));
            if (!has_admin) fail('This change would leave no account able to administer users');

            // ── Transactional replace + live re-load ────────────────────────
            // Use the transaction's own tx handle for every write — calling
            // app.Database.run() here would re-enter the write-serialization
            // chain the transaction already occupies and deadlock it.
            await app.Database.transaction(async (tx) => {
                await tx.run(`DELETE FROM authz_role_grant`);
                await tx.run(`DELETE FROM authz_command`);
                await tx.run(`DELETE FROM authz_role`);
                for (const r of roles) {
                    await tx.run(
                        `INSERT INTO authz_role (role_name, extends_role, is_assignable, tier)
                         VALUES (?, ?, ?, ?)`,
                        [r.role_name, r.extends_role ?? null, r.is_assignable ? 1 : 0, r.tier]);
                }
                // Grants dedupe silently — (role, capability) is the PK.
                const seen_grants = new Set();
                for (const g of grants) {
                    const key = `${g.role_name} ${g.capability}`;
                    if (seen_grants.has(key)) continue;
                    seen_grants.add(key);
                    await tx.run(
                        `INSERT INTO authz_role_grant (role_name, capability) VALUES (?, ?)`,
                        [g.role_name, g.capability]);
                }
                for (const c of commands) {
                    await tx.run(
                        `INSERT INTO authz_command (command, capability) VALUES (?, ?)`,
                        [c.command, c.capability]);
                }
            });

            await app.Authz.load();

            // Push every account's refreshed capability/command set to its live
            // sessions — the client's USER_ROLE_CHANGED handler applies it to
            // whoever is signed in, and Phase 2's route-guard backstop evicts
            // anyone sitting on a page their new policy forbids.
            for (const a of accounts) {
                app.broadcastEvent(EVENTS.USER_ROLE_CHANGED, {
                    user_id:          a.user_id,
                    role:             a.role,
                    caps:             [...app.Authz.capsForRole(a.role)],
                    allowed_commands: app.Authz.allowedCommands(a.role),
                }, { user_id: a.user_id });
            }

            // Audit trail (system_log): who changed the policy and its new size.
            log(app, 'INFO', 'Authz',
                `Security policy updated by ${user.email || user.user_id}`,
                { roles: roles.length, grants: grants.length, commands: commands.length });

            return await readPolicy();
        },
    };
}
