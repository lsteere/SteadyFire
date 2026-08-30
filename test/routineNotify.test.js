// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// routineNotify.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ ONE MESSAGE, EVERY CHANNEL — NOW PER STEP (migration 2039). The sentence
// used to live on the ROUTINE and be referenced as {message}; it now lives on
// the Tell Someone step that says it. The property being defended is unchanged
// and the scope is not: the app row, the email and the spoken line of ONE step
// are one sentence, resolved ONCE, because a step resolves its message before
// dispatching any channel.
//
// ★★ SOUND AND SPEECH ARE CHANNELS OF THAT STEP. They used to be a separate
// `command` row aimed at a speaker, and on the live database every one of them
// sat immediately after a notify — the pair was already a pair, spelled as two
// rows that disagreed about is_parallel in every instance. What that buys, and
// what these tests pin, is that one Play carries both speaker channels: Repeat
// counts the ANNOUNCEMENT, so two Plays would make "say it twice" mean two
// chimes and one message.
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
            // executeRoutine asks TWICE now — once for the Allow gate rows and
            // once for the actions — so a fake that answers every query with the
            // same list hands action rows to the gate and the routine never runs.
            all:  async (sql) => String(sql ?? '').includes('routine_mod') ? [] : actions.map((a, i) => ({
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
            // The speaker passes the same repeat gate the senders do. Each test
            // here fires once, so nothing is a repeat.
            isRepeatSuppressed: () => false,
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

test('★ one step, one resolution — every channel says the same sentence', async () => {
    // The scope moved from the routine to the step; the guarantee did not. All
    // three channels of ONE step read one resolved string, so the email cannot
    // name a different sensor than the speaker does.
    const H = harness({}, [notify({
        channels:        ['app_notification', 'email', 'tts'],
        audience:        ['all'],
        annunciator_cid: 'Local.host.server.2910.6',
        message:         '{source_device_name} has detected a water leak!',
    })]);
    try {
        await H.Rt_.executeRoutine('Rout.test', {
            routine_cid: 'Rout.test', depth: 0, run_by: 'test',
            source_device_name: 'Basement Sensor',
        });
        const said = 'Basement Sensor has detected a water leak!';
        assert.equal(H.Sent_[0].value.Message, said, 'the speaker says it');
        assert.equal(H.Notified_.length, 2, 'app + email');
        for (const n of H.Notified_) assert.equal(n.context.message, said);
    } finally { H.restore(); }
});

test('★★ two Tell Someone steps say their OWN sentences', async () => {
    // What the routine-level field could not express, and the reason the move is
    // not merely a relocation: one routine, two announcements, two sentences.
    const H = harness({}, [
        notify({ channels: ['app_notification'], message: 'The valve is closing.' }),
        notify({ channels: ['app_notification'], message: 'The valve is shut.' }),
    ]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.deepEqual(H.Notified_.map(n => n.context.message),
            ['The valve is closing.', 'The valve is shut.']);
    } finally { H.restore(); }
});

test('★★ {message} in a command argument no longer speaks the routine NAME', async () => {
    // THE RETIRED RULE, PINNED SO IT CANNOT CREEP BACK. context.message used to
    // fall back to the routine's name, so a {message} argument always resolved
    // to something. With the sentence moved onto the Tell Someone step there is
    // no routine-level message left for it to name — and the danger was never
    // that it would stop resolving, it was that it would keep resolving to the
    // TITLE. A speaker announcing "Front Door Opened" to a user who expected a
    // sentence is a plausible wrong answer, which is the kind that survives.
    //
    // {message} was removed from TEMPLATE_TOKENS in the same change, so the
    // editor no longer offers it. This asserts the resolver agrees.
    const H = harness({ name: 'Front Door Opened', message_template: null },
        [play({ params: JSON.stringify({ Message: '{message}' }) })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Message, '{message}',
            'unresolved and visible, never the routine name');
    } finally { H.restore(); }
});

test('★★ {message} in a step\'s sentence reads what the CALLER passed in', async () => {
    // The surviving meaning of the token, and the one System Fault depends on.
    // fireSystem's callers put a `message` in the context — Server.js hands it
    // the fault text — and a step's own sentence composes around it. It is not
    // self-reference: the step's template is resolved AGAINST the incoming
    // context, never against its own output.
    //
    // ⚠ THIS IS WHY executeRoutine NO LONGER WRITES context.message. It used to
    // overwrite the incoming value with the routine's name, which would render
    // this "System fault in Server: System Fault".
    const H = harness({ name: 'System Fault' }, [notify({
        channels: ['app_notification'],
        message:  'System fault in {category}: {message}',
    })]);
    try {
        await H.Rt_.executeRoutine('Rout.test', {
            routine_cid: 'Rout.test', depth: 0, run_by: 'test',
            category: 'Server', message: 'Fatal: disk full',
        });
        assert.equal(H.Notified_[0].context.message,
            'System fault in Server: Fatal: disk full');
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
    const H = harness({},
        [notify({ channels: ['email'], audience: ['all'], message: 'Leak!' })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Notified_.length, 1);
        assert.equal(H.Notified_[0].level, undefined,
            'notify() reads no level from the routine — it sets SERIOUS itself');
    } finally { H.restore(); }
});

test('★ a dry run never sends — an email cannot be recalled', async () => {
    const H = harness({},
        [notify({ channels: ['email'], audience: ['all'], message: 'Leak!' })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test', dry_run: true });
        assert.deepEqual(H.Notified_, []);
    } finally { H.restore(); }
});

test('a notify action carries the routine name, not a second query', async () => {
    const H = harness({ name: 'Water Leak' },
        [notify({ channels: ['email'], audience: ['role:admin'],
                  message: 'Leak in {source_device_name}' })]);
    try {
        await H.Rt_.executeRoutine('Rout.test', {
            routine_cid: 'Rout.test', depth: 0, run_by: 'test', source_device_name: 'Basement',
        });
        const n = H.Notified_[0];
        assert.equal(n.name, 'Water Leak');
        assert.equal(n.source_cid, 'Rout.test');
        assert.equal(n.action.channel, 'email');
        assert.deepEqual(n.action.audience, ['role:admin']);
        assert.equal(n.context.message, 'Leak in Basement');
    } finally { H.restore(); }
});

// ── one step, both channels ─────────────────────────────────────────────────
// "Tell Someone" takes one or both channels. Telling somebody is a single
// intent, and two rows that always moved together were two things to order.
// Delivery stays per-channel one level down, because notify()'s repeat
// suppression is keyed by channel — the app row must not silence the email.

test('★★ one action reaches BOTH channels, each dispatched separately', async () => {
    const H = harness({ name: 'Water Leak' },
        [notify({ channels: ['app_notification', 'email'], audience: ['all'], message: 'Leak!' })]);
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
    const H = harness({}, [notify({ channels: ['app_notification'], message: 'Leak!' })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Notified_.length, 1);
        assert.equal(H.Notified_[0].action.channel, 'app_notification');
        assert.equal(H.Notified_[0].action.audience, undefined);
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
        assert.ok(H.Lines_.some(l => l.includes('[ERROR]') && l.includes('no_channel')),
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
    const H = harness({}, [
        notify({ channels: ['email'], audience: ['all'], message: 'Leak!' }),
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

// ── the speaker channels ────────────────────────────────────────────────────
// What the merge actually has to get right. These are the properties that were
// free when speaking was its own row and are earned by construction now.

test('★★ one Play carries BOTH speaker channels, never one each', async () => {
    // Repeat counts the ANNOUNCEMENT — a sound and the words after it are one
    // thing said once (Local._buildJobs). Two Plays would queue as two, so a
    // user who asked for two announcements would count two chimes and hear one
    // message. The channels choose the PARTS of a single Play.
    const H = harness({}, [notify({
        channels:        ['sound', 'tts'],
        annunciator_cid: 'Local.host.server.2910.6',
        message:         'Water leak in the basement.',
        Sound: 'alarm.wav', Volume: 100, Repeat: 2,
    })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_.length, 1, 'ONE Play, not one per channel');
        assert.equal(H.Sent_[0].command, 'Play');
        assert.deepEqual(H.Sent_[0].value,
            { Sound: 'alarm.wav', Volume: 100, Repeat: 2, Message: 'Water leak in the basement.' });
    } finally { H.restore(); }
});

test('★ a tts-only step sends the EMPTY sound, not an absent one', async () => {
    // The editor's rule, asserted where it actually lands. An absent Sound
    // resolves to the server default and would drag Duration-vs-Repeat with it;
    // '' is the answer that keeps Repeat offered for a step that only speaks.
    const H = harness({}, [notify({
        channels: ['tts'], annunciator_cid: 'Local.host.server.2910.6',
        message: 'The door is open.', Sound: 'alarm.wav', Volume: 80,
    })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Sound, '', 'a stale sound must not sound');
        assert.equal(H.Sent_[0].value.Message, 'The door is open.');
    } finally { H.restore(); }
});

test('★ a sound-only step speaks nothing', async () => {
    const H = harness({}, [notify({
        channels: ['sound'], annunciator_cid: 'Local.host.server.2910.6',
        Sound: 'siren_loop.wav', Duration: 120,
    })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].value.Message, undefined,
            'a siren announces without saying anything');
        assert.equal(H.Sent_[0].value.Duration, 120);
    } finally { H.restore(); }
});

test('★★ an OFFLINE speaker does not fail the step — the email still goes', async () => {
    // ⚠⚠ THE RULE THE MERGE HAD TO PRESERVE, and the one that made giving this
    // action a target_cid unacceptable. "Any channel failing fails the step" is
    // deliberate, but a speaker that is merely unplugged has not FAILED — it
    // carries no severity at its importance, so it is a skip. Without this, an
    // unplugged speaker in another room would turn a delivered announcement into
    // a failure, and with on_error='abort' would stop the water-leak routine
    // from closing the valve.
    const H = harness({}, [notify({
        channels: ['email', 'tts'], audience: ['all'],
        annunciator_cid: 'Local.host.server.2910.6', message: 'Leak!',
    })]);
    H.Rt_.app.DeviceService.isTargetAvailable = (cid) => !cid;   // every real target offline
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Notified_.length, 1, 'the email must still go out');
        assert.deepEqual(H.Sent_, [], 'and nothing was sounded');
        assert.ok(!H.Lines_.some(l => l.includes('[ERROR]')),
            'an unplugged speaker is not an error');
    } finally { H.restore(); }
});

test('★ the annunciator is in params, never in target_cid', async () => {
    // The offline skip in executeRoutine is keyed on target_cid. Storing the
    // speaker there would make the test above unreachable-by-construction into
    // merely-passing, and the step would vanish from the run — email unsent —
    // because a speaker was unplugged. Asserted on the stored row, because that
    // is where the mistake would be made.
    const H = harness({}, [notify({
        channels: ['tts'], annunciator_cid: 'Local.host.server.2910.6', message: 'Hello.',
    })]);
    try {
        const rows = await H.Rt_.app.Database.all();
        assert.equal(rows[0].target_cid, null, 'a Tell Someone row has no target');
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });
        assert.equal(H.Sent_[0].cid, 'Local.host.server.2910.6',
            'and the speaker is still reached');
    } finally { H.restore(); }
});

// ── "don't wait" ────────────────────────────────────────────────────────────

test('★★ a step that sounds may never run beside the next line', async () => {
    // One output has one queue, so the flag buys no concurrency — only an
    // ambiguous order that looks like a promise. Before the merge this was
    // decided from target_cid, which a Tell Someone step does not have; the
    // channels are what say it now, and BOTH halves must agree or the editor
    // offers something the executor refuses.
    const H = harness({}, []);
    const speaking = { action_type: 'notify', is_parallel: 1, target_cid: null,
        params: JSON.stringify({ channels: ['app_notification', 'tts'] }) };
    const silent   = { action_type: 'notify', is_parallel: 1, target_cid: null,
        params: JSON.stringify({ channels: ['app_notification', 'email'] }) };
    try {
        assert.equal(H.Rt_._runsInParallel(speaking), false, 'a speaking step waits');
        assert.equal(H.Rt_._runsInParallel(silent),   true,  'a screen-only step need not');
    } finally { H.restore(); }
});

test("★ '@speaker' is resolved before the noisemaker check, not compared raw", async () => {
    // THE BUG THIS COMMIT FIXES. The sentinel is a literal string, so
    // isAnnunciatorService never matched it and a Play aimed at the house's
    // DEFAULT speaker — the one target guaranteed to be a noisemaker — sailed
    // through the exclusion. Unreachable while only the editor wrote rows;
    // migration 2039 stores the sentinel, so it stopped being theoretical.
    const H = harness({}, []);
    H.Rt_.app.Local = { annunciatorClusterCid: () => 'Local.host.server.5787.6' };
    H.Rt_.app.DeviceService.isAnnunciatorService = (cid) => cid === 'Local.host.server.5787.6';
    try {
        assert.equal(H.Rt_._runsInParallel(
            { action_type: 'command', command: 'Play', target_cid: '@speaker', is_parallel: 1 }),
            false, 'the default speaker is a speaker');
    } finally { H.restore(); }
});

// ── parameterization ────────────────────────────────────────────────────────
// Everything a Play could be asked for, a Tell Someone step can be asked for —
// plus the sentence, which no Play ever had. See shared/Notify.playArgsOf for
// why the arguments are leaves rather than a nested object; these are the tests
// that go red if they ever stop being.

test('★★ a Play argument on a Tell Someone step can carry the mark', async () => {
    // THE REGRESSION THE FLATTENING FIXES. While the arguments lived under a
    // `play` object, RoutineParam._marksIn — deliberately shallow — could not
    // see a "?" among them, so markedKeys found nothing, bindParams bound
    // nothing, and the literal "?" went to the speaker as a volume.
    const H = harness({}, [notify({
        channels: ['sound'], annunciator_cid: 'Local.host.server.2910.6',
        Sound: 'chime.wav', Volume: '?',
    })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' }, 25);
        assert.equal(H.Sent_[0].value.Volume, 25, "the caller's value reaches the speaker");
        assert.equal(H.Sent_[0].value.Sound, 'chime.wav', 'and the unmarked argument is untouched');
    } finally { H.restore(); }
});

test('★ the SENTENCE can be asked for — "Announce ?"', async () => {
    // One routine a watch, a schedule and a mode can each drive with their own
    // words. The routine-level message could not express this at all: it was one
    // sentence per routine, so saying two things meant two routines.
    const H = harness({}, [notify({
        channels: ['app_notification', 'tts'],
        annunciator_cid: 'Local.host.server.2910.6', message: '?',
    })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' }, 'The kettle has boiled.');
        assert.equal(H.Notified_[0].context.message, 'The kettle has boiled.');
        assert.equal(H.Sent_[0].value.Message, 'The kettle has boiled.',
            'and the speaker says the same words as the inbox');
    } finally { H.restore(); }
});

test('★★ an UNBOUND mark skips the step — nobody is told "?"', async () => {
    // The rule that matters most, and the one bindParams exists to enforce: a
    // parameterized routine run with no value must not announce the literal
    // question mark, on a screen or out of a speaker.
    const H = harness({}, [notify({
        channels: ['app_notification', 'tts'],
        annunciator_cid: 'Local.host.server.2910.6', message: '?',
    })]);
    try {
        await H.Rt_.executeRoutine('Rout.test',
            { routine_cid: 'Rout.test', depth: 0, run_by: 'test' });   // no value
        assert.deepEqual(H.Notified_, [], 'nothing delivered');
        assert.deepEqual(H.Sent_, [], 'and nothing sounded');
        assert.ok(H.Lines_.some(l => l.includes('supplied none')),
            'and the skip is named');
    } finally { H.restore(); }
});

test('a routine is parameterized when its Tell Someone step asks', async () => {
    // hasParam drives the "?" in the routine's name and the value input every
    // caller renders. It reads the same leaves, so it needed no teaching.
    const { hasParam } = await import('../shared/RoutineParam.js');
    assert.equal(hasParam([{ action_type: 'notify',
        params: JSON.stringify({ channels: ['tts'], message: '?' }) }]), true);
    assert.equal(hasParam([{ action_type: 'notify',
        params: JSON.stringify({ channels: ['tts'], Volume: '?' }) }]), true,
        'an argument asks just as a sentence does');
    assert.equal(hasParam([{ action_type: 'notify',
        params: JSON.stringify({ channels: ['tts'], message: 'Fixed.' }) }]), false);
});
