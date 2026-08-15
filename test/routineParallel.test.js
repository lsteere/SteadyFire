// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// routineParallel.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ "DON'T WAIT" (routine_action.is_parallel, migration 2033). A routine runs
// its actions in order and WAITS for each — including waiting out a sound — so
// "play the tone, then say which sensor tripped, then start the siren" comes out
// in that order. A water-leak response needs the opposite shape at the same
// time: tell people and shut the valve at once, without any of that holding up
// the announcement. A per-line flag says which lines decline to hold up the next.
//
// Four properties, and the last two are the ones that bite:
//
//   1. A marked line does not block the line after it.
//   2. THE ROUTINE STILL JOINS. It is not finished until its detached lines are,
//      or the completion log and the run counters describe work that has not
//      happened yet, and a nested run_routine returns with orphans in flight.
//   3. A DETACHED FAILURE IS NAMED. Three lines launched at once and "1 failed"
//      does not say which.
//   4. THE EXECUTOR, NOT THE EDITOR, ENFORCES THE EXCLUSIONS. A stale client or
//      a direct API write can store a flag the editor would never have offered.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Routine } from '../server/classes/routine/Routine.js';

// A Routine driven against stubs, recording the order things START and FINISH —
// which is the only way to tell "ran second" from "did not hold up the first".
//
// Each command action's target_cid doubles as its label. A target listed in
// `slow` does not finish until its gate is released, so ordering is asserted
// without a clock.
function harness(actions, { noisy = [], groups = {} } = {}) {
    const Started_ = [];
    const Finished_ = [];
    const Gates_   = new Map();
    const Lines_   = [];

    const gateFor = (cid) => {
        if (!Gates_.has(cid)) {
            let open;
            const gate = new Promise(resolve => { open = resolve; });
            Gates_.set(cid, { gate, open });
        }
        return Gates_.get(cid);
    };

    const app = {
        Database: {
            get:  async () => ({ routine_cid: 'Rout.test', name: 'Test', enabled: 1 }),
            all:  async () => actions.map((a, i) => ({
                execution_order: i + 1,
                action_type: 'command',
                target_cid: null, command: null, params: null, delay_ms: null,
                target_routine_cid: null, on_error: 'continue', enabled: 1,
                is_parallel: 0, is_dangling: 0, dangling_cid: null,
                ...a,
            })),
        },
        EventLog: { record() {} },
        Group: { getGroup: (cid) => groups[cid] ?? null },
        // executeRoutine resolves the routine's message once at the top of the
        // run (migration 2034), so even a routine with no notify action needs
        // the text chokepoint present. App.Notification is initialized before
        // anything can fire a routine, so this is stubbed rather than guarded.
        Notification: { _renderText: async (tpl) => String(tpl ?? '') },
        DeviceService: {
            isTargetAvailable: () => true,
            isAnnunciatorService: (cid) => noisy.includes(cid),
            whenSilent: async () => {},
            async processClusterCommand(cid) {
                Started_.push(cid);
                if (Gates_.has(cid) || cid.startsWith('slow')) await gateFor(cid).gate;
                if (cid.startsWith('boom')) throw new Error(`${cid} exploded`);
                Finished_.push(cid);
                return { status: 'ok' };
            },
        },
    };

    // Capture the completion line — the failure names are reported there.
    const realLog = console.log;
    console.log = (line) => { Lines_.push(String(line)); };
    const restore = () => { console.log = realLog; };

    return {
        Rt_: new Routine(app), Started_, Finished_, Lines_, restore,
        release: (cid) => gateFor(cid).open(),
        arm:     (cid) => gateFor(cid),
        completion: () => Lines_.find(l => l.includes('Completed') || l.includes('No actions succeeded')),
    };
}

const cmd = (target_cid, extra = {}) => ({ target_cid, command: 'On', ...extra });

test('without the flag, every line waits for the one before it', async () => {
    const H = harness([cmd('a'), cmd('b'), cmd('c')]);
    try {
        await H.Rt_.executeRoutine('Rout.test');
        assert.deepEqual(H.Started_,  ['a', 'b', 'c']);
        assert.deepEqual(H.Finished_, ['a', 'b', 'c']);
    } finally { H.restore(); }
});

test("a marked line does not hold up the next, and the routine still joins", async () => {
    // ★ THE WHOLE POINT, in the shape of the leak routine: a slow notification
    // launches, the valve shuts while it is still going, and the routine does
    // not report finished until the slow one has actually finished.
    const H = harness([cmd('slow-notify', { is_parallel: 1 }), cmd('valve')]);
    H.arm('slow-notify');
    try {
        const run = H.Rt_.executeRoutine('Rout.test');

        // Give the loop a chance to reach and complete the sequential line while
        // the detached one is still gated.
        await new Promise(r => setImmediate(r));
        assert.deepEqual(H.Finished_, ['valve'],
            'the valve must not wait for the notification');

        let done = false;
        run.then(() => { done = true; });
        await new Promise(r => setImmediate(r));
        assert.equal(done, false, 'the routine must not finish before its detached line');

        H.release('slow-notify');
        await run;
        assert.deepEqual(H.Finished_, ['valve', 'slow-notify']);
    } finally { H.restore(); }
});

test('a detached failure is NAMED in the completion line, not just counted', async () => {
    const H = harness([cmd('boom-email', { is_parallel: 1 }), cmd('valve')]);
    try {
        await H.Rt_.executeRoutine('Rout.test');
        const line = H.completion();
        assert.match(line, /failed:/);
        assert.match(line, /boom-email exploded/);
        // The order is what distinguishes it from the other two launched lines.
        assert.match(line, /\[1\]/);
    } finally { H.restore(); }
});

test('a failed detached line does not stop the sequential ones', async () => {
    const H = harness([cmd('boom-email', { is_parallel: 1 }), cmd('valve'), cmd('siren')]);
    try {
        await H.Rt_.executeRoutine('Rout.test');
        assert.deepEqual(H.Finished_, ['valve', 'siren']);
    } finally { H.restore(); }
});

test('★ a NOISEMAKER target ignores the flag, however it got there', async () => {
    // The per-output queue serialises plays regardless, so the flag could not
    // deliver concurrency — it would only make the order ambiguous. Enforced
    // here rather than only hidden in the editor, because a stale client or a
    // direct API write can store it.
    const H = harness(
        [cmd('speaker', { is_parallel: 1 }), cmd('siren-step')],
        { noisy: ['speaker'] },
    );
    H.arm('speaker');
    try {
        const run = H.Rt_.executeRoutine('Rout.test');
        await new Promise(r => setImmediate(r));
        assert.deepEqual(H.Started_, ['speaker'],
            'the marked speaker must still block the line after it');
        H.release('speaker');
        await run;
        assert.deepEqual(H.Finished_, ['speaker', 'siren-step']);
    } finally { H.restore(); }
});

test('a GROUP containing a noisemaker ignores the flag too', async () => {
    // A mixed group still ends up behind a speaker's queue. DeviceService
    // answers null for a group cid on purpose, so expanding it is this layer's
    // job — and forgetting to would let "sound the whole house" go parallel.
    const H = harness(
        [cmd('Group.speakers', { is_parallel: 1 })],
        { noisy: ['spk-1'], groups: { 'Group.speakers': { name: 'Speakers', members: ['plug-1', 'spk-1'] } } },
    );
    try {
        assert.equal(H.Rt_._runsInParallel({ is_parallel: 1, action_type: 'command', target_cid: 'Group.speakers' }), false);
        // A group with nothing that sounds is an ordinary target.
        H.Rt_.app.Group.getGroup = () => ({ name: 'Plugs', members: ['plug-1', 'plug-2'] });
        assert.equal(H.Rt_._runsInParallel({ is_parallel: 1, action_type: 'command', target_cid: 'Group.plugs' }), true);
    } finally { H.restore(); }
});

test('a delay can never be parallel — it would delay nothing', async () => {
    const H = harness([]);
    try {
        assert.equal(H.Rt_._runsInParallel({ is_parallel: 1, action_type: 'delay' }), false);
        assert.equal(H.Rt_._runsInParallel({ is_parallel: 1, action_type: 'command', target_cid: 'lamp' }), true);
        // Absent/0 is sequential — the polarity migration 2033 turns on.
        assert.equal(H.Rt_._runsInParallel({ action_type: 'command', target_cid: 'lamp' }), false);
        assert.equal(H.Rt_._runsInParallel({ is_parallel: 0, action_type: 'command', target_cid: 'lamp' }), false);
    } finally { H.restore(); }
});

test('★ abort still joins the lines already in flight', async () => {
    // on_error='abort' used to `return` straight out of the loop. With detached
    // work that both leaks the rejection and loses the failure from the
    // routine's own report — abort stops STARTING new work, it cannot un-start
    // what is running.
    const H = harness([
        cmd('boom-parallel', { is_parallel: 1 }),
        cmd('boom-seq', { on_error: 'abort' }),
        cmd('never'),
    ]);
    try {
        await H.Rt_.executeRoutine('Rout.test');
        assert.equal(H.Started_.includes('never'), false, 'abort must stop later lines');
        const line = H.completion();
        assert.match(line, /stopped at action 2/);
        assert.match(line, /boom-parallel exploded/,
            'the detached failure must survive the abort');
    } finally { H.restore(); }
});
