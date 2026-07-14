// ============================================================================
// AUTHZ
// ============================================================================
// Authorization policy — the single source of truth for who can do what.
//
// Gates check CAPABILITIES, never role names. A role is just a named bundle of
// capabilities; adding a role (giving it capabilities) makes every existing
// gate work for it with zero code changes.
//
// The policy lives in three database tables (authz_role, authz_role_grant,
// authz_command — seeded in migration 0013) and is loaded into memory once at
// startup, exactly like the *_dict tables. It is never queried at request
// time; a future policy editor re-applies changes by calling load() again.
//
// Unlisted commands fail closed to _DEFAULT_CAP. This is a code contract, not
// stored data — persisting it would make the fail-closed invariant editable.
// ============================================================================

import { log } from '../../../shared/Utils.js';

const _DEFAULT_CAP = 'system.admin';

export class Authz {
    constructor(app) {
        this.app         = app;
        this._roleCaps   = new Map();   // role token -> Set(capability)
        this._cmdCap     = new Map();   // command   -> required capability
        this._roles      = [];          // all declared role names
        this._assignable = [];          // roles offered to human accounts, in sort order
    }

    // Load + resolve the policy tables into in-memory maps. Called once at
    // startup; call again after a policy edit to re-apply without a restart.
    async load() {
        const role_rows  = await this.app.Database.all(
            `SELECT role_name, extends_role, is_assignable, sort_order
               FROM authz_role ORDER BY sort_order`);
        const grant_rows = await this.app.Database.all(
            `SELECT role_name, capability FROM authz_role_grant`);
        const cmd_rows   = await this.app.Database.all(
            `SELECT command, capability FROM authz_command`);

        // command -> required capability
        this._cmdCap = new Map();
        for (const r of cmd_rows) this._cmdCap.set(r.command, r.capability);

        // role -> { extends, grants } definitions
        const defs = {};
        for (const r of role_rows) defs[r.role_name] = { extends: r.extends_role, grants: [] };
        for (const g of grant_rows) defs[g.role_name]?.grants.push(g.capability);

        this._roles      = role_rows.map(r => r.role_name);
        this._assignable = role_rows.filter(r => r.is_assignable).map(r => r.role_name);

        // role -> Set(capabilities), resolving `extends` transitively
        this._roleCaps = new Map();
        const resolve = (name, seen = new Set()) => {
            if (this._roleCaps.has(name)) return this._roleCaps.get(name);
            if (seen.has(name)) return new Set();           // cycle guard
            seen.add(name);
            const def = defs[name] ?? {};
            const set = new Set();
            if (def.extends) for (const c of resolve(def.extends, seen)) set.add(c);
            for (const c of (def.grants ?? [])) set.add(c);
            this._roleCaps.set(name, set);
            return set;
        };
        for (const name of this._roles) resolve(name);

        log(this.app, 'INFO', 'Authz',
            `Loaded policy: ${this._roles.length} role(s), ${this._cmdCap.size} command(s)`);
    }

    // Union capability set for a stored role string ('&'-joined tokens).
    capsForRole(role_str) {
        const set = new Set();
        for (const tok of String(role_str || '').split('&').filter(Boolean)) {
            for (const c of (this._roleCaps.get(tok) ?? [])) set.add(c);
        }
        return set;
    }

    // Capability required to run a command (fail-closed default for unlisted).
    requiredCap(command) {
        return this._cmdCap.get(command) ?? _DEFAULT_CAP;
    }

    // Does this role string grant the capability the command needs?
    can(role_str, command) {
        return this.capsForRole(role_str).has(this.requiredCap(command));
    }

    // Does this role string hold a specific capability? (row-level gates)
    hasCap(role_str, cap) {
        if (!cap) return true;
        return this.capsForRole(role_str).has(cap);
    }

    // Role names that may be assigned to human accounts (machine identities
    // like 'ai' are declared but not assignable), in display order.
    validRoles() {
        return this._assignable;
    }
}
