// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Authz.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The bug these exist for: USER_UPDATE_ROLE checked only that a role was
// ASSIGNABLE, never that the caller outranked it. Holding `user.admin` — which
// every admin does — therefore meant "may hand out any role", so an admin was
// one click from making themselves dev. The ladder existed and enforced nothing.
//
// A privilege escalation does not throw, log, or look wrong. The only thing
// standing between it and production is an assertion, so the ceiling is tested
// exhaustively rather than by example.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Authz } from '../server/classes/managers/Authz.js';

// The shipped policy, exactly as 2002_seed/2004 put it in authz_role.
// tier 1 = most privileged; `ai` is a machine identity, off the ladder.
const ROLE_ROWS = [
    { role_name: 'user',  extends_role: null,    is_assignable: 1, tier: 3  },
    { role_name: 'admin', extends_role: 'user',  is_assignable: 1, tier: 2  },
    { role_name: 'dev',   extends_role: 'admin', is_assignable: 1, tier: 1  },
    { role_name: 'ai',    extends_role: null,    is_assignable: 0, tier: 99 },
];

const GRANT_ROWS = [
    { role_name: 'user',  capability: 'read' },
    { role_name: 'admin', capability: 'user.admin' },
    { role_name: 'dev',   capability: 'dev.tools' },
    { role_name: 'ai',    capability: 'ai.tools' },
];

// A command per capability, so allowedCommands can be checked for leakage.
const CMD_ROWS = [
    { command: 'user.updateRole', capability: 'user.admin' },
    { command: 'node.getDetails', capability: 'dev.tools'  },
    { command: 'device.getAll',   capability: 'read'       },
];

// Minimal app: load() issues three queries and logs one line.
function fakeApp() {
    return {
        Database: {
            all: async (sql) => {
                if (/authz_role_grant/.test(sql)) return GRANT_ROWS;
                if (/authz_command/.test(sql))    return CMD_ROWS;
                return ROLE_ROWS;
            },
        },
    };
}

async function loadedAuthz() {
    const authz = new Authz(fakeApp());
    await authz.load();
    return authz;
}

test('★ an admin cannot grant dev — the escalation this guard exists for', async () => {
    const authz = await loadedAuthz();
    assert.ok(!authz.grantableRoles('admin').includes('dev'));
    assert.ok(!authz.roleAtLeast('admin', 'dev'));
});

test('a dev can still grant dev, or the role becomes unreachable forever', async () => {
    const authz = await loadedAuthz();
    assert.ok(authz.grantableRoles('dev').includes('dev'));
});

test('everyone can grant at their own tier and below', async () => {
    const authz = await loadedAuthz();
    assert.deepEqual(authz.grantableRoles('user').sort(),  ['user']);
    assert.deepEqual(authz.grantableRoles('admin').sort(), ['admin', 'user']);
    assert.deepEqual(authz.grantableRoles('dev').sort(),   ['admin', 'dev', 'user']);
});

test('★ INVARIANT: the picker offers exactly what the guard permits', async () => {
    // The list handed to the client (grantableRoles) and the check on the way
    // back in (roleAtLeast) are two readings of one rule. If they can disagree
    // for any pair, the UI offers a choice the server then refuses.
    const authz = await loadedAuthz();
    const roles = ['user', 'admin', 'dev', 'ai'];

    for (const actor of roles) {
        const offered = authz.grantableRoles(actor);
        for (const target of roles) {
            assert.equal(
                offered.includes(target),
                authz.roleAtLeast(actor, target) && authz.validRoles().includes(target),
                `picker/guard disagree: ${actor} → ${target}`,
            );
        }
    }
});

test('★ a dev command never reaches an admin — hiding the card is not the gate', async () => {
    // The client bundle ships every command name to the browser, so a hidden
    // Developer card stops the tidy path and nothing else. `dev` extends
    // `admin`, so the inheritance runs one way only and this is the direction
    // that has to hold.
    const authz = await loadedAuthz();

    assert.ok(!authz.can('admin', 'node.getDetails'));
    assert.ok(!authz.allowedCommands('admin').includes('node.getDetails'));
    assert.ok(!authz.allowedCommands('user').includes('node.getDetails'));

    // ...and a dev still inherits everything below it, or the ladder is broken.
    assert.ok(authz.can('dev', 'node.getDetails'));
    assert.ok(authz.can('dev', 'user.updateRole'));
    assert.ok(authz.can('dev', 'device.getAll'));
});

test('★ the machine identity is never grantable, by anyone', async () => {
    // 'ai' is off the ladder (is_assignable = 0). A human account must never be
    // able to take it: it is the identity mcp-bridge authenticates as.
    const authz = await loadedAuthz();
    for (const actor of ['user', 'admin', 'dev', 'ai']) {
        assert.ok(!authz.grantableRoles(actor).includes('ai'), `${actor} was offered 'ai'`);
    }
});
