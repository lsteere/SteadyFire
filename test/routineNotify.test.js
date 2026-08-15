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
// context.message, and every action references it as {message}. Two properties
// fall out:
//
//   1. The email and the spoken line are the same sentence by construction.
//   2. A template containing {message} does not recurse — it is resolved before
//      context.message exists, so a self-reference stays literal text.
//
// ★ HOW LOUD IS NOT ASKED HERE (migration 2035). A companion `routine.level`
// shipped alongside the message and was removed eleven days later: a Play
// already carries its own Urgency, so the routine was a second answer to a
// question the action had already answered — and its default of 0 was quietly
// failing the email delivery floor on every routine on the box. The message is
// shared because three channels must not DRIFT; loudness is per-action because
// a siren and an email are not loud in the same units.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Routine } from '../server/classes/routine/Routine.js';

// A Routine wired to stubs, recording what each command actually SENT and what
// reached the notification layer.
function harness(routine, actions) {
    const Sent_ = [];
    const Notified_ = [];
    const Lines_ = [];

    const app = {
        Database: {
            get:  async () => ({ routine_cid: 'Rout.test', name: 'Test Routine', enabled: 1, ...routine }),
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
            notify({ channels: ['app_notification'] }),
            notify({ channels: ['email'], target_users: 'all' }),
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

test('★★ a routine INVENTS no Urgency — how loud is the action\'s to say', async () => {
    // Migration 2035. routine.level used to be injected into every command's
    // args here, which meant the routine and the Play could each answer "how
    // loud", and the answer a user could SEE was the one that lost. The Play
    // carries its own Urgency argument; a routine that states nothing sends
    // nothing and the adapter lands on its own SERIOUS default.
    const H = harness({}, [play({ params: JSON.stringify({ Sound: 'chime.wav' }) })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Urgency, undefined);
    } finally { H.restore(); }
});

test('an Urgency stated on the action reaches the adapter untouched', async () => {
    // The other half of the same rule: the routine does not invent one, and it
    // does not overwrite the one the user typed either.
    const H = harness({}, [play({ params: JSON.stringify({ Urgency: 1 }) })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Urgency, 1);
    } finally { H.restore(); }
});

test('★ a notify is never handed a level below the delivery floor', async () => {
    // THE BUG MIGRATION 2035 DELETES, pinned so it cannot return. notify() used
    // to pass routine.level straight through, and that column defaulted to 0 —
    // LEVEL.NOMINAL, the quietest rung — where `0 < min_level` silently dropped
    // the email. Every routine on the live box was at 0, so every notify on all
    // twelve of them was being suppressed. SERIOUS is what the field's absence
    // has always meant everywhere else that reads it.
    const H = harness({ message_template: 'Leak!' },
        [notify({ channels: ['email'], target_users: 'all' })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Notified_.length, 1);
        assert.equal(H.Notified_[0].level, undefined,
            'notify() reads no level from the routine — it sets SERIOUS itself');
    } finally { H.restore(); }
});

test('★ a dry run never sends — an email cannot be recalled', async () => {
    const H = harness({ message_template: 'Leak!' },
        [notify({ channels: ['email'], target_users: 'all' })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test', dry_run: true });
        assert.deepEqual(H.Notified_, []);
    } finally { H.restore(); }
});

test('a notify action carries the routine name, not a second query', async () => {
    const H = harness({ name: 'Water Leak', message_template: 'Leak in {source_device_name}' },
        [notify({ channels: ['email'], target_users: 'role', target_role: 'admin' })]);
    try {
        await H.Rt_.executeRoutine('Rout.test', {
            routine_cid: 'Rout.test', depth: 0, run_by: 'test', source_device_name: 'Basement',
        });
        const n = H.Notified_[0];
        assert.equal(n.name, 'Water Leak');
        assert.equal(n.source_cid, 'Rout.test');
        assert.equal(n.action.channel, 'email');
        assert.equal(n.action.target_role, 'admin');
        assert.equal(n.context.message, 'Leak in Basement');
    } finally { H.restore(); }
});

// ── one step, both channels ─────────────────────────────────────────────────
// "Tell Someone" takes one or both channels. Telling somebody is a single
// intent, and two rows that always moved together were two things to order.
// Delivery stays per-channel one level down, because notify()'s repeat
// suppression is keyed by channel — the app row must not silence the email.

test('★★ one action reaches BOTH channels, each dispatched separately', async () => {
    const H = harness({ name: 'Water Leak', message_template: 'Leak!' },
        [notify({ channels: ['app_notification', 'email'], target_users: 'all' })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Notified_.length, 2, 'one action, two deliveries');
        // Each call names ONE channel: notify() is the per-channel primitive and
        // its suppression discriminator depends on that being singular.
        assert.deepEqual(H.Notified_.map(n => n.action.channel).sort(),
            ['app_notification', 'email']);
        // Both say the same sentence — the whole point of the shared message.
        for (const n of H.Notified_) assert.equal(n.context.message, 'Leak!');
    } finally { H.restore(); }
});

test('★ an app-only step carries no audience, because it has none', async () => {
    // The inbox is one shared board: getInbox filters by admin-vs-system and
    // never by user_id. A stored target_role would read as a rule being applied
    // while nothing consults it — the editor used to offer exactly that, and
    // "By role" silently posted to the whole house.
    const H = harness({ message_template: 'Leak!' },
        [notify({ channels: ['app_notification'] })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Notified_.length, 1);
        assert.equal(H.Notified_[0].action.channel, 'app_notification');
        assert.equal(H.Notified_[0].action.target_users, undefined);
        assert.equal(H.Notified_[0].action.target_role,  undefined);
    } finally { H.restore(); }
});

test('a notify with no channel at all is an error, not a silent no-op', async () => {
    // on_error defaults to 'continue', so the throw is logged and the run goes
    // on — but it IS raised and NAMED. A step that says it tells somebody and
    // tells nobody must not pass quietly.
    //
    // ⚠ Asserted on the LOG, not on a return value: executeRoutine returns
    // nothing. The first draft of this test checked `r.actions_run` and went red
    // against correct code — the same mistake this file already records once.
    const H = harness({}, [notify({ channels: [] })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Notified_.length, 0, 'nothing may be delivered');
        assert.ok(H.Lines_.some(l => l.includes('[ERROR]') && l.includes('at least one channel')),
            'the failure must be logged, naming the action');
        assert.ok(H.Lines_.some(l => l.includes('No actions succeeded')),
            'and the run must not report itself as completed');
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
        notify({ channels: ['email'], target_users: 'all' }),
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
