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
// step's position is its execution_order, and an If is matched to the Else and
// End that follow it — so drag order, the primary key and replace-on-save all
// stay what they were.
//
// ★★ ONE LEVEL, NO NESTING, NO ELSE IF (user decision, 2026-09-24). An If
// inside another If's block is refused: an indent inside an indent was judged
// harder to read than it is worth, and a second level of logic already has a
// clearer home — a Run Routine step in the branch, calling a routine with an If
// of its own. Else If was weighed as the flat alternative and deferred until a
// need for it shows up. Loosening either is a change to this function first.
//
// ★★ AN If ANSWERS true, false OR UNKNOWN (null), and unknown is never quietly
// turned into false. With an Else, false runs the other branch, and "all
// clear" said about a door nobody can see is the one answer a security routine
// must never give. What unknown DOES is the If step's own on_error: continue
// skips the whole block, abort stops the routine.
// ============================================================================

import { COMPARISON_OPERATORS, isRangeOperator } from './Severity.js';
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

// ★ STOP WITH ERROR ends the routine as STOPPED — the same outcome as a step
// set to stop on error that failed — with a sentence saying why. Its caller's
// Run Routine step then fails, and that step's own on_error decides whether
// the stop carries on up the chain. It has no on_error of its own: stopping IS
// what it does. It is not a block marker (it can be held, and it sits inside a
// block rather than shaping one), but like one it decides what runs next.
export const STOP_WITH_ERROR = 'stop_with_error';

/**
 * Does this step decide what runs next — an If, Else, End or Stop with error?
 * Such a step can never "not wait": there is no next line for it to run beside.
 */
export function steersFlow(action) {
    return isBlockMarker(action) || action?.action_type === STOP_WITH_ERROR;
}

/** A Stop with error step's message template, or '' — never throws on a bad row. */
export function stopMessage(action) {
    try { return String(JSON.parse(action?.params || '{}').message ?? ''); }
    catch { return ''; }
}

/**
 * Where each marker jumps to, or why the list cannot be run.
 *
 * @param {object[]} actions - routine_action rows in execution order
 * @returns {{problem: string|null, jumps: Map<number, {else_at?: number, end_at: number}>}}
 *   `jumps` is keyed by the INDEX of an If or Else row. `problem` is one of
 *   'unclosed_if' | 'nested_if' | 'stray_else' | 'stray_end' | 'double_else' |
 *   'empty_if'.
 */
export function blockStructure(actions) {
    const jumps = new Map();
    // Still a stack, so a stray End or Else is found the same way it always
    // was — it simply never grows past one: a second If refuses the list.
    const open  = [];   // { if_at, else_at }

    for (let i = 0; i < (actions || []).length; i++) {
        const type = actions[i]?.action_type;
        if (type === BLOCK.IF) {
            // A test-less If has nothing to decide with. It must never widen to
            // "always" — which is what an empty All would otherwise be.
            if (Array.isArray(actions[i].conditions) && actions[i].conditions.length === 0) {
                return { problem: 'empty_if', jumps };
            }
            if (open.length > 0) return { problem: 'nested_if', jumps };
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

/**
 * Which of `answers` DECIDED a combined result — the ones a message inside the
 * block should name.
 *
 * ★ The same logic as combineAnswers, read backwards. "Any window open" that
 * came out TRUE was decided by the open windows, not by every window; "all
 * doors closed" that came out FALSE was decided by the open doors. Otherwise
 * every answer counted — all of them passed, or none did.
 *
 * @param {Array<boolean|null>} answers
 * @param {'all'|'any'|'every'} match
 * @param {boolean} result - the combined answer (never null: an unknown If
 *   runs neither branch, so nothing inside it needs naming)
 * @returns {number[]} indexes into `answers`
 */
export function decidingIndexes(answers, match, result) {
    const any = match === 'any';
    const all = answers.map((_, i) => i);
    if (result === true  && any)  return all.filter(i => answers[i] === true);
    if (result === false && !any) return all.filter(i => answers[i] === false);
    return all;
}

/** The kinds of test an If can make. */
export const TEST_KIND = Object.freeze({
    ATTRIBUTE: 'attribute',   // a sensor reading
    MODE:      'mode',        // the active mode
    MODE_FROM: 'mode_from',   // the mode the running switch is leaving
    MODE_TO:   'mode_to',     // the mode the running switch is entering
    SUBSYSTEM: 'subsystem',   // a server subsystem's state
    ONLINE:    'online',      // a service reachable or not
});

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
            if (isRangeOperator(op) && (condition.threshold_value == null || condition.threshold_value === '')) {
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

        // No target is "no mode": a switch can come from none, and a Clear goes
        // to none.
        case TEST_KIND.MODE_FROM:
        case TEST_KIND.MODE_TO:
            if (condition.target_cid != null && !condition.target_cid.startsWith(`${ENTITY.MODE}.`)) {
                return 'A mode switch test must name a mode or no mode';
            }
            return _IS_OR_NOT.has(op) ? null : 'A mode switch test is "is" or "is not"';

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
    nested_if:   'An If cannot sit inside another If',
    stray_else:  'An Else is not inside an If',
    stray_end:   'An End has no If',
    double_else: 'An If has two Elses',
    empty_if:    'An If has nothing to check',
});

/**
 * Why a routine's step list cannot be saved, or null: each If's tests and each
 * Stop with error's message, then the structure.
 *
 * @param {object[]} actions - the steps, If rows carrying `conditions`
 * @returns {string|null}
 */
export function invalidBlocksReason(actions) {
    for (const action of actions || []) {
        // A stop that cannot say why reads "stopped" in a run report and
        // leaves the person to guess which of the house's checks said no.
        if (action?.action_type === STOP_WITH_ERROR) {
            if (!stopMessage(action).trim()) return 'A Stop with error step needs a message';
            continue;
        }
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
