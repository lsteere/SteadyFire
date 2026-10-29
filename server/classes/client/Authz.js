// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// AUTHZ
// ============================================================================
// Authorization policy — the single source of truth for who can do what.
//
// Gates check CAPABILITIES, never role names. A role is just a named bundle of
// capabilities; adding a role (giving it capabilities) makes every existing
// gate work for it with zero code changes.
//
// Roles form a numeric TIER ladder (authz_role.tier, 1 = most privileged:
// dev=1, admin=2, user=3). role_name is only a label; anything that needs
// "at least admin" compares tiers via roleAtLeast(), never string names.
// Off-ladder machine identities ('ai', is_assignable = 0) match only
// themselves. Each account holds exactly ONE role token.
//
// The policy lives in three database tables (authz_role, authz_role_grant,
// authz_command — seeded in migration 0013, tiered in 0014) and is loaded
// into memory once at startup, exactly like the *_dict tables. It is never
// queried at request time; a future policy editor re-applies changes by
// calling load() again.
//
// Unlisted commands fail closed to _DEFAULT_CAP. This is a code contract, not
// stored data — persisting it would make the fail-closed invariant editable.
// ============================================================================

import { log } from '../../../shared/Utils.js';

const _DEFAULT_CAP = 'system.admin';

export class Authz {
    constructor(app) {
        this.app         = app;
        this._roleCaps   = new Map();   // role -> Set(capability)
        this._roleTier   = new Map();   // role -> numeric tier (1 = highest)
        this._onLadder   = new Set();   // assignable roles participate in tier comparisons
        this._cmdCap     = new Map();   // command -> required capability
        this._roles      = [];          // all declared role names
        this._assignable = [];          // roles offered to human accounts, least → most privileged
        this._roleCmds   = new Map();   // role -> [commands] (memoized from _cmdCap × _roleCaps)
    }

    // Load + resolve the policy tables into in-memory maps. Called once at
    // startup; call again after a policy edit to re-apply without a restart.
    async load() {
        const role_rows  = await this.app.Database.all(
            `SELECT role_name, extends_role, is_assignable, tier
               FROM authz_role ORDER BY tier DESC`);
        const grant_rows = await this.app.Database.all(
            `SELECT role_name, capability FROM authz_role_grant`);
        const cmd_rows   = await this.app.Database.all(
            `SELECT command, capability FROM authz_command`);

        // command -> required capability
        this._cmdCap = new Map();
        for (const r of cmd_rows) this._cmdCap.set(r.command, r.capability);

        // tier/ladder maps
        this._roleTier = new Map();
        this._onLadder = new Set();
        for (const r of role_rows) {
            this._roleTier.set(r.role_name, r.tier);
            if (r.is_assignable) this._onLadder.add(r.role_name);
        }

        this._roles      = role_rows.map(r => r.role_name);
        this._assignable = role_rows.filter(r => r.is_assignable).map(r => r.role_name);

        // role -> Set(capabilities), resolving `extends` transitively
        this._roleCaps = Authz.resolveRoleCaps(role_rows, grant_rows);

        this._roleCmds = new Map();     // re-derived lazily from the fresh policy

        log(this.app, 'INFO', 'Authz',
            `Loaded policy: ${this._roles.length} role(s), ${this._cmdCap.size} command(s)`);
    }

    // Pure resolver: role/grant rows -> Map(role_name -> Set(capability)),
    // expanding `extends` transitively (cycles resolve to what was gathered
    // before the revisit — validate cycles separately where they must be
    // rejected). Shared by load() and by authz.update, which validates a DRAFT
    // policy with exactly the semantics the live loader will apply.
    static resolveRoleCaps(role_rows, grant_rows) {
        const defs = {};
        for (const r of role_rows) defs[r.role_name] = { extends: r.extends_role, grants: [] };
        for (const g of grant_rows) defs[g.role_name]?.grants.push(g.capability);

        const caps = new Map();
        const resolve = (name, seen = new Set()) => {
            if (caps.has(name)) return caps.get(name);
            if (seen.has(name)) return new Set();           // cycle guard
            seen.add(name);
            const def = defs[name] ?? {};
            const set = new Set();
            if (def.extends) for (const c of resolve(def.extends, seen)) set.add(c);
            for (const c of (def.grants ?? [])) set.add(c);
            caps.set(name, set);
            return set;
        };
        for (const name of Object.keys(defs)) resolve(name);
        return caps;
    }

    // Capability set for a role (empty set for an unknown role — fail closed).
    capsForRole(role) {
        return this._roleCaps.get(String(role || '')) ?? new Set();
    }

    // Capability required to run a command (fail-closed default for unlisted).
    requiredCap(command) {
        return this._cmdCap.get(command) ?? _DEFAULT_CAP;
    }

    // Does this role grant the capability the command needs?
    can(role, command) {
        return this.capsForRole(role).has(this.requiredCap(command));
    }

    // Does this role hold a specific capability? (row-level gates)
    hasCap(role, cap) {
        if (!cap) return true;
        return this.capsForRole(role).has(cap);
    }

    // Ladder comparison: does `role` sit at or above `target_role`?
    // "admin or above" ⇒ roleAtLeast(user.role, 'admin'). Off-ladder
    // identities (e.g. 'ai') and unknown roles match only themselves.
    roleAtLeast(role, target_role) {
        if (role === target_role) return true;
        if (!this._onLadder.has(role) || !this._onLadder.has(target_role)) return false;
        return this._roleTier.get(role) <= this._roleTier.get(target_role);
    }

    // Every policy-listed command this role may run — the client-side twin of
    // the command gate in Commands.handle(). Sent to the client with the user
    // object so UI gates (canRun / <Gate>) key on the same policy the server
    // enforces. Commands absent from the policy are absent here too: they
    // fail closed server-side, so the UI hides them for everyone.
    allowedCommands(role) {
        const key = String(role || '');
        let cmds = this._roleCmds.get(key);
        if (!cmds) {
            const caps = this.capsForRole(key);
            cmds = [...this._cmdCap]
                .filter(([, cap]) => caps.has(cap))
                .map(([command]) => command);
            this._roleCmds.set(key, cmds);
        }
        return cmds;
    }

    // Role names that may be assigned to human accounts (machine identities
    // like 'ai' are declared but not assignable), least → most privileged.
    validRoles() {
        return this._assignable;
    }

    // Which of those an actor at `actor_role` is allowed to hand out: their own
    // tier and below, never above. Holding `user.admin` used to mean "may assign
    // any role", so an admin could promote themselves to dev and the ladder
    // enforced nothing.
    //
    // ★ ONE RULE, THREE CALLERS — the picker the client renders, the guard on
    // USER_UPDATE_ROLE, and the guard on USER_CREATE all read this. A picker
    // offering a role the guard then refuses is a bug report waiting to happen.
    grantableRoles(actor_role) {
        return this._assignable.filter(role => this.roleAtLeast(actor_role, role));
    }

    // Every command the policy lists. Used by Commands.auditPolicy() to detect
    // policy that has drifted out of step with the registered handlers.
    policyCommands() {
        return [...this._cmdCap.keys()];
    }
}
