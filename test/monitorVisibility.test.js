// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// monitorVisibility.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// What "Only When Needed" counts as needed. Every assertion here is a product
// decision that reads like an oversight from the outside, which is exactly the
// kind that gets "fixed" back into a bug by the next person to touch the rule:
// a gray not-configured pip does NOT bring a card back, and a switched-off
// record DOES.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    MONITOR_ON_HOME,
    MONITOR_ON_HOME_DEFAULT,
    subsystemsNeedAttention,
    inventoryNeedsAttention,
} from '../client/src/components/_monitorVisibility.js';

const counts = (offline, broken, disabled) => ({
    offline:  { count: offline  },
    broken:   { count: broken   },
    disabled: { count: disabled },
});

test('a not-configured subsystem does not surface its card', () => {
    // ★ The rule that keeps the setting honest. Email with no SMTP set is the
    // normal state of most installs — count it and Subsystem Status is on
    // forever, which makes "Only When Needed" mean "Always".
    assert.equal(subsystemsNeedAttention([
        { key: 'network', state: 'up' },
        { key: 'email',   state: 'not_configured' },
    ]), false);
});

test('down or degraded surfaces the card', () => {
    assert.equal(subsystemsNeedAttention([{ key: 'network', state: 'down' }]), true);
    assert.equal(subsystemsNeedAttention([{ key: 'network', state: 'degraded' }]), true);
});

test('gaps surface the card even while the pip reads up', () => {
    // ★ The bug the reason lines were built for: Bluetooth and Matter both
    // green on a server that could not commission a single device. Key off the
    // pip alone and the card hides itself while holding the one sentence that
    // explains the failure.
    assert.equal(subsystemsNeedAttention([
        { key: 'matter', state: 'up', detail: { gaps: ['no_capability'] } },
    ]), true);
});

test('nothing is needed while the poll has not answered yet', () => {
    // The strip hands us the empty array before the first SYSTEM_STATUS returns.
    // Anything but false here is a card that flashes onto a clean Home on every
    // load and then vanishes.
    assert.equal(subsystemsNeedAttention([]), false);
    assert.equal(subsystemsNeedAttention(null), false);
});

test('switched-off things surface Service Status on their own', () => {
    // ★ Deliberate, and the reverse of what "needs attention" sounds like:
    // nothing is broken. A routine silenced three months ago is
    // indistinguishable from one that never worked, and reminding the user is
    // the whole job. Disabled alone is enough — no offline, no broken.
    assert.equal(inventoryNeedsAttention(counts(0, 0, 7)), true);
});

test('Service Status stays hidden only when all three counts are zero', () => {
    assert.equal(inventoryNeedsAttention(counts(0, 0, 0)), false);
    assert.equal(inventoryNeedsAttention(counts(1, 0, 0)), true);
    assert.equal(inventoryNeedsAttention(counts(0, 2, 0)), true);
    assert.equal(inventoryNeedsAttention(null), false);
});

test('a missing setting reads as never, not as always', () => {
    // The stored server default is "always", but the client used to test
    // `=== 1` — so an account predating the setting has never seen the monitor
    // on Home. Migration 2029 wrote "never" into those rows for the same
    // reason; this pins the fallback so the two cannot drift apart and start
    // showing a user something they never asked for.
    assert.equal(MONITOR_ON_HOME_DEFAULT, MONITOR_ON_HOME.NEVER);
});
