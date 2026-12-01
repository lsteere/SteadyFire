// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// RoutineBlocks.js
// ============================================================================
// The kinds of step a routine holds (STEP, BLOCK, STOP_WITH_ERROR), and If /
// Else / End and Repeat / End Repeat in its step list — the structure, how an
// If's tests add up, what a Repeat may ask for, and which steps may run beside
// the next. Shared because three places must agree about all of it: the engine
// that runs a routine, the save that refuses a malformed one, and Broken.js,
// which reports one on its card.
//
// ★ THE BLOCKS ARE MARKER ROWS IN THE ONE FLAT LIST, not nested storage. A
// step's position is its execution_order, and an If is matched to the Else and
// End that follow it — so drag order, the primary key and replace-on-save all
// stay what they were.
//
// ★★ ONE LEVEL, NO NESTING, NO ELSE IF (user decision, 2026-09-24). A block
// inside another block — If in If, If in Repeat, Repeat in If — is refused: an
// indent inside an indent was judged harder to read than it is worth, and a
// second level already has a clearer home — a Run Routine step in the block,
// calling a routine with a block of its own. Else If was weighed as the flat
// alternative and deferred until a need for it shows up. Loosening any of it is
// a change to blockStructure first.
//
// ★★ A REPEAT'S LIMITS ARE THE SERVER'S (config.routines.max_repeat_*), and a
// routine saved under a higher limit that was later lowered still RUNS — capped
// at the current limit, and reported by Broken.js until it is edited. Refusing
// to run it would let lowering a setting silently switch off a siren loop.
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
import { isEnabled } from './Utils.js';
import { usesSpeaker } from './Notify.js';

// The kinds of step that DO something. With BLOCK and STOP_WITH_ERROR below,
// these are every value routine_action.action_type may hold — the save refuses
// anything else (invalidBlocksReason), so the engine never meets a step it
// would have to skip without a word.
export const STEP = Object.freeze({
    COMMAND:         'command',
    WRITE_ATTRIBUTE: 'write_attribute',
    DELAY:           'delay',
    RUN_ROUTINE:     'run_routine',
    SET_MODE:        'set_mode',
    CLEAR_MODE:      'clear_mode',
    NOTIFY:          'notify',
});

export const BLOCK = Object.freeze({
    IF:         'if',
    ELSE:       'else',
    END:        'end_if',
    // Its own End, never a shared one, so an End in the wrong place can be
    // named rather than matched to whichever block happens to be open.
    REPEAT:     'repeat',
    END_REPEAT: 'end_repeat',
});

const _MARKERS = new Set(Object.values(BLOCK));

/** Is this action row a block marker rather than a step that does something? */
export function isBlockMarker(action) {
    return _MARKERS.has(action?.action_type);
}

/**
 * Does this row OPEN a block — an If or a Repeat? These are the markers that
 * can be held (holding one holds its whole block) and that carry settings.
 */
export function opensBlock(action) {
    return action?.action_type === BLOCK.IF || action?.action_type === BLOCK.REPEAT;
}

// ── Repeat ────────────────────────────────────────────────────────────────────

// The limits when config.routines says nothing (user decision, 2026-09-28).
export const REPEAT_LIMITS_DEFAULT = Object.freeze({ times: 100, seconds: 300 });

/**
 * The Repeat limits in force, from config.routines. ONE reader for the engine,
 * the save, the projections and siteSettings — a limit read two ways is a
 * routine the editor accepts and the engine caps.
 *
 * @param {object} [routinesConfig] - config.routines
 * @returns {{times: number, seconds: number}}
 */
export function repeatLimits(routinesConfig) {
    const pick = (value, fallback) => {
        const n = Number(value);
        return Number.isInteger(n) && n >= 1 ? n : fallback;
    };
    return {
        times:   pick(routinesConfig?.max_repeat_times,   REPEAT_LIMITS_DEFAULT.times),
        seconds: pick(routinesConfig?.max_repeat_seconds, REPEAT_LIMITS_DEFAULT.seconds),
    };
}

/**
 * What a Repeat row asks for: `{ times }` or `{ seconds }`, or null when its
 * repeat_times / repeat_seconds say neither (or both) — never throws on a bad row.
 *
 * ★ TIMES COUNTS PASSES, NOT REPEATS. "Repeat 3 times" runs the steps three
 * times in all — unlike a Play's Repeat, which counts extra plays (Audio.js).
 */
export function repeatSpec(action) {
    const times   = action?.repeat_times   == null ? null : Number(action.repeat_times);
    const seconds = action?.repeat_seconds == null ? null : Number(action.repeat_seconds);
    if ((times == null) === (seconds == null)) return null;
    const value = times ?? seconds;
    if (!Number.isInteger(value) || value < 1) return null;
    return times != null ? { times } : { seconds };
}

/** Is this Repeat set above the limits in force? A bad row is not "over". */
export function repeatOverLimit(action, limits) {
    const Spec_ = repeatSpec(action);
    if (!Spec_) return false;
    return Spec_.times != null ? Spec_.times > limits.times : Spec_.seconds > limits.seconds;
}

/** Does any enabled Repeat in this step list ask for more than the limits allow? */
export function repeatsOverLimit(actions, limits) {
    return (actions || []).some(a => a?.action_type === BLOCK.REPEAT
        && isEnabled(a.enabled) && repeatOverLimit(a, limits));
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

const _STEP_TYPES = new Set([...Object.values(STEP), ...Object.values(BLOCK), STOP_WITH_ERROR]);

/** Is this an action_type the engine knows how to run? */
export function isStepType(type) {
    return _STEP_TYPES.has(type);
}

/**
 * May this step run beside the next one ("Don't wait")? THE rule — the editor
 * asks it to offer the switch, the engine asks it before honouring a stored
 * flag, so a stale client or a direct write cannot reorder steps behind the
 * editor's back.
 *
 * Never a Wait: its whole meaning is "the next step starts later". Never a step
 * that decides what runs next. Never a NOISEMAKER: one output has one queue, so
 * plays are serialised whatever the flag says — marking it would buy no
 * concurrency, only an ambiguous order. A Tell Someone step that sounds is aimed
 * at one without saying so through target_cid (its speaker is annunciator_cid),
 * so it is asked of the channels instead.
 *
 * @param {object}   action       - a step
 * @param {Function} isNoisemaker - target_cid → true when it is, or a group
 *        holding, something that sounds. The two sides look that up differently
 *        (the server's index, the client's device list); the rule is this one.
 * @returns {boolean}
 */
export function mayRunInParallel(action, isNoisemaker) {
    if (!action?.action_type) return false;
    if (action.action_type === STEP.DELAY) return false;
    if (steersFlow(action)) return false;
    if (action.action_type === STEP.NOTIFY) return !usesSpeaker(action.channels);
    if (!action.target_cid) return true;
    return !isNoisemaker(action.target_cid);
}

/** A Stop with error step's message template, or '' when it has none. */
export function stopMessage(action) {
    return String(action?.message ?? '');
}

/**
 * Where each marker jumps to, or why the list cannot be run.
 *
 * @param {object[]} actions - routine_action rows in execution order
 * @returns {{problem: string|null, jumps: Map<number, {else_at?: number, end_at?: number, repeat_at?: number}>}}
 *   `jumps` is keyed by the INDEX of an If, Else or Repeat row (→ end_at) and
 *   of an End Repeat row (→ repeat_at). `problem` is one of 'unclosed_if' |
 *   'nested_block' | 'stray_else' | 'stray_end' | 'double_else' | 'empty_if' |
 *   'unclosed_repeat' | 'stray_end_repeat' | 'empty_repeat'.
 */
export function blockStructure(actions) {
    const jumps = new Map();
    // At most ONE block is ever open: a second opener refuses the list.
    let open = null;   // { kind: 'if'|'repeat', at, else_at }

    for (let i = 0; i < (actions || []).length; i++) {
        const type = actions[i]?.action_type;
        if (type === BLOCK.IF) {
            // A test-less If has nothing to decide with. It must never widen to
            // "always" — which is what an empty All would otherwise be.
            if (Array.isArray(actions[i].conditions) && actions[i].conditions.length === 0) {
                return { problem: 'empty_if', jumps };
            }
            if (open) return { problem: 'nested_block', jumps };
            open = { kind: BLOCK.IF, at: i };
        } else if (type === BLOCK.REPEAT) {
            if (open) return { problem: 'nested_block', jumps };
            open = { kind: BLOCK.REPEAT, at: i };
        } else if (type === BLOCK.ELSE) {
            if (open?.kind !== BLOCK.IF) return { problem: 'stray_else', jumps };
            if (open.else_at !== undefined) return { problem: 'double_else', jumps };
            open.else_at = i;
        } else if (type === BLOCK.END) {
            if (open?.kind !== BLOCK.IF) return { problem: 'stray_end', jumps };
            jumps.set(open.at, { else_at: open.else_at, end_at: i });
            if (open.else_at !== undefined) jumps.set(open.else_at, { end_at: i });
            open = null;
        } else if (type === BLOCK.END_REPEAT) {
            if (open?.kind !== BLOCK.REPEAT) return { problem: 'stray_end_repeat', jumps };
            // A loop with nothing inside it would only spin the clock.
            if (i === open.at + 1) return { problem: 'empty_repeat', jumps };
            jumps.set(open.at, { end_at: i });
            jumps.set(i, { repeat_at: open.at });
            open = null;
        }
    }
    if (open) return { problem: open.kind === BLOCK.IF ? 'unclosed_if' : 'unclosed_repeat', jumps };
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
            if (!condition.target_cid) return 'A device test must say which attribute it checks';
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
// refusal, the editor's warning and the engine's report of a list it will not run.
export const BLOCK_PROBLEM_WORDS = Object.freeze({
    unclosed_if:      'An If has no End',
    nested_block:     'An If or Repeat cannot sit inside another If or Repeat',
    stray_else:       'An Else is not inside an If',
    stray_end:        'An End has no If',
    double_else:      'An If has two Elses',
    empty_if:         'An If has nothing to check',
    unclosed_repeat:  'A Repeat has no End Repeat',
    stray_end_repeat: 'An End Repeat has no Repeat',
    empty_repeat:     'A Repeat has no steps inside it',
});

/**
 * Why one Repeat cannot be saved under these limits, as a sentence — or null.
 * Asked by the editor before the round trip and by the save that refuses it.
 */
export function invalidRepeatReason(action, limits) {
    const Spec_ = repeatSpec(action);
    if (!Spec_) return 'A Repeat needs a number of times or of seconds (a whole number, 1 or more)';
    if (Spec_.times != null && Spec_.times > limits.times) {
        return `A Repeat can run at most ${limits.times} times`;
    }
    if (Spec_.seconds != null && Spec_.seconds > limits.seconds) {
        return `A Repeat can run for at most ${limits.seconds} seconds`;
    }
    return null;
}

/**
 * Why a routine's step list cannot be saved, or null: each If's tests, each
 * Repeat's count, and each Stop with error's message, then the structure.
 *
 * @param {object[]} actions - the steps, If rows carrying `conditions`
 * @param {{times: number, seconds: number}} limits - from repeatLimits
 * @returns {string|null}
 */
export function invalidBlocksReason(actions, limits) {
    for (const action of actions || []) {
        if (!isStepType(action?.action_type)) {
            return `A step of a kind this server does not know ("${action?.action_type}") cannot be saved`;
        }
        if (action?.action_type === BLOCK.REPEAT) {
            const why = invalidRepeatReason(action, limits);
            if (why) return why;
            continue;
        }
        // A stop that cannot say why reads "stopped" in a run report and
        // leaves the person to guess which of the server's checks said no.
        if (action?.action_type === STOP_WITH_ERROR) {
            if (!stopMessage(action).trim()) return 'A Stop with error step needs a message';
            continue;
        }
        if (action?.action_type !== BLOCK.IF) continue;
        if (!Array.isArray(action.conditions)) return BLOCK_PROBLEM_WORDS.empty_if;
        if (action.condition_match != null && !['all', 'any'].includes(action.condition_match)) {
            return 'An If must check all of its tests or any of them';
        }
        for (const condition of action.conditions) {
            const why = invalidConditionReason(condition);
            if (why) return why;
        }
    }
    const { problem } = blockStructure(actions);
    return problem ? BLOCK_PROBLEM_WORDS[problem] : null;
}
