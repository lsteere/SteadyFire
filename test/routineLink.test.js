// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// routineLink.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// The run-list link — the row joining a watch, a Do time-frame or a mode to one
// thing it runs. Three editors convert through these functions, and the file's
// own header names the bugs that came of each of them doing it slightly
// differently: `params` reaching one dirty signature and not the other two, the
// watch editor dropping `params` on load, alerts read as routines, run rows
// keyed by array index, and a parameterized routine's answer never drawn.
//
// scheduleDoRow.test.js exercises this module through the Do grid. These are
// the rules themselves, which the other two editors depend on just as much.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    itemKind, itemId, encodeItem,
    linkedFromAction, actionsFromLinked, linkedSig, linkedName,
} from '../client/src/components/_routineLink.js';

const routineAction = { kind: 'routine', action_cid: 'Rout.1', name: 'Cool To ?',
                        execution_order: 1, enabled: 1, params: '{"value":73}' };
const alertAction   = { kind: 'alert',   action_cid: 'Alert.1', name: 'Leak',
                        execution_order: 2, enabled: 1 };

// ============================================================================
// WHAT A LINK IS
// ============================================================================

test('a link with NO kind is a routine — the mode editor\'s legacy shape', () => {
    // Rows written before alerts could be linked carry no `kind` at all. Reading
    // them as anything else would repoint them at an alert id that isn't theirs.
    assert.equal(itemKind({ routine_cid: 'Rout.1' }), 'routine');
    assert.equal(itemId({ routine_cid: 'Rout.1' }),   'Rout.1');
    assert.equal(itemKind({ kind: 'alert', alert_id: 'Alert.1' }), 'alert');
    assert.equal(itemId({ kind: 'alert', alert_id: 'Alert.1' }),   'Alert.1');
});

test('kind is part of the picker value, so an alert and a routine cannot collide', () => {
    // One sheet offers both lists. Encoding the id alone would let a routine and
    // an alert that share an id select each other.
    assert.equal(encodeItem({ kind: 'routine', routine_cid: 'X.1' }), 'r:X.1');
    assert.equal(encodeItem({ kind: 'alert',   alert_id:    'X.1' }), 'a:X.1');
    assert.notEqual(encodeItem({ kind: 'routine', routine_cid: 'X.1' }),
                    encodeItem({ kind: 'alert',   alert_id:    'X.1' }));
});

// ============================================================================
// THE WIRE ROUND TRIP
// ============================================================================

test('an alert survives the trip in, and does not grow params', () => {
    // A watch returns routines and alerts in two lists and names the kind; the
    // Do grid and the mode editor let the payload speak for itself.
    const fromPayload = linkedFromAction(alertAction);
    const fromCaller  = linkedFromAction({ ...alertAction, kind: undefined }, 'alert');
    for (const it of [fromPayload, fromCaller]) {
        assert.equal(it.kind, 'alert');
        assert.equal(it.alert_id, 'Alert.1');
        assert.equal('params' in it, false, 'an alert has nothing to parameterize');
    }
});

test("a routine's answer to its own \"?\" rides on the LINK", () => {
    // The watch editor's load mapping dropped `params` entirely, so a value that
    // did save came back as "?" on reopen. One "Cool To ?" runs at 72 for one
    // time-frame and 73 for the next — the value cannot live on the routine.
    const it = linkedFromAction(routineAction);
    assert.equal(it.routine_cid, 'Rout.1');
    assert.equal(it.params, '{"value":73}');
    // Absent params is null, not undefined — it is written to the wire as a value.
    assert.equal(linkedFromAction({ kind: 'routine', action_cid: 'Rout.2' }).params, null);
});

test('a bare .map(linkedFromAction) can no longer turn alerts into routines', () => {
    // THE bug this file's header names: map passes the INDEX as the second
    // argument, it landed in `kind`, and every alert in a run list read as a
    // routine. There are only two kinds, so an index is not an answer to that
    // question and the payload's own kind wins. The comment asking callers to
    // write `.map(a => linkedFromAction(a))` is what used to enforce this.
    const both = [alertAction, routineAction];
    assert.deepEqual(both.map(linkedFromAction).map(it => it.kind), ['alert', 'routine']);
    assert.deepEqual(both.map(a => linkedFromAction(a)).map(it => it.kind), ['alert', 'routine']);
    // An explicitly named kind still overrides the payload — that is the watch
    // editor's whole calling convention.
    assert.equal(linkedFromAction({ action_cid: 'Alert.9' }, 'alert').kind, 'alert');
});

test('every link is minted with its own key, by the shape and not the caller', () => {
    // Two of three callers bolted `_key` on afterwards from their own per-mount
    // counters and the Do grid did not, leaving its run rows keyed by array
    // index — so editing one row edited two.
    const keys = [alertAction, routineAction, routineAction].map(a => linkedFromAction(a)._key);
    assert.equal(new Set(keys).size, 3);
    assert.equal(keys.every(k => typeof k === 'string' && k.length > 0), true);
});

test('going back to the wire keeps kind and id together, and enabled a 0 or 1', () => {
    const out = actionsFromLinked([linkedFromAction(alertAction), linkedFromAction(routineAction)]);
    assert.deepEqual(out.map(a => a.kind), ['alert', 'routine']);
    assert.deepEqual(out.map(a => a.id),   ['Alert.1', 'Rout.1']);
    assert.equal(out[1].params, '{"value":73}');
    assert.equal(out[0].params, null, 'an alert carries no params to the server');
    // And an alert that DOES carry one — a row whose kind was switched, or a
    // legacy record — still sends null. Reading params off the link would let a
    // routine's answer follow it onto an alert that has nothing to ask.
    assert.equal(actionsFromLinked(
        [{ kind: 'alert', alert_id: 'Alert.1', params: '{"value":73}' }])[0].params, null);
    // Only an explicit 0 is off. The server reads a missing flag as ON, so
    // undefined must normalize to 1 rather than travelling as undefined.
    assert.deepEqual(actionsFromLinked([{ routine_cid: 'R', enabled: 0 },
                                        { routine_cid: 'R' },
                                        { routine_cid: 'R', enabled: 1 }]).map(a => a.enabled),
                     [0, 1, 1]);
    assert.deepEqual(actionsFromLinked(null), []);
});

// ============================================================================
// THE DIRTY SIGNATURE
// ============================================================================

test('changing only a routine\'s answer reads as DIRTY', () => {
    // Each of the three editors hand-listed the fields that count as an edit, and
    // `params` reached one of them — so changing a value left Save greyed out in
    // the other two. The list owns what a link is, so it owns what changed means.
    const a = [linkedFromAction(routineAction)];
    const b = [{ ...a[0], params: '{"value":72}' }];
    assert.notDeepEqual(linkedSig(a), linkedSig(b));
});

test('parking a link, and reordering the list, both read as DIRTY', () => {
    const routine = linkedFromAction(routineAction);
    const alert   = linkedFromAction(alertAction);
    assert.notDeepEqual(linkedSig([routine]), linkedSig([{ ...routine, enabled: 0 }]));
    // execution_order is carried by POSITION — the list renumbers on every add,
    // remove and reorder, so a swap has to show up as a different signature.
    assert.notDeepEqual(linkedSig([routine, alert]), linkedSig([alert, routine]));
    // And a signature ignores the key, which is per-mount and never an edit.
    assert.deepEqual(linkedSig([routine]), linkedSig([{ ...routine, _key: 'other' }]));
});

// ============================================================================
// WHAT A ROW IS CALLED
// ============================================================================

test('a parameterized row reads "Cool To ?=73", and an ordinary one does not', () => {
    // The "?" says a value is passed in; the "=73" says which one THIS link
    // passes. The Do grid's collapsed time-frame printed item.name raw and showed
    // five identical "Cool To ?" rows for five different temperatures.
    const t    = (k) => k;
    const item = linkedFromAction(routineAction);
    const name = linkedName(item, { is_parameterized: 1 }, t);
    assert.match(name, /73/);
    assert.notEqual(name, 'Cool To ?');
    // A routine that asks nothing is drawn exactly as it is named.
    assert.equal(linkedName(item, { is_parameterized: 0 }, t), 'Cool To ?');
    // An unknown routine is not guessed at.
    assert.equal(linkedName(item, undefined, t), 'Cool To ?');
});

test('an alert is never decorated with a routine\'s parameter', () => {
    const t = (k) => k;
    assert.equal(linkedName(linkedFromAction(alertAction), { is_parameterized: 1 }, t), 'Leak');
});

test('a nameless link falls back to the id rather than drawing blank', () => {
    const t = (k) => k;
    assert.equal(linkedName({ kind: 'routine', routine_cid: 'Rout.7' }, undefined, t), 'Rout.7');
    assert.equal(linkedName({ kind: 'alert',   alert_id:    'Alert.7' }, undefined, t), 'Alert.7');
});
