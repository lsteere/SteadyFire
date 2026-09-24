// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// RoutineBlocks.js
// ============================================================================
// If / Else / End in a routine's step list — the structure, and how an If's
// tests add up. Shared because three places must agree about both: the engine
// that runs a routine, the save that refuses a malformed one, and Broken.js,
// which reports one on its card.
//
// ★ THE BLOCKS ARE MARKER ROWS IN THE ONE FLAT LIST, not nested storage. A
// step's position is its execution_order, and an If is matched to its Else and
// End by nesting depth — so ifs nest, and drag order, the primary key and
// replace-on-save all stay what they were.
//
// ★★ AN If ANSWERS true, false OR UNKNOWN (null), and unknown is never quietly
// turned into false. With an Else, false runs the other branch, and "all
// clear" said about a door nobody can see is the one answer a security routine
// must never give. What unknown DOES is the If step's own on_error: continue
// skips the whole block, abort stops the routine.
// ============================================================================

import { COMPARISON_OPERATORS } from './Severity.js';
import { SUBSYSTEM_STATES, isSubsystemKey } from './Subsystems.js';
import { ENTITY, isGroupCid, isProtocolCid } from './cid.js';

export const BLOCK = Object.freeze({
    IF:   'if',
    ELSE: 'else',
    END:  'end_if',
});

const _MARKERS = new Set(Object.values(BLOCK));

/** Is this action row an If, Else or End marker rather than a step that does something? */
export function isBlockMarker(action) {
    return _MARKERS.has(action?.action_type);
}

/**
 * Where each marker jumps to, or why the list cannot be run.
 *
 * @param {object[]} actions - routine_action rows in execution order
 * @returns {{problem: string|null, jumps: Map<number, {else_at?: number, end_at: number}>}}
 *   `jumps` is keyed by the INDEX of an If or Else row. `problem` is one of
 *   'unclosed_if' | 'stray_else' | 'stray_end' | 'double_else' | 'empty_if'.
 */
export function blockStructure(actions) {
    const jumps = new Map();
    const open  = [];   // stack of { if_at, else_at }

    for (let i = 0; i < (actions || []).length; i++) {
        const type = actions[i]?.action_type;
        if (type === BLOCK.IF) {
            // A test-less If has nothing to decide with. It must never widen to
            // "always" — which is what an empty All would otherwise be.
            if (Array.isArray(actions[i].conditions) && actions[i].conditions.length === 0) {
                return { problem: 'empty_if', jumps };
            }
            open.push({ if_at: i });
        } else if (type === BLOCK.ELSE) {
            const top = open.at(-1);
            if (!top) return { problem: 'stray_else', jumps };
            if (top.else_at !== undefined) return { problem: 'double_else', jumps };
            top.else_at = i;
        } else if (type === BLOCK.END) {
            const top = open.pop();
            if (!top) return { problem: 'stray_end', jumps };
            jumps.set(top.if_at, { else_at: top.else_at, end_at: i });
            if (top.else_at !== undefined) jumps.set(top.else_at, { end_at: i });
        }
    }
    if (open.length > 0) return { problem: 'unclosed_if', jumps };
    return { problem: null, jumps };
}

/**
 * Combine answers that are each true, false or null (unknown).
 *
 * ★ UNKNOWN ONLY WHEN IT CHANGES THE ANSWER. "All doors closed" with the front
 * door known to be open is FALSE, however many other doors are offline — no
 * unreadable door could make it true. "Any window open" with one known open is
 * TRUE. Only when the answer turns on what cannot be read is it unknown.
 *
 * Used twice with the same rule: an If's tests under its All/Any, and a group
 * target's members under its every/any.
 *
 * @param {Array<boolean|null>} answers
 * @param {'all'|'any'|'every'} match - 'every' is a group's word for 'all'
 * @returns {boolean|null}
 */
export function combineAnswers(answers, match) {
    const all = match !== 'any';
    if (answers.length === 0) return null;   // nothing to decide with — see empty_if
    if (all) {
        if (answers.some(a => a === false)) return false;
        if (answers.some(a => a === null))  return null;
        return true;
    }
    if (answers.some(a => a === true)) return true;
    if (answers.some(a => a === null)) return null;
    return false;
}

/** The kinds of test an If can make. */
export const TEST_KIND = Object.freeze({
    ATTRIBUTE: 'attribute',   // a sensor reading
    MODE:      'mode',        // the active mode
    SUBSYSTEM: 'subsystem',   // a server subsystem's state
    ONLINE:    'online',      // a service reachable or not
});

const _NEEDS_UPPER = new Set(['between', 'outside']);
const _IS_OR_NOT   = new Set(['eq', 'ne']);

/**
 * Why one If test cannot be saved, as a sentence — or null when it can.
 *
 * Asked by the editor before the round trip and by the save that refuses it,
 * the same way invalidInterlockReason is: a test that cannot be saved should
 * say so where it can still be fixed.
 *
 * @param {object} condition - routine_condition fields
 * @returns {string|null}
 */
export function invalidConditionReason(condition) {
    const op = condition?.comparison_operator ?? 'eq';
    if (!COMPARISON_OPERATORS.has(op)) return `Unknown comparison "${op}"`;
    if (condition?.member_match != null && !['every', 'any'].includes(condition.member_match)) {
        return 'A group test must check every member or any member';
    }

    switch (condition?.test_kind) {
        case TEST_KIND.ATTRIBUTE:
            if (!condition.target_cid) return 'A device test must say which reading it checks';
            if (condition.target_type !== 'cluster' && condition.target_type !== 'group') {
                return 'A device test must name a service or a group';
            }
            if (condition.internal_value == null || condition.internal_value === '') {
                return 'A device test must say what value it checks for';
            }
            if (_NEEDS_UPPER.has(op) && (condition.threshold_value == null || condition.threshold_value === '')) {
                return 'A range needs both ends';
            }
            return null;

        case TEST_KIND.ONLINE:
            if (!isProtocolCid(condition.target_cid) && !isGroupCid(condition.target_cid)) {
                return 'An online test must name a service or a group';
            }
            if (!['online', 'offline'].includes(condition.internal_value)) {
                return 'An online test checks for online or offline';
            }
            return op === 'eq' ? null : 'An online test is "is online" or "is offline"';

        case TEST_KIND.MODE:
            if (!condition.target_cid?.startsWith(`${ENTITY.MODE}.`)) return 'A mode test must name a mode';
            return _IS_OR_NOT.has(op) ? null : 'A mode test is "is" or "is not"';

        case TEST_KIND.SUBSYSTEM:
            if (!isSubsystemKey(condition.subsystem_key)) return 'A system test must name a subsystem';
            if (!SUBSYSTEM_STATES.includes(condition.internal_value)) {
                return 'A system test must say which state it checks for';
            }
            return _IS_OR_NOT.has(op) ? null : 'A system test is "is" or "is not"';

        default:
            return `Unknown kind of test "${condition?.test_kind}"`;
    }
}

// The sentence for each blockStructure problem — one wording for the save's
// refusal and the editor's warning.
const _BLOCK_PROBLEM_WORDS = Object.freeze({
    unclosed_if: 'An If has no End',
    stray_else:  'An Else is not inside an If',
    stray_end:   'An End has no If',
    double_else: 'An If has two Elses',
    empty_if:    'An If has nothing to check',
});

/**
 * Why a routine's step list cannot be saved, or null. Structure first, then
 * each If's tests.
 *
 * @param {object[]} actions - the steps, If rows carrying `conditions`
 * @returns {string|null}
 */
export function invalidBlocksReason(actions) {
    for (const action of actions || []) {
        if (action?.action_type !== BLOCK.IF) continue;
        if (!Array.isArray(action.conditions)) return _BLOCK_PROBLEM_WORDS.empty_if;
        if (action.condition_match != null && !['all', 'any'].includes(action.condition_match)) {
            return 'An If must check all of its tests or any of them';
        }
        for (const condition of action.conditions) {
            const why = invalidConditionReason(condition);
            if (why) return why;
        }
    }
    const { problem } = blockStructure(actions);
    return problem ? _BLOCK_PROBLEM_WORDS[problem] : null;
}
