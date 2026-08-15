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
// ★ ONE KIND LEFT. Phase 5 removed alerts, so every link is a routine and the
// assertions that separated the two id spaces are gone with the second space.
// What survives is everything the SHAPE still has to guarantee — `params` on
// the link, `_key` minted here, `enabled` normalised — which is most of it.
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

// ============================================================================
// WHAT A LINK IS
// ============================================================================

test('every link is a routine, with or without the field', () => {
    // The mode editor's rows predate `kind` and carry none. Both spellings read
    // the same, which is what lets one list hold both without a migration.
    assert.equal(itemKind({ routine_cid: 'Rout.1' }), 'routine');
    assert.equal(itemId({ routine_cid: 'Rout.1' }),   'Rout.1');
    assert.equal(itemKind({ kind: 'routine', routine_cid: 'Rout.1' }), 'routine');
});

test('the picker value keeps its "r:" tag', () => {
    // The tag outlived the second kind it was invented to separate. Keeping it
    // means the stored values, the sheet and encodeItem still agree — dropping
    // it would be a client-side migration for no gain.
    assert.equal(encodeItem({ kind: 'routine', routine_cid: 'X.1' }), 'r:X.1');
    assert.equal(encodeItem({ routine_cid: 'X.1' }),                  'r:X.1');
});

// ============================================================================
// THE WIRE ROUND TRIP
// ============================================================================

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

test('★ a bare .map(linkedFromAction) is safe — there is no second argument', () => {
    // THE bug this file's header names: map passes the INDEX as the second
    // argument, it landed in `kind`, and every alert in a run list read as a
    // routine. The parameter is GONE now rather than guarded, so the misuse has
    // nothing to land in. Kept as a test because the call shape is what three
    // editors write, and a future second parameter would silently revive it.
    const rows = [routineAction, { ...routineAction, action_cid: 'Rout.2' }];
    assert.deepEqual(rows.map(linkedFromAction).map(it => it.kind), ['routine', 'routine']);
    assert.deepEqual(rows.map(linkedFromAction).map(it => it.routine_cid), ['Rout.1', 'Rout.2']);
    assert.equal(linkedFromAction.length, 1, 'one parameter — nothing for an index to occupy');
});

test('every link is minted with its own key, by the shape and not the caller', () => {
    // Two of three callers bolted `_key` on afterwards from their own per-mount
    // counters and the Do grid did not, leaving its run rows keyed by array
    // index — so editing one row edited two.
    const keys = [routineAction, routineAction, routineAction].map(a => linkedFromAction(a)._key);
    assert.equal(new Set(keys).size, 3);
    assert.equal(keys.every(k => typeof k === 'string' && k.length > 0), true);
});

test('going back to the wire keeps kind and id together, and enabled a 0 or 1', () => {
    const out = actionsFromLinked([linkedFromAction(routineAction)]);
    assert.deepEqual(out.map(a => a.kind), ['routine']);
    assert.deepEqual(out.map(a => a.id),   ['Rout.1']);
    assert.equal(out[0].params, '{"value":73}');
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
    const other   = linkedFromAction({ ...routineAction, action_cid: 'Rout.2', name: 'Siren' });
    assert.notDeepEqual(linkedSig([routine]), linkedSig([{ ...routine, enabled: 0 }]));
    // execution_order is carried by POSITION — the list renumbers on every add,
    // remove and reorder, so a swap has to show up as a different signature.
    assert.notDeepEqual(linkedSig([routine, other]), linkedSig([other, routine]));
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

test('a link to an UNPARAMETERIZED routine is not decorated', () => {
    // The "?" is drawn only when the routine actually asks something. Drawing it
    // otherwise would put a question mark on every row in the list.
    const t = (k) => k;
    const plain = linkedFromAction({ kind: 'routine', action_cid: 'Rout.9', name: 'Siren' });
    assert.equal(linkedName(plain, { is_parameterized: 0 }, t), 'Siren');
});

test('a nameless link falls back to the id rather than drawing blank', () => {
    const t = (k) => k;
    assert.equal(linkedName({ kind: 'routine', routine_cid: 'Rout.7' }, undefined, t), 'Rout.7');
    assert.equal(linkedName({ routine_cid: 'Rout.8' }, undefined, t), 'Rout.8');
});
