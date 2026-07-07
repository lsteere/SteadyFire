// ============================================================================
// AUTHZ
// ============================================================================
// Authorization policy — the single source of truth for who can do what.
//
// Gates check CAPABILITIES, never role names. A role is just a named bundle of
// capabilities; adding a role (giving it capabilities) makes every existing
// gate work for it with zero code changes.
//
// During development the policy lives in an easily-editable file at the project
// root: authz.json. It is loaded into memory once at startup (restart to apply),
// exactly like the *_dict tables. It is designed to graduate to DB tables
// (role_permission + command_permission) later — only load() changes; the
// capability vocabulary and every gate stay put.
// ============================================================================

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { log } from '../../../shared/Utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// managers -> classes -> server -> project root
const POLICY_PATH = path.resolve(__dirname, '../../../authz.json');

export class Authz {
    constructor(app) {
        this.app        = app;
        this._roleCaps  = new Map();   // role token -> Set(capability)
        this._cmdCap    = new Map();   // command   -> required capability
        this._default   = 'system.admin';
        this._roles     = [];          // declared role names
    }

    // Load + resolve authz.json into in-memory maps. Call once at startup.
    async load() {
        const raw = JSON.parse(fs.readFileSync(POLICY_PATH, 'utf8'));

        // command -> capability (invert the editor-friendly capability->commands)
        this._cmdCap = new Map();
        for (const [cap, cmds] of Object.entries(raw.commandsByCapability ?? {})) {
            for (const c of cmds) this._cmdCap.set(c, cap);
        }
        this._default = raw.commandDefault ?? 'system.admin';

        // role -> Set(capabilities), resolving `extends` transitively
        const defs   = raw.roles ?? {};
        this._roles  = Object.keys(defs);
        this._roleCaps = new Map();
        const resolve = (name, seen = new Set()) => {
            if (this._roleCaps.has(name)) return this._roleCaps.get(name);
            if (seen.has(name)) return new Set();           // cycle guard
            seen.add(name);
            const def = defs[name] ?? {};
            const set = new Set();
            const ext = def.extends
                ? (Array.isArray(def.extends) ? def.extends : [def.extends])
                : [];
            for (const parent of ext) for (const c of resolve(parent, seen)) set.add(c);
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
        return this._cmdCap.get(command) ?? this._default;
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

    // Role names that may be assigned to accounts.
    validRoles() {
        return this._roles;
    }
}
