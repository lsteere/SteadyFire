// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// systemRoutine.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★★ MIGRATION 2036 — the house tells its news as routines. Fourteen of the
// eighteen alerts were reached only by a system_key: HealthMonitor names
// 'matter.unreachable', SyncService names 'node.offline', the fault handler
// names 'system.fault'. No watch, no routine, no cid — a STRING IN CODE.
//
// Everything funnels through Notification.fireSystem, so re-pointing the whole
// subsystem is one function, and these assertions are what say it still lands.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Notification } from '../server/classes/notification/Notification.js';

// Only what fireSystem touches. Routine.executeRoutine is recorded rather than
// run — what is under test is WHICH routine is run and with what context.
function firing({ keys = { 'node.offline': 'Rout.abc' } } = {}) {
    const Ran_ = [];
    const Lines_ = [];
    const N = Object.create(Notification.prototype);
    N.SYSTEM_ROUTINES = new Map(Object.entries(keys));
    N.App = {
        Routine: { executeRoutine: async (cid, ctx) => { Ran_.push({ cid, ctx }); } },
    };
    const realLog = console.log;
    console.log = (l) => { Lines_.push(String(l)); };
    return { N, Ran_, Lines_, restore: () => { console.log = realLog; } };
}

test('★★ a system key runs the routine registered under it', async () => {
    const H = firing();
    try {
        await H.N.fireSystem('node.offline', { source_device_name: 'Freezer' });
        assert.equal(H.Ran_.length, 1);
        assert.equal(H.Ran_[0].cid, 'Rout.abc');
    } finally { H.restore(); }
});

test("★ event_type stays 'system', which three things depend on", async () => {
    // notification_pref is keyed by it; getInbox hides system rows from
    // non-admins; and _isRepeatSuppressed engages ONLY for it — so a flapping
    // subsystem collapses into one email instead of a hundred. Losing this
    // would be silent and would only show up as a mailbox full of duplicates.
    const H = firing();
    try {
        await H.N.fireSystem('node.offline');
        assert.equal(H.Ran_[0].ctx.event_type, 'system');
        assert.equal(H.Ran_[0].ctx.run_by, 'system');
        // executeRoutine needs both to run at all.
        assert.equal(H.Ran_[0].ctx.routine_cid, 'Rout.abc');
        assert.equal(H.Ran_[0].ctx.depth, 0);
    } finally { H.restore(); }
});

test('caller tokens reach the routine, which resolves its message from them', async () => {
    // {source_device_name} in a message_template is resolved against this very
    // object. Dropping the caller's context would render the literal token.
    const H = firing();
    try {
        await H.N.fireSystem('node.offline', { source_device_name: 'Freezer', node_cid: 'Matter.1.9' });
        assert.equal(H.Ran_[0].ctx.source_device_name, 'Freezer');
        assert.equal(H.Ran_[0].ctx.node_cid, 'Matter.1.9');
    } finally { H.restore(); }
});

test('an unknown key runs NOTHING and says so — it does not throw', async () => {
    // HealthMonitor calls this from a probe loop. Throwing would take the
    // monitor down over a missing row; running something else would be worse.
    const H = firing();
    try {
        await H.N.fireSystem('nope.missing');
        assert.equal(H.Ran_.length, 0);
        assert.ok(H.Lines_.some(l => l.includes('System routine key not found')),
            'the miss must be logged, naming the key');
    } finally { H.restore(); }
});

test('★ a caller may override event_type, as the alert path allowed', async () => {
    // The context spread comes last for exactly this. Kept because fire() had
    // the same shape and something may yet depend on it.
    const H = firing();
    try {
        await H.N.fireSystem('node.offline', { event_type: 'routine' });
        assert.equal(H.Ran_[0].ctx.event_type, 'routine');
    } finally { H.restore(); }
});
