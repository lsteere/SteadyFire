// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// routineNotify.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ ONE MESSAGE, EVERY CHANNEL (migration 2034). alert_.message_template was
// written once and read by the app notification, the email body and the spoken
// TTS alike, so the three could not drift. Split across three routine actions,
// a person would type the same sentence three times.
//
// The routine states it once, it is resolved ONCE at the top of the run into
// context.message, and every action references it as {message}. Three
// properties fall out, and the third is the one that would have shipped broken:
//
//   1. The email and the spoken line are the same sentence by construction.
//   2. A template containing {message} does not recurse — it is resolved before
//      context.message exists, so a self-reference stays literal text.
//   3. LEVEL 0 MEANS "UNSTATED", NOT "NOMINAL". Nominal is the QUIETEST rung,
//      and routine.level defaults to 0 — so injecting it as Urgency would drop
//      every existing routine's Play from the adapter default (SERIOUS) to the
//      quietest sound, silently, on the next restart.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Routine } from '../server/classes/routine/Routine.js';

// A Routine wired to stubs, recording what each command actually SENT and what
// reached the notification layer.
function harness(routine, actions, { level = 0 } = {}) {
    const Sent_ = [];
    const Notified_ = [];
    const Lines_ = [];

    const app = {
        Database: {
            get:  async () => ({ routine_cid: 'Rout.test', name: 'Test Routine', enabled: 1, level, ...routine }),
            all:  async () => actions.map((a, i) => ({
                execution_order: i + 1, action_type: 'command',
                target_cid: null, command: null, params: null, delay_ms: null,
                target_routine_cid: null, on_error: 'continue', enabled: 1,
                is_parallel: 0, is_dangling: 0, dangling_cid: null,
                ...a,
            })),
        },
        EventLog: { record() {} },
        Group: { getGroup: () => null },
        Notification: {
            // The real one scrubs cids; the substitution itself is what matters
            // here and is exercised through the same {token} shape.
            _renderText: async (tpl, ctx) => String(tpl ?? '').replace(
                /\{(\w+)\}/g, (m, k) => (ctx[k] !== undefined ? String(ctx[k]) : m)),
            notify: async (spec) => { Notified_.push(spec); },
        },
        DeviceService: {
            isTargetAvailable: () => true,
            isAnnunciatorService: () => false,
            whenSilent: async () => {},
            processClusterCommand: async (cid, command, value) => {
                Sent_.push({ cid, command, value });
                return { status: 'ok' };
            },
        },
    };

    const realLog = console.log;
    console.log = (l) => { Lines_.push(String(l)); };
    return { Rt_: new Routine(app), Sent_, Notified_, Lines_,
             restore: () => { console.log = realLog; } };
}

const play = (extra = {}) => ({
    action_type: 'command', target_cid: 'Local.host.server.2910.6', command: 'Play', ...extra,
});
const notify = (params) => ({ action_type: 'notify', params: JSON.stringify(params) });

test('the message is resolved ONCE and every channel says the same thing', async () => {
    const H = harness(
        { message_template: '{source_device_name} has detected a water leak!' },
        [
            notify({ channel: 'app_notification', target_users: 'all' }),
            notify({ channel: 'email', target_users: 'all' }),
            play({ params: JSON.stringify({ Message: '{message}' }) }),
        ],
    );
    try {
        await H.Rt_.executeRoutine('Rout.test', {
            routine_cid: 'Rout.test', depth: 0, run_by: 'test',
            source_device_name: 'Basement Sensor',
        });
        const spoken = H.Sent_[0].value.Message;
        assert.equal(spoken, 'Basement Sensor has detected a water leak!');
        // Both notify actions carry the identical resolved string.
        assert.equal(H.Notified_.length, 2);
        for (const n of H.Notified_) assert.equal(n.context.message, spoken);
    } finally { H.restore(); }
});

test('a routine with no message of its own falls back to its NAME', async () => {
    // The alert path disagreed with itself here: the dedupe key fell back to
    // the name, while the TTS site used `|| ''` and then threw "TTS text is
    // empty". So an alert with no template deduped fine and could not speak.
    const H = harness({ name: 'Front Door Opened', message_template: null },
        [play({ params: JSON.stringify({ Message: '{message}' }) })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Message, 'Front Door Opened');
    } finally { H.restore(); }
});

test('★ {message} inside the template itself does not recurse', async () => {
    // Resolved before context.message exists, so a self-reference is left as
    // literal text rather than looping or resolving to a previous run's value.
    const H = harness({ message_template: 'Repeating: {message}' },
        [play({ params: JSON.stringify({ Message: '{message}' }) })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Message, 'Repeating: {message}');
    } finally { H.restore(); }
});

test('★★ level 0 sends NO Urgency — unstated is not Nominal', async () => {
    // Nominal is the quietest rung. Injecting 0 would silently drop every
    // existing routine's Play to it, which is the Number(null)===0 trap one
    // level up from where it was first paid for.
    const H = harness({}, [play({ params: JSON.stringify({ Sound: 'chime.wav' }) })], { level: 0 });
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Urgency, undefined);
    } finally { H.restore(); }
});

test('a stated level rides onto the command as Urgency', async () => {
    const H = harness({}, [play({ params: JSON.stringify({ Sound: 'chime.wav' }) })], { level: 3 });
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Urgency, 3);
    } finally { H.restore(); }
});

test('an Urgency the user set on the action WINS over the routine level', async () => {
    // The injection fills a gap; it does not overrule an answer already given.
    const H = harness({}, [play({ params: JSON.stringify({ Urgency: 1 }) })], { level: 3 });
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Urgency, 1);
    } finally { H.restore(); }
});

test('★ a dry run never sends — an email cannot be recalled', async () => {
    const H = harness({ message_template: 'Leak!' },
        [notify({ channel: 'email', target_users: 'all' })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test', dry_run: true });
        assert.deepEqual(H.Notified_, []);
    } finally { H.restore(); }
});

test('a notify action carries the routine name and level, not a second query', async () => {
    const H = harness({ name: 'Water Leak', message_template: 'Leak in {source_device_name}' },
        [notify({ channel: 'email', target_users: 'role', target_role: 'admin' })], { level: 3 });
    try {
        await H.Rt_.executeRoutine('Rout.test', {
            routine_cid: 'Rout.test', depth: 0, run_by: 'test', source_device_name: 'Basement',
        });
        const n = H.Notified_[0];
        assert.equal(n.name, 'Water Leak');
        assert.equal(n.level, 3);
        assert.equal(n.source_cid, 'Rout.test');
        assert.equal(n.action.channel, 'email');
        assert.equal(n.action.target_role, 'admin');
        assert.equal(n.context.message, 'Leak in Basement');
    } finally { H.restore(); }
});

test('★ a notify action has no target, so the offline skip cannot reach it', async () => {
    // ⚠ "The email was skipped because a speaker was unplugged" must not merely
    // be avoided — it must be UNREACHABLE. The skip is keyed on target_cid, and
    // a notify row has none.
    //
    // The stub mirrors DeviceService.isTargetAvailable's real null branch
    // ("a cid that names nothing is available") and puts every real target
    // offline. Writing it as a flat `() => false` was the first attempt and it
    // tested nothing true: it asserted a contract the live function does not
    // have, and went red against correct code.
    const H = harness({ message_template: 'Leak!' }, [
        notify({ channel: 'email', target_users: 'all' }),
        play(),                                    // a real target, and it IS offline
    ]);
    H.Rt_.app.DeviceService.isTargetAvailable = (cid) => !cid;
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Notified_.length, 1, 'the email must still go out');
        assert.deepEqual(H.Sent_, [], 'the offline speaker must still be skipped');
    } finally { H.restore(); }
});
