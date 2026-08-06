// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ProtocolAdapter.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The bug: removeNode() was implemented on Matter and declared NOWHERE else —
// not on the base class that defines the interface contract. NODE_REMOVE calls
// it through app[node.protocol], so deleting a YoLink device threw
// "adapter.removeNode is not a function" out of the command handler. The user
// saw INTERNAL_ERROR; nothing was deleted, because the throw happened one line
// before the database cleanup.
//
// Nothing could have caught that. The base class is the only place the contract
// is written down, and it simply omitted the method — so there was no gap to
// notice, in any file, from any angle. Every future adapter had the same
// landmine armed.
//
// The rules below are what the base class now states. Rule 1 is the bug itself
// and holds for every adapter that will ever exist; rules 2 and 3 keep the
// can_remove_node flag honest in both directions, so an adapter can neither
// claim an unpair it hasn't written nor quietly ship one nobody can reach.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { ProtocolAdapter } from '../server/classes/protocol/ProtocolAdapter.js';
import { Matter }          from '../server/classes/protocol/Matter.js';
import { YoLink }          from '../server/classes/protocol/YoLink.js';

// Every concrete adapter in the codebase. A new protocol adds a line here.
const ADAPTERS = [
    ['Matter', Matter],
    ['YoLink', YoLink],
];

// Read a prototype's can_remove_node getter without running a constructor —
// adapters need an App reference and a live connection to instantiate.
const flagOf = (Class) => Object.create(Class.prototype).can_remove_node;

test('every adapter inherits removeNode — the call site can never hit a TypeError', () => {
    for (const [name, Class] of ADAPTERS) {
        const Adapter = Object.create(Class.prototype);
        assert.equal(typeof Adapter.removeNode, 'function',
            `${name}.removeNode is not callable — NODE_REMOVE would throw a TypeError`);
    }
});

test('an adapter claiming can_remove_node actually implements it', () => {
    for (const [name, Class] of ADAPTERS) {
        if (!flagOf(Class)) continue;
        assert.notEqual(Class.prototype.removeNode, ProtocolAdapter.prototype.removeNode,
            `${name} declares can_remove_node but inherits the throwing default`);
    }
});

test('an adapter implementing removeNode declares it, or no caller will use it', () => {
    for (const [name, Class] of ADAPTERS) {
        if (Class.prototype.removeNode === ProtocolAdapter.prototype.removeNode) continue;
        assert.equal(flagOf(Class), true,
            `${name} implements removeNode but can_remove_node is false — callers skip it`);
    }
});

test('the base default is false, so a new adapter is refused rather than crashed', () => {
    assert.equal(flagOf(ProtocolAdapter), false);
    assert.equal(typeof ProtocolAdapter.prototype.removeNode, 'function');
});

test('YoLink cannot unpair — its pairing lives in the vendor account', () => {
    // Not an integration gap. getNodeList() rebuilds the registry from the
    // user's YoLink account on every sync, so a local delete cannot stick.
    assert.equal(flagOf(YoLink), false);
});

test('Matter can unpair — it owns its fabric', () => {
    assert.equal(flagOf(Matter), true);
});
