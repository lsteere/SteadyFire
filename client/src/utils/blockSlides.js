// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// blockSlides.js
// ============================================================================
// How each row of a routine's step list slides, once If / Else / End and
// Repeat / End Repeat are in it. One rule: A HELD LINE VISIBLY CARRIES
// EVERYTHING IT HOLDS.
//
//   • An If (or Repeat) and its End are one row: sliding either acts on the If.
//     Held, the whole block rests open — If, both branches, Else and End —
//     because that is what a held If does when the routine runs.
//   • An Else slides on its own. Held, it and its branch rest open, and an If
//     that answers false runs nothing. It deletes only while its branch is
//     empty: deleting a full one would move its steps into the If's branch.
//   • A row resting open only because its header is held has no meaning of its
//     own, so sliding it acts on that header. A step held on its own keeps its
//     own flag underneath, and stays held when the block resumes.
//
// The rows a header carries move with it while it is slid (see useSlideGroups):
// sliding right, everything it would hold that rests as it does; sliding left
// or counting down, the marker lines a delete would take.
// ============================================================================

import { BLOCK, blockStructure } from '../../../shared/RoutineBlocks.js';
import { isEnabled } from '../../../shared/Utils.js';

/**
 * @param {object[]} actions - the editor's step list, each with a `_key`
 * @returns {Array<{target: number, open: boolean, canDelete: boolean,
 *                  holdBy: number[], deleteBy: number[]}>}
 *   per row: the index its slide acts on, whether it rests open, whether a
 *   left slide deletes, and the header indexes whose hold-slide / delete it
 *   moves with.
 */
export function blockSlides(actions) {
    const rows = actions.map((a, i) => ({
        target: i, open: !isEnabled(a.enabled), canDelete: true, holdBy: [], deleteBy: [],
    }));
    const { jumps } = blockStructure(actions);

    for (const [at, Jump] of jumps) {
        const type = actions[at].action_type;
        if (type !== BLOCK.IF && type !== BLOCK.REPEAT) continue;
        const end      = Jump.end_at;
        const elseAt   = Jump.else_at;
        const held     = !isEnabled(actions[at].enabled);
        const elseHeld = elseAt !== undefined && !isEnabled(actions[elseAt].enabled);

        for (let r = at; r <= end; r++) {
            const Row      = rows[r];
            const inElse   = elseAt !== undefined && r >= elseAt && r < end;
            const isMarker = r === at || r === elseAt || r === end;

            Row.holdBy.push(at);
            if (inElse) Row.holdBy.push(elseAt);
            if (isMarker) Row.deleteBy.push(at);

            if (held)                     Row.target = at;
            else if (r === end)           Row.target = at;
            else if (elseHeld && inElse)  Row.target = elseAt;

            if (r === end) Row.open = held;
            else           Row.open = Row.open || held || (elseHeld && inElse);
        }
        if (elseAt !== undefined) rows[elseAt].deleteBy.push(elseAt);
    }

    // A left slide deletes what the row acts on. An Else only while empty.
    for (const Row of rows) {
        const T = actions[Row.target];
        Row.canDelete = T.action_type === BLOCK.ELSE
            ? jumps.get(Row.target)?.end_at === Row.target + 1
            : T.action_type !== BLOCK.END && T.action_type !== BLOCK.END_REPEAT;
    }
    return rows;
}

/**
 * The live slide row `index` should wear, if any: a header's hold-slide when the
 * row rests as that header does, or its delete when the row is one of the lines
 * that delete takes.
 *
 * @param {object[]} actions
 * @param {object[]} slides - from blockSlides
 * @param {object}   groups - useSlideGroups' entries, keyed by the header's `_key`
 * @param {number}   index
 */
export function blockFollow(actions, slides, groups, index) {
    const me  = actions[index]._key;
    const Row = slides[index];
    for (const h of Row.deleteBy) {
        const E = groups[actions[h]._key];
        if (E && E.id !== me && (E.pending === 'left' || (E.dragging && E.dx < 0))) return E;
    }
    for (const h of Row.holdBy) {
        const E = groups[actions[h]._key];
        // dx >= 0, not > 0: a resume slide ends at exactly 0 with the finger
        // still down, and dropping the followers there popped them back open.
        if (E && E.id !== me && E.dragging && E.dx >= 0 && Row.open === slides[h].open) return E;
    }
    return null;
}
