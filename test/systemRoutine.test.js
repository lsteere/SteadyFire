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
//
// ── and what protects them ──────────────────────────────────────────────────
// That a system routine is reached by a STRING is also why it may be neither
// deleted nor switched off: nothing links the two rows, so no dangling check
// can flag the break after the fact. Deleting one silently ends a class of news
// the house reports about itself; disabling one does the same more slowly — the
// key still resolves, executeRoutine skips it, and nothing says the house has
// stopped reporting.
//
// ★★ THE RULE EXISTED AND WAS ASKED IN THE WRONG PLACE. `_refuseSystemRoutine`
// guarded ROUTINE_DELETE and ROUTINE_UPDATE's `enabled` field — but no client
// control disables a routine through UPDATE. Both of them, the editor footer and
// the card's slide gesture, go through ROUTINE_TOGGLE, which was not guarded at
// all. So the refusal was written for exactly the two affordances that could
// still get past it.
//
// Meanwhile the UI offered every affordance anyway and swallowed the refusals:
// the list probed the delete, caught the error, opened an ordinary "Delete this
// routine?" confirm with an empty impact list, sent the delete, and caught THAT
// error too. Nothing was deleted and nothing was said — the gesture looked like
// it worked.
//
// So the rule is pinned at both ends: the server refuses on every path that can
// silence one, and the client asks `isSystemRoutine` before offering a control.
// The client half reads source (like toggleSwitch.test.js) because it lives in
// .jsx, which cannot be imported under plain node.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

import { Notification }     from '../server/classes/notification/Notification.js';
import { COMMANDS, ERRORS } from '../shared/Shared.js';
import { isSystemRoutine, pickableRoutines } from '../client/src/utils/behavior.js';
import { routineHandlers }  from '../server/classes/client/command/Routine.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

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

// A routine row the lifecycle handlers can read. `system_key` is the whole
// variable.
function appWith({ system_key = null, enabled = 1 } = {}) {
    const Row_ = { routine_cid: 'Rout.test', name: 'Device Offline', system_key, enabled };
    const writes = [];
    return {
        writes,
        Database: {
            get:  async (sql) => (/FROM routine/.test(sql) ? Row_ : null),
            all:  async () => [],
            run:  async (sql, params) => { writes.push({ sql, params }); return { changes: 1 }; },
            transaction: async (fn) => fn({
                get: async () => Row_,
                all: async () => [],
                run: async (sql, params) => { writes.push({ sql, params }); return { changes: 1 }; },
            }),
        },
    };
}

async function refusal(fn) {
    try { await fn(); }
    catch (err) { return err; }
    return null;
}

// ── fireSystem still lands (migration 2036) ─────────────────────────────────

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
    // non-admins; and isRepeatSuppressed engages ONLY for it — so a flapping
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

// ── the server refuses on every path that can silence one ───────────────────

test('★★ a system routine cannot be switched off through ROUTINE_TOGGLE', async () => {
    // THE regression. This path had no guard at all, and it is the one both
    // disable controls in the client actually use.
    const app = appWith({ system_key: 'node.offline', enabled: 1 });
    const err = await refusal(() =>
        routineHandlers(app)[COMMANDS.ROUTINE_TOGGLE]({ routine_cid: 'Rout.test' }, null));

    assert.ok(err, 'a system routine was switched off');
    assert.equal(err.code, ERRORS.INVALID_OPERATION);
    assert.match(err.message, /system routine/);
    // Refused BEFORE the write, not reported after it.
    assert.deepEqual(app.writes, [], 'the disable was written despite the refusal');
});

test('★ toggling a system routine back ON is allowed — the guard is one-way', () => {
    // The refusal is about SILENCING. A system routine that is somehow off must
    // be recoverable, or the guard becomes the thing that makes it permanent.
    const app = appWith({ system_key: 'node.offline', enabled: 0 });
    return routineHandlers(app)[COMMANDS.ROUTINE_TOGGLE]({ routine_cid: 'Rout.test' }, null)
        .then(result => {
            assert.equal(result.enabled, 1);
            assert.equal(app.writes.length, 1, 'the re-enable did not reach the database');
        });
});

test('an ordinary routine still toggles both ways', async () => {
    for (const enabled of [1, 0]) {
        const app = appWith({ system_key: null, enabled });
        const result = await routineHandlers(app)[COMMANDS.ROUTINE_TOGGLE](
            { routine_cid: 'Rout.test' }, null);
        assert.equal(result.enabled, enabled ? 0 : 1);
    }
});

test('a system routine cannot be deleted', async () => {
    const app = appWith({ system_key: 'node.offline' });
    const err = await refusal(() =>
        routineHandlers(app)[COMMANDS.ROUTINE_DELETE]({ routine_cid: 'Rout.test', force: true }, null));

    assert.ok(err, 'a system routine was deleted');
    assert.equal(err.code, ERRORS.INVALID_OPERATION);
    // The message names the alternative, because refusing without one is how a
    // user concludes the app is broken rather than protective.
    assert.match(err.message, /switch off the actions/);
});

// ── the client does not offer what the server will refuse ───────────────────

test('★ system_key is the whole test, and undefined means "not one"', () => {
    // The column arrives as NULL from the server and as undefined from a POJO
    // that never carried it. Both mean the same thing, and a `!== null` here
    // would make every locally-built routine look like a system one.
    assert.equal(isSystemRoutine({ system_key: 'node.offline' }), true);
    assert.equal(isSystemRoutine({ system_key: null }), false);
    assert.equal(isSystemRoutine({}), false);
    assert.equal(isSystemRoutine(undefined), false);
});

test('★★ the card and the editor both ASK before offering delete or disable', () => {
    // The affordance bug was not a wrong answer — it was never asking. Both
    // surfaces that can delete or disable a routine must consult the same rule
    // the server refuses on.
    for (const file of [['cards', 'cardRoutine.jsx'], ['pages', 'pageRoutineEdit.jsx']]) {
        const src = fs.readFileSync(
            path.join(ROOT, 'client', 'src', ...file), 'utf8');
        assert.match(src, /isSystemRoutine/,
            `${file[1]} offers routine lifecycle controls without asking isSystemRoutine`);
    }
});

test('★★ the card withholds disable ONE WAY, so a disabled one still reads as disabled', () => {
    // EditableCard draws the disabled state as a slid-open pause row, and it
    // gates that on `canToggle` — which is the toggle callback being present. So
    // a card that withheld the toggle in BOTH directions would paint an
    // already-disabled system routine as a healthy one AND remove the only
    // control that could fix it. The condition must therefore depend on the
    // routine's current `enabled`, not on isSystem alone.
    const src = fs.readFileSync(
        path.join(ROOT, 'client', 'src', 'cards', 'cardRoutine.jsx'), 'utf8');

    const line = src.match(/const canDisable = .*/)?.[0];
    assert.ok(line, 'cardRoutine no longer decides disable separately from delete');
    assert.match(line, /enabled/,
        'the disable rule ignores current enabled state — a disabled system routine would look fine');

    // And it is that value, not isSystem, that reaches onToggle.
    assert.match(src, /onToggle=\{canDisable \? handleToggle : undefined\}/);
});

// ── and does not offer one as a CHOICE ──────────────────────────────────────

test('★★ a picklist does not offer a system routine', () => {
    const list = [
        { routine_cid: 'Rout.a', name: 'Evening Lights' },
        { routine_cid: 'Rout.b', name: 'Device Offline', system_key: 'node.offline' },
    ];
    assert.deepEqual(pickableRoutines(list).map(r => r.routine_cid), ['Rout.a']);
});

test('★★ but it keeps one the record ALREADY points at', () => {
    // The trap this argument exists for. A picker that drops a value the record
    // holds does not decline the choice, it misreports the record: the trigger
    // renders its placeholder over a target_routine_cid that is still stored,
    // and the multi-select sheet has no row to carry the checkmark, so the one
    // control that could remove the link cannot see it.
    const list = [
        { routine_cid: 'Rout.a', name: 'Evening Lights' },
        { routine_cid: 'Rout.b', name: 'Device Offline', system_key: 'node.offline' },
    ];
    assert.deepEqual(pickableRoutines(list, 'Rout.b').map(r => r.routine_cid),
                     ['Rout.a', 'Rout.b']);
    // Both call shapes: one cid (the run_routine step) and a list of them (a
    // Run list's existing links).
    assert.deepEqual(pickableRoutines(list, ['Rout.b']).map(r => r.routine_cid),
                     ['Rout.a', 'Rout.b']);
    // A blank "chosen" must not read as a kept cid.
    assert.deepEqual(pickableRoutines(list, '').map(r => r.routine_cid), ['Rout.a']);
});

test('★ every routine picklist asks — found by SCANNING, not by a list', () => {
    // Both pickers filtered for themselves once, and the run_routine one wrote
    // its self-exclusion twice: a rule applied at one site and not the other is
    // the shape in which two pickers quietly disagree.
    //
    // ⚠ THIS USED TO NAME ITS TWO FILES, which made it useless against the case
    // it exists for — a THIRD picker, written next year, passes a hardcoded list
    // by not being on it. The failure is silent (a system routine simply appears
    // in a picker), nothing else detects it, so the test has to sweep the tree.
    //
    // The detector is the shape a routine choice takes: an option whose `value:`
    // is built out of a routine_cid. It cannot see a picker that reaches the cid
    // through a helper — no regex can — so it is a floor, not a proof.
    const jsx = [];
    (function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.jsx') || entry.name.endsWith('.js')) jsx.push(full);
        }
    })(path.join(ROOT, 'client', 'src'));

    const builders = jsx.filter(file =>
        /value:\s*[^,\n]*routine_cid/.test(fs.readFileSync(file, 'utf8')));

    // If this ever hits zero the detector has stopped matching the code and the
    // sweep is passing by finding nothing — the exact way a scanner dies quietly.
    assert.ok(builders.length >= 2,
        `expected to find the routine pickers; matched ${builders.length}`);

    for (const file of builders) {
        assert.match(fs.readFileSync(file, 'utf8'), /pickableRoutines/,
            `${path.basename(file)} builds routine options without asking pickableRoutines`);
    }
});

test('★ a system routine card shows no menu, and still reads as disabled', () => {
    const src = fs.readFileSync(
        path.join(ROOT, 'client', 'src', 'cards', 'cardRoutine.jsx'), 'utf8');

    // The hamburger opened onto Duplicate alone once delete and disable were
    // withheld, so it goes too.
    assert.match(src, /const showCardMenu = showMenu && !isSystem/);
    assert.match(src, /showMenu=\{showCardMenu\}/);

    // ⚠ AND NOT BY WITHHOLDING THE TOGGLE. EditableCard gates the slid-open
    // pause row on canToggle, which does not consult showMenu — that is what
    // keeps a disabled system routine looking disabled with no menu on the card.
    // If this ever becomes `onToggle={isSystem ? undefined : …}` the display
    // starts lying, which is the bug the one-way rule above already fixed once.
    assert.match(src, /onToggle=\{canDisable \? handleToggle : undefined\}/);
});

// ★ NO DELETE SURFACE SWALLOWS A REFUSAL.
//
// This was a one-file assertion over pageRoutines while the probe→confirm→delete
// flow was written six times; five of those copies caught the refusal, opened an
// ordinary "Delete this?" confirm with an empty impact list, sent the delete and
// caught THAT error too. Nothing deleted, nothing said, gesture looked like it
// worked. The flow is now one hook, so the property is checkable across the
// whole tree instead of in the single copy that happened to be right.
//
// Silent by construction (a green build and a dialog that behaves normally),
// with no other detector: nothing types-checks a catch block.
test('★ no delete surface swallows a refusal', () => {
    const CLIENT = path.join(ROOT, 'client', 'src');
    const files  = [];
    (function walk(dir) {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p);
            else if (/\.jsx?$/.test(e.name)) files.push(p);
        }
    })(CLIENT);

    // A hand-rolled flow names a delete command AND passes the force flag in the
    // same send; the hook does neither together (callers name the command, the
    // hook adds force). `force` alone is not the signature — NODE_REMAP and
    // NOTIFICATION_TEST take one too. So a seventh copy announces itself here.
    const owner = path.join(CLIENT, 'parts', 'editorFooter.jsx');
    const rolled = files.filter(f =>
        fs.readFileSync(f, 'utf8')
          .split('send(').slice(1)
          .some(call => {
              const args = call.slice(0, 300);
              return /force:/.test(args) && /COMMANDS\.\w*(?:_DELETE|_REMOVE)\b/.test(args);
          }));
    assert.deepStrictEqual(rolled, [],
        'a delete is probed/committed outside useDeleteConfirm — that copy carries ' +
        'its own error policy, which is the bug the hook exists to make unrepeatable');
    assert.ok(fs.existsSync(owner), 'editorFooter.jsx is where that flow lives');

    // And the one copy reports on BOTH paths. The probe's catch must also not
    // open the dialog: a probe that fails is an answer, never a reason to ask
    // the question anyway.
    const src = fs.readFileSync(owner, 'utf8');
    const hook = src.slice(src.indexOf('export function useDeleteConfirm'));
    assert.doesNotMatch(hook, /catch\s*(\([^)]*\))?\s*\{\s*\}/,
        'useDeleteConfirm has an empty catch — a server refusal reaches nobody');
    assert.match(hook, /catch \(err\) \{\s*report\(err\);/,
        'useDeleteConfirm no longer reports the refused probe');
    assert.match(hook, /if \(failure\) report\(failure\);/,
        'useDeleteConfirm no longer reports the refused delete');
});
