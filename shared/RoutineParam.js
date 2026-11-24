// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// THE ROUTINE PARAMETER — one value a routine asks its caller for
// ============================================================================
// A routine that acts on a value ("set the cooling setpoint to 72") used to
// need one routine per value. A thermostat schedule with five time-frames and
// distinct temperatures meant five near-identical routines whose only
// difference was an integer.
//
// A routine may now leave exactly ONE of its values unfilled. The author marks
// it with a question mark on the action line; whoever runs the routine — a
// watch, a Do-schedule time-frame, a mode, a person tapping Run — supplies it.
//
//   routine_action_arg      value = "?" (value_type 'mark')   the mark
//   action.answer           72        (answer_type 'number')  the binding
//
// ── The value is not always an argument ─────────────────────────────────────
// A setpoint is an argument, so its mark sits in the step's args (one row per
// argument since 3074; a loaded step carries them as `args`). But the two things a
// person most wants a routine to ask about — On/Off and Lock/Unlock — are not
// arguments at all: a lock has no switch to flip, only commands and the states
// they reach, so "lock it" and "unlock it" are two COMMANDS with no arguments
// between them. The value being varied IS the command.
//
//   routine_action.command  "?"              the mark
//   action.answer           "LockDoor"       the binding
//
// So the mark has a second home — the `command` column — and it is the same
// mark, answered by the same one value, bound at the same single point. The
// picklist it offers is the cluster's state commands, the very set the device
// page's own buttons are built from, so a routine's question offers exactly the
// buttons the device offers.
//
// ── And a third: WHICH MODE a Change Mode step switches to ──────────────────
// A Change Mode step names its mode in `target_cid`, the column every action
// names its subject in (migration 2091). So the mark goes there:
//
//   routine_action.target_cid  "?"                 the mark
//   action.answer              "Mode.019d…"        the binding
//
// ── And a fourth: a Run Routine step passing its OWN "?" down ────────────────
// A Run Routine step answers the routine it calls, in routine_action.answer.
// An answer of "?" (answer_type 'mark') is this routine's question handed on:
// the caller's value reaches the called routine unchanged.
//
// ── And a fifth: a Tell Someone step's sentence ───────────────────────────────
// The sentence is a column since 3073 (routine_action.message), so its mark
// is too: message "?" asks the caller what to say.
//
// ⚠ THE MARK IS READ PER ACTION TYPE, NEVER PER COLUMN, and that is the rule
// that keeps all five homes honest. `command` holds an ATTRIBUTE's name on a
// write_attribute row, and `target_cid` holds a device on almost every other
// row — so an attribute named "?" must not read as a question, and neither must
// a mark in target_cid be taken as "ask which DEVICE", which is a different
// feature nobody has asked for. marksCommand, marksTarget, marksAnswer and
// marksMessage each gate on the action type that gives their column this
// meaning.
//
// ── Why the mark is a bare "?" and not a tagged object ──────────────────────
// It is in-band: the mark sits in the slot, and has the type, of the data it
// stands for. That is what makes it collide with a char_string argument whose
// genuine value is a lone "?" — a nonsense value in every field that can hold
// it (a lock user named "?", a device labelled "?"), which is why the collision
// is accepted rather than escaped.
//
// The alternative — {"$param":true} — is airtight and was rejected because this
// exact column already carried a tagged object once. The curve argument
// {curve:[…]} rendered as "[object Object]" in a user-facing routine name until
// AutoName grew a special case for it, which it still carries. A bare "?"
// degrades gracefully instead: code that has never heard of parameters prints
// "?", and AutoName's own glyph for a value it cannot read is already "?".
//
// ── One value, not one per action line ──────────────────────────────────────
// The mark may appear on SEVERAL action lines of the same routine; they all
// receive the same value ("set all three zone thermostats to ?"). One value per
// routine keeps the prompt a single control and keeps name substitution
// unambiguous — there is only ever one "?" in a name to replace.
//
// ★★ SO EVERY MARK MUST ASK THE SAME THING (questionOf / mixedQuestion), and a
// save that breaks this is refused. A routine marking both the cooling and the
// heating setpoint prompted once — for cooling, the first line — and then wrote
// that one answer to both. Several values per routine was scoped and declined
// (2026-10-30); this is the guard instead.
// ============================================================================

import { formatPascalCase } from './Shared.js';
import { parseId } from './cid.js';
import { STEP } from './RoutineBlocks.js';

/**
 * The mark. A value exactly equal to this is the one the caller fills.
 * Compared with ===, so "Where?" and "??" are ordinary text.
 */
export const PARAM_MARK = '?';

/** Does this value stand for the caller's value rather than hold one? */
export function isMark(value) {
    return value === PARAM_MARK;
}

// ── The caller's answer ──────────────────────────────────────────────────────
// A routine asks for one value, so a caller supplies one: a link (action row) or
// a Run Routine step (routine_action row) stores it in `answer`, with
// `answer_type` saying how to read the text back (migration 3072). A column
// rather than {"value": …} inside params, because an answer naming a MODE is a
// reference, and the cid registry sees columns only. On the wire it is a plain
// value, absent when there is none.

/** How a stored value's text is read back. 'null' is an argument's own value
 *  (a nullable argument set to nothing); an answer is never null. */
export const VALUE_TYPES = Object.freeze(['number', 'string', 'boolean', 'null', 'mark']);

/**
 * One value as text and the type to read it back as.
 *
 * Only a scalar can be one value. A colour is an object and is never asked for
 * (AskableArg), so an object here is a caller bug and refused, not stringified.
 *
 * @param {*} value
 * @returns {{text: string|null, type: string|null}} both null for no value
 */
export function storedValue(value) {
    if (value === undefined || value === null) return { text: null, type: null };
    if (isMark(value))               return { text: PARAM_MARK, type: 'mark' };
    if (typeof value === 'number')   return { text: String(value), type: 'number' };
    if (typeof value === 'boolean')  return { text: value ? 'true' : 'false', type: 'boolean' };
    if (typeof value === 'string')   return { text: value, type: 'string' };
    throw new Error(`A routine's answer must be one value, not ${Array.isArray(value) ? 'a list' : 'an object'}`);
}

/**
 * The value storedValue wrote. undefined when there is none — undefined rather
 * than null, because absence is what makes the bind refuse to run a marked step.
 *
 * @param {string|null} text
 * @param {string|null} type - one of VALUE_TYPES
 */
export function readValue(text, type) {
    if (type === 'null') return null;
    if (text === undefined || text === null) return undefined;
    if (type === 'number')  return Number(text);
    if (type === 'boolean') return text === 'true';
    return String(text);
}

/** The answer columns for a value, ready to write. */
export function answerColumns(value) {
    const { text, type } = storedValue(value);
    return { answer: text, answer_type: type };
}

/**
 * The answer a stored link or step row supplies, or undefined when it supplies
 * none. A NULL `answer` is no answer whatever `answer_type` says — the cid
 * sweep clears the one column.
 *
 * @param {{answer?: string|null, answer_type?: string|null}} row
 */
export function answerOf(row) {
    return readValue(row?.answer, row?.answer_type);
}

/**
 * Does this routine ask for a value?
 *
 * Any of the five slots counts — a marked argument, a marked command, a marked
 * mode, a Run Routine step passing its own "?" down, a marked sentence — because
 * they are the same question and a routine may only ask one.
 *
 * ⚠ THE ROWS MUST BE LOADED STEPS (server loadSteps), never a hand-picked
 * SELECT. One that leaves a slot out answers "no question here" for every
 * routine asking through it, and the caller then runs it unanswered — every
 * marked action skipped, the run reported as a success.
 *
 * @param {Array<{action_type?: string, command?: string, target_cid?: string,
 *                answer_type?: string, message?: string,
 *                args?: object}>} actions
 *                routine_action rows
 * @returns {boolean}
 */
export function hasParam(actions) {
    return markedAction(actions) !== null;
}

/**
 * THE action a routine's question lives on, and WHICH SLOT holds the mark.
 *
 * ★★ ONE WALK, ONE PRECEDENCE, FOR EVERY QUESTION ABOUT THE QUESTION. There are
 * four of those — is there one (hasParam), what control answers it
 * (_buildRoutineParam), what KIND of value it is (param_type), and what key it
 * is read back through (param_options) — and each used to walk the action list
 * with its own if-chain in its own order. They could therefore disagree, and
 * did: a routine marking a command ARGUMENT on one line and a mode on a later
 * one was DESCRIBED from the argument (a Level slider) while param_type was
 * read from the mode. The caller then answered 137, and every run list looked
 * 137 up in the modes it could not be in and printed nothing — the row read
 * "Dim And Arm ?", identical to an unanswered link, while the link held a value.
 * Silent, and only reachable because the same rule was written four times.
 *
 * The order is the one the descriptor already used, and it is the whole
 * definition of which mark wins when an author leaves more than one: the first
 * action in execution order, and within it command → target → answer →
 * message → args.
 *
 * @param {Array<object>} actions - routine_action rows, in execution order
 * @returns {{action: object, slot: 'command'|'target'|'answer'|'message'|'args', key?: string}|null}
 *          null when this routine asks for nothing.
 */
export function markedAction(actions) {
    for (const action of actions || []) {
        const marked = markedSlot(action);
        if (marked) return { action, ...marked };
    }
    return null;
}

/**
 * EVERY mark ONE action carries, in precedence order — a marked argument once
 * per argument. The precedence itself, in the only place it is written.
 *
 * ★ A STEP MAY CARRY ONLY ONE. A step's answer fills one slot, so a second
 * mark on the same row would reach the device as a literal "?" — a command
 * named "?" beside its marked argument, or a Volume of "?" under a marked
 * sentence. The save refuses such a step and bindMark will not bind one; the
 * editor never offers it. Several marked STEPS are fine: each takes the one
 * answer (mixedQuestion keeps them asking the same thing).
 *
 * @param {object} action - a routine_action row
 * @returns {Array<{slot: 'command'|'target'|'answer'|'message'|'args', key?: string}>}
 */
export function markedSlots(action) {
    const slots = [];
    if (marksCommand(action)) slots.push({ slot: 'command' });
    if (marksTarget(action))  slots.push({ slot: 'target'  });
    if (marksAnswer(action))  slots.push({ slot: 'answer'  });
    if (marksMessage(action)) slots.push({ slot: 'message' });
    for (const key of _marksIn(_parse(action?.args))) slots.push({ slot: 'args', key });
    return slots;
}

/**
 * Which slot ONE action's mark sits in, or null when that row asks nothing —
 * the first of markedSlots. markedAction finds the row that DEFINES a
 * routine's question; this answers the different question the engine asks —
 * does THIS row need filling in — because the mark may sit on several lines
 * and every one of them is bound.
 *
 * @param {object} action - a routine_action row
 * @returns {{slot: 'command'|'target'|'answer'|'message'|'args', key?: string}|null}
 */
export function markedSlot(action) {
    return markedSlots(action)[0] ?? null;
}

/**
 * The first step that carries more than one mark, as its index, or -1 — what
 * the save refuses (see markedSlots).
 *
 * @param {Array<object>} actions - in execution order
 * @returns {number}
 */
export function doubleMarkedStep(actions) {
    return (actions || []).findIndex(action => markedSlots(action).length > 1);
}

/**
 * WHAT one action's mark asks for, or null when that row asks nothing.
 *
 * Two marks ask the same question exactly when their keys are equal, and the
 * key is derived from what the step already stores — never stored itself:
 *   an attribute write   the attribute it sets (OccupiedCoolingSetpoint), on
 *                        any device, so "all three zones to ?" stays one question
 *   a command argument   that argument on that cluster
 *   a marked command     which command, on that cluster
 *   a Change Mode        which mode;  a Tell Someone sentence — what to say
 *   a Play argument      that argument
 *   a Run Routine step   whatever the routine it calls asks — looked up in
 *     passing its "?"    `called` (routine_cid → its question), because that
 *                        needs the database. A routine there as null asks
 *                        nothing, so neither does the step; one missing from it
 *                        is keyed by the routine, so it matches nothing else.
 *
 * @param {object} action - a routine_action row (or a step as a client sends
 *                          it, with a Run Routine answer's answer_type set)
 * @param {Map<string, {key: string, label: string, kind: string}|null>} [called]
 * @returns {{key: string, label: string, kind: string}|null} label is for a
 *          person to read; kind is the slot family ('attribute', 'command',
 *          'mode', 'message', 'arg', 'play', 'routine')
 */
export function questionOf(action, called = new Map()) {
    const marked = markedSlot(action);
    if (!marked) return null;

    const target  = action.target_cid ?? '';
    const cluster = parseId(target).cluster_id ?? target;
    switch (marked.slot) {
        case 'command': return { key: `command:${cluster}`, label: 'a command',   kind: 'command' };
        case 'target':  return { key: 'mode',               label: 'a mode',      kind: 'mode' };
        case 'message': return { key: 'message',            label: 'what to say', kind: 'message' };
        case 'answer': {
            const routine_cid = action.target_routine_cid;
            if (called.has(routine_cid)) return called.get(routine_cid);
            return { key: `routine:${routine_cid}`, label: 'the value another routine asks for', kind: 'routine' };
        }
    }
    if (action.action_type === STEP.WRITE_ATTRIBUTE) {
        // `command` carries the attribute's name on a write row.
        const attribute = action.command ?? String(action.attribute_id);
        return { key: `attribute:${attribute}`, label: formatPascalCase(attribute), kind: 'attribute' };
    }
    if (action.action_type === STEP.NOTIFY) return { key: `play:${marked.key}`, label: marked.key, kind: 'play' };
    return { key: `arg:${cluster}:${marked.key}`, label: marked.key, kind: 'arg' };
}

/**
 * What a routine asks for: its first mark that asks anything. Once mixedQuestion
 * has passed, every other mark asks the same.
 *
 * @param {Array<object>} actions - in execution order
 * @param {Map} [called] - as questionOf takes it
 * @returns {{key, label, kind}|null}
 */
export function routineQuestion(actions, called = new Map()) {
    for (const action of actions || []) {
        const asked = questionOf(action, called);
        if (asked) return asked;
    }
    return null;
}

/**
 * The first two marked actions that ask DIFFERENT things, or null when every
 * mark in the routine asks the same one (or there is at most one).
 *
 * @param {Array<object>} actions - in execution order
 * @param {Map} [called] - as questionOf takes it
 * @returns {[{key, label}, {key, label}]|null}
 */
export function mixedQuestion(actions, called = new Map()) {
    let first = null;
    for (const action of actions || []) {
        const asked = questionOf(action, called);
        if (!asked) continue;
        if (!first) { first = asked; continue; }
        if (asked.key !== first.key) return [first, asked];
    }
    return null;
}

/**
 * Does this action leave the CHOICE OF COMMAND to the caller?
 *
 * Asked of the row rather than of the column because `command` carries the
 * attribute's name on a write_attribute row (it is stored there for the action
 * summary), and an attribute named "?" must not read as a question.
 *
 * @param {{action_type?: string, command?: string}} action - a routine_action row
 * @returns {boolean}
 */
export function marksCommand(action) {
    return action?.action_type === STEP.COMMAND && isMark(action.command);
}

/**
 * The command to send, given the caller's value.
 *
 * Mirrors bindArgs: unmarked rows pass through untouched, and a marked row
 * with no value returns null so the caller SKIPS the action rather than
 * dispatching a command literally named "?".
 *
 * @param {{action_type?: string, command?: string}} action
 * @param {*} value - the caller's value (a command name, when this is marked)
 * @returns {string|null} the command to send, or null when unbound
 */
export function bindCommand(action, value) {
    if (!marksCommand(action)) return action?.command ?? null;
    return (value === undefined || value === null || value === '') ? null : String(value);
}

/**
 * Does this action leave the CHOICE OF MODE to the caller?
 *
 * Gated on the action type for the reason spelled out at the top of this file:
 * target_cid names a device on nearly every other row, and a mark there must
 * not be read as a question about which device to act on.
 *
 * @param {{action_type?: string, target_cid?: string}} action - a routine_action row
 * @returns {boolean}
 */
export function marksTarget(action) {
    return action?.action_type === STEP.SET_MODE && isMark(action.target_cid);
}

/**
 * The mode to switch to, given the caller's value.
 *
 * Mirrors bindCommand exactly — unmarked rows pass through, and a marked row
 * with no value returns null so the caller SKIPS rather than trying to activate
 * a mode whose cid is literally "?".
 *
 * @param {{action_type?: string, target_cid?: string}} action
 * @param {*} value - the caller's value (a mode cid, when this is marked)
 * @returns {string|null} the mode to activate, or null when unbound
 */
export function bindTarget(action, value) {
    if (!marksTarget(action)) return action?.target_cid ?? null;
    return (value === undefined || value === null || value === '') ? null : String(value);
}

/**
 * Does this Run Routine step hand its own routine's question on to the one it
 * calls? Read from the stored type, so a message answer that happens to be a
 * lone "?" typed by hand is still a mark — the same collision PARAM_MARK accepts.
 *
 * @param {{action_type?: string, answer_type?: string}} action - a routine_action row
 * @returns {boolean}
 */
export function marksAnswer(action) {
    return action?.action_type === STEP.RUN_ROUTINE && action.answer_type === 'mark';
}

/**
 * A step as a client holds or sends it, with its Run Routine answer typed the
 * way the stored row is, for marksAnswer. On the wire the answer is a plain
 * value, and a lone "?" there IS the mark (answerColumns). A stored row is
 * returned as it is.
 *
 * @param {object} step
 * @returns {object}
 */
export function withAnswerType(step) {
    if (step?.action_type !== STEP.RUN_ROUTINE || step.answer_type !== undefined) return step;
    return { ...step, answer_type: isMark(step.answer) ? 'mark' : null };
}

/**
 * Does this Tell Someone step leave its SENTENCE to the caller?
 *
 * @param {{action_type?: string, message?: string}} action - a routine_action row
 * @returns {boolean}
 */
export function marksMessage(action) {
    return action?.action_type === STEP.NOTIFY && isMark(action.message);
}

/**
 * Fill a step's marked arguments in, returning the arguments to execute.
 *
 * Returns the arguments UNCHANGED when the row carries no mark, so this is safe
 * to run over every step of every routine — the overwhelming majority are
 * untouched and cost one shallow scan.
 *
 * Returns null when the row is marked but `value` is undefined: the caller must
 * skip the step rather than send a literal "?" to a device.
 *
 * @param {object} args  - a loaded step's `args`
 * @param {*}      value - the caller's value
 * @returns {object|null} args to execute, or null when unbound
 */
export function bindArgs(args, value) {
    const parsed = _parse(args);
    const keys   = _marksIn(parsed);
    if (keys.length === 0) return parsed;
    if (value === undefined) return null;

    const bound = { ...parsed };
    for (const key of keys) bound[key] = value;
    return bound;
}

/**
 * Fill in whatever mark ONE action row carries, as a patch to apply to it.
 *
 * ★★ THE FIVE SLOTS BIND IN ONE PLACE. The engine used to test each of them
 * itself, in a chain that restated the precedence markedSlot already owns — the
 * fifth copy of the same rule, and the one that decides what actually reaches a
 * device. The fourth home (a Run Routine step's answer, 3072) was added here
 * and in markedSlot only; the descriptor and param_type read it through
 * markedAction, so the parts cannot disagree about which mark is asking.
 *
 * Three answers, deliberately distinguishable, because the caller must treat
 * them differently:
 *   null                 no mark — run the row exactly as stored
 *   { unbound: true }    SKIP it: marked, and the caller supplied nothing — or
 *                        marked twice (`why` says so), which the save refuses
 *                        and only an older row can be. Never run it: that would
 *                        send the literal "?" to a device as a setpoint or a
 *                        command name, or ask Mode to activate a mode whose cid
 *                        is "?".
 *   { patch }            spread over the row to get the one to execute
 *
 * @param {object} action - a routine_action row
 * @param {*}      value  - the caller's value
 * @returns {{patch: object}|{unbound: true, why?: string}|null}
 */
export function bindMark(action, value) {
    const slots = markedSlots(action);
    if (slots.length === 0) return null;
    // One answer fills one slot; a second mark would go out as a literal "?".
    if (slots.length > 1) return { unbound: true, why: 'it has "?" in more than one place' };
    const marked = slots[0];

    if (marked.slot === 'args') {
        const bound = bindArgs(action.args, value);
        return bound === null ? { unbound: true } : { patch: { args: bound } };
    }
    if (marked.slot === 'answer') {
        return value === undefined ? { unbound: true } : { patch: answerColumns(value) };
    }
    if (marked.slot === 'message') {
        return value === undefined ? { unbound: true } : { patch: { message: String(value ?? '') } };
    }

    const bound = marked.slot === 'command' ? bindCommand(action, value) : bindTarget(action, value);
    if (bound === null) return { unbound: true };
    return { patch: marked.slot === 'command' ? { command: bound } : { target_cid: bound } };
}

/**
 * What a routine is called, given what it was asked to do.
 *
 * ONE rule serving both name sources. An auto-derived name already ends in the
 * value it sets — "Thermostat (Hall) — Set Occupied Cooling Setpoint (?)" — so
 * the mark is simply there. A hand-typed name has none, so one is appended:
 * "Cool To" reads "Cool To ?". Either way the LAST "?" is the placeholder.
 *
 * Binding ANSWERS the mark rather than erasing it: "…Setpoint (?=72)",
 * "Cool To ?=72". The name is the routine's, and the routine is still the one
 * that asks — a row reading "…Setpoint (72)" is indistinguishable from a fixed
 * routine that always sets 72, which is exactly the thing a reader needs to be
 * able to tell apart. The "?" says a value is being passed in; the "=72" says
 * which one THIS caller passes.
 *
 * Unbound (a picker, the routine list) shows the bare "?" — the same signal with
 * no answer yet.
 *
 * @param {string}  name          - routine.name as stored
 * @param {boolean} parameterized - does the routine ask for a value?
 * @param {*}       [value]       - the bound value, when there is one
 * @returns {string}
 */
export function routineDisplayName(name, parameterized, value) {
    const base = name ?? '';
    if (!parameterized) return base;

    const marked = base.includes(PARAM_MARK) ? base : `${base} ${PARAM_MARK}`;
    if (value === undefined || value === null || value === '') return marked;

    const at = marked.lastIndexOf(PARAM_MARK);
    return marked.slice(0, at) + `${PARAM_MARK}=${value}` + marked.slice(at + PARAM_MARK.length);
}

/**
 * The re-entrancy key for one execution.
 *
 * The guard that stops a routine re-entering itself is keyed on the routine
 * ALONE, which was right while a routine could only ever mean one thing. Two
 * time-frames running the same routine at 72 and at 73 are not the same work,
 * and keying them together would silently drop one of them with only a log
 * line. The value is part of what is running.
 *
 * @param {string} routine_cid
 * @param {*}      [value]
 * @returns {string}
 */
export function runKey(routine_cid, value) {
    return value === undefined ? routine_cid : `${routine_cid}|${JSON.stringify(value)}`;
}

// ── internals ───────────────────────────────────────────────────────────────

/** A step's args as an object — null and anything not an object read as {}. */
function _parse(args) {
    if (args == null) return {};
    if (typeof args === 'object') return args;
    try {
        const parsed = JSON.parse(args);
        return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch {
        return {};
    }
}

/**
 * Marked keys of a step's args.
 *
 * Deliberately shallow. Every argument the editors can write is a leaf of this
 * object, and a shallow scan cannot mistake a nested structure — a curve's rows,
 * say — for a mark.
 */
function _marksIn(parsed) {
    return Object.keys(parsed).filter(k => parsed[k] === PARAM_MARK);
}
