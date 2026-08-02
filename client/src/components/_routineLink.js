// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// THE RUN-LIST LINK — what it means for something to run something else
// ============================================================================
// A watch, a Do-schedule time-frame and a mode all run an ordered list of
// routines and alerts. This is the row joining one of them to one thing it
// runs, and everything that is true of that row regardless of how it is drawn:
// its shape, its wire translation, its dirty signature, and its name.
//
// Linked item shape:
//   routine → { kind:'routine', routine_cid, name, execution_order, enabled,
//               params, _key }
//   alert   → { kind:'alert',   alert_id,    name, execution_order, enabled, _key }
//   (legacy items with no `kind` are treated as routines — mode editor.)
//
// ── Why this is a .js file and not the top of _routineList.jsx ──────────────
// It lived there, above the component, and none of it ever touched React. A
// .jsx file cannot be imported by `node --test`, so the round-trip that three
// editors depend on had no assertion on it — and the bugs it grew were exactly
// the ones a round-trip test catches. `params` reached one of the three dirty
// signatures and not the others, so changing a routine's value left Save greyed
// out; the watch editor's load mapping dropped `params` entirely, so a value
// that did save came back as "?" on reopen; and a bare `.map(linkedFromAction)`
// fed map's INDEX into the `kind` argument, quietly turning every alert in a
// time-frame's run list into a routine.
//
// The rule this file exists to enforce: a caller converts THROUGH these
// functions and never open-codes the mapping. That was already asked for in a
// comment here, and asking is what failed.
// ============================================================================

import { routineDisplayName, referenceValue } from '../../../shared/RoutineParam.js';
import { paramValueLabel, newKey } from '../utils/helpers.js';

/** A link with no `kind` is a routine — the mode editor's legacy shape. */
export const itemKind = (item) => item.kind ?? 'routine';

/** The cid/id this link points at, whichever kind it is. */
export const itemId = (item) => (itemKind(item) === 'alert' ? item.alert_id : item.routine_cid);

/**
 * Encode a link to its picker option value ("r:<cid>" | "a:<id>").
 *
 * Kind is part of the value so a routine and an alert can never collide on one
 * id, which is what lets a single sheet offer both.
 */
export const encodeItem = (item) =>
    (itemKind(item) === 'alert' ? `a:${itemId(item)}` : `r:${itemId(item)}`);

// ── Linked item ⇄ server `actions` shape ────────────────────────────────────
// `params` is this link's answer to a parameterized routine's "?" — it belongs
// to the LINK, not the routine, which is the whole point: one "Cool To ?" run
// at 72 by one time-frame and at 73 by the next.
//
// `kind` is passed when the payload doesn't carry one — a watch returns its
// routines and alerts in two lists, a mode returns one list whose kind is in the
// cid prefix. Every caller lands here either way, so a field added to the shape
// is added once.
//
// `_key` is part of the shape, so it is minted HERE rather than bolted on by
// each caller afterwards. Two of the three callers did bolt it on and the Do
// grid did not, leaving its run rows keyed by array index — and the two that did
// used their own per-mount counters, the pattern documented on newKey().
//
// `kind` used to default to `itemKind(a)` and accept whatever it was given, which
// made a bare `.map(linkedFromAction)` silently turn every alert into a routine —
// map passes the INDEX as the second argument, and `1 === 'alert'` is false. The
// comment here used to ask callers to write `.map(a => linkedFromAction(a))`
// instead, and asking is what failed. There are only two kinds, so anything that
// is not one of them is not an answer to this question: it falls back to the
// payload's own kind, and the misuse is now harmless rather than merely
// discouraged.
const LINK_KINDS = new Set(['alert', 'routine']);

export function linkedFromAction(a, kind) {
    return (LINK_KINDS.has(kind) ? kind : itemKind(a)) === 'alert'
        ? { kind: 'alert',   alert_id:    a.action_cid ?? a.alert_id,    name: a.name, execution_order: a.execution_order, enabled: a.enabled, _key: newKey('al') }
        : { kind: 'routine', routine_cid: a.action_cid ?? a.routine_cid, name: a.name, execution_order: a.execution_order, enabled: a.enabled, params: a.params ?? null, _key: newKey('al') };
}

export function actionsFromLinked(linked) {
    return (linked || []).map(it => ({
        kind:    itemKind(it),
        id:      itemId(it),
        enabled: it.enabled === 0 ? 0 : 1,
        params:  itemKind(it) === 'alert' ? null : (it.params ?? null),
    }));
}

/**
 * A run list as its owner's dirty signature sees it.
 *
 * Third field of the same tuple, in the third editor, was where this broke: the
 * watch, the Do row and the mode each hand-listed the fields that count as an
 * edit, so `params` reached one of the three and changing a routine's value left
 * the other two calling themselves clean with Save greyed out. The list owns
 * what a link IS, so it owns what a changed link looks like too — a field added
 * to the shape above is now covered here by construction.
 *
 * Position carries execution_order (the list renumbers on every add, remove and
 * reorder), so it is the array order and not a field.
 */
export function linkedSig(linked) {
    return (linked || []).map(it => [
        itemKind(it), itemId(it),
        it.enabled === 0 ? 0 : 1,
        it.params ?? '',
    ]);
}

/**
 * What ONE linked row is called.
 *
 * A parameterized routine's name carries the "?" it asks about, and the link
 * carries the answer, so a row reads "Cool To ?=73" — the "?" saying a value is
 * passed in, the "=73" saying which one THIS link passes. Neither half is
 * knowable from the routine alone or from the link alone, which is why the rule
 * lives with the link shape rather than in whichever surface is drawing it: the
 * Do grid's collapsed time-frame printed `item.name` raw and showed five
 * identical "Cool To ?" rows for five different temperatures.
 *
 * The routine record is passed in rather than looked up here — callers already
 * hold a map or a list for their own reasons, and the RULE is what needs one
 * home, not the lookup.
 *
 * @param {object}   item    - a linked item (see the shape above)
 * @param {object}   routine - the routine record it points at, when known
 * @param {Function} t       - i18n lookup, for naming a command-valued answer
 * @returns {string}
 */
export function linkedName(item, routine, t) {
    const base = item.name || itemId(item);
    if (itemKind(item) !== 'routine' || !routine?.is_parameterized) return base;
    return routineDisplayName(base, true, paramValueLabel(referenceValue(item.params), t));
}
