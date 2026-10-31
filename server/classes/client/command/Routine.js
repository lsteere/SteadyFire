// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, OUT_OF_DATE, requireParams, answerFields, invokersOfRoutine, _resolveEndpointAttrRows, clusterSupport, _groupAttrValueOptions, _gateValueOptions, unavailableCids, buildUnavailableContext, replaceMods, _buildRoutineParam, askableChoice, notifyGap, actingPerson, kitMemberName } from './_shared.js';
import { hasParam, markedAction, answerOf, marksAnswer, questionOf, mixedQuestion, routineQuestion, withAnswerType } from '../../../../shared/RoutineParam.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { parseId, buildId, ENTITY, isGroupCid as isGroupCidOf, baseCid, splitAttrSuffix } from '../../../../shared/cid.js';
import { buildCid, AUTO_NAME_PREFIX, enabledFlag, isEnabled } from '../../../../shared/Utils.js';
import { normalizeAudience } from '../../../../shared/Notify.js';
import { cidExists } from '../../storage/CidReferences.js';
import { loadSteps, deleteSteps, insertNotifyRows, insertArgRows } from '../../routine/Steps.js';
import { newRunReport, replyLost } from '../../routine/RunReport.js';
import { BLOCK, STOP_WITH_ERROR, isBlockMarker, opensBlock, steersFlow, invalidBlocksReason, repeatLimits, repeatsOverLimit } from '../../../../shared/RoutineBlocks.js';
import { AutoName } from '../../managers/AutoName.js';
import path from 'path';
import { REMOVED_HOW } from '../../managers/RemovedNames.js';

// ============================================================================
// ROUTINE HANDLERS — routine queries
// ============================================================================

/**
 * Whether a mode switch can run this routine — a mode runs it on select or
 * deselect, or runs a routine that reaches it through Run Routine steps (the
 * called routine inherits the switch). It decides whether the If editor offers
 * "Switching from / to": for any other routine those tests could never answer.
 *
 * Walks UP the callers, each routine once, so a Run Routine loop ends.
 */
async function _runByModeSwitch(app, routine_cid) {
    const seen = new Set([routine_cid]);
    let frontier = [routine_cid];
    while (frontier.length) {
        const marks = frontier.map(() => '?').join(', ');
        const moded = await app.Database.get(
            `SELECT 1 AS hit FROM action a
             JOIN mode m ON m.mode_cid = a.owner_cid
             WHERE a.action_cid IN (${marks})`,
            frontier
        );
        if (moded) return true;
        const callers = await app.Database.all(
            `SELECT DISTINCT routine_cid FROM routine_action
             WHERE action_type = 'run_routine' AND target_routine_cid IN (${marks})`,
            frontier
        );
        frontier = callers.map(row => row.routine_cid).filter(cid => !seen.has(cid));
        for (const cid of frontier) seen.add(cid);
    }
    return false;
}

/**
 * Refuse an operation on a SYSTEM routine — one carrying a system_key.
 *
 * ★ THE REFERENCE IS A STRING IN CODE, NOT A CID IN A COLUMN, which is exactly
 * why this guard has to exist rather than relying on dangling detection.
 * HealthMonitor asks for 'matter.unreachable'; nothing links the two rows, so
 * nothing can flag the break after the fact. The only place to catch it is
 * before it happens.
 *
 * @param {string} verb  what is being refused, for the message ('deleted')
 */
async function _refuseSystemRoutine(app, routine_cid, verb) {
    const row = await app.Database.get(
        `SELECT name, system_key FROM routine WHERE routine_cid = ?`, [routine_cid]);
    if (!row) throw new CommandError(ERRORS.NOT_FOUND, `Routine not found: ${routine_cid}`);
    if (row.system_key !== null) {
        throw new CommandError(ERRORS.INVALID_OPERATION,
            `"${row.name}" is a system routine and cannot be ${verb} — ` +
            `switch off the actions you don't want instead`);
    }
}

/**
 * routine_mod's half of the shared modifier writer.
 *
 * ★ THE TWIN IS NOW LITERALLY THE SAME FUNCTION. This and watch_mod's binding
 * differ in a table name and an owner column and nothing else — the wholesale
 * replace, the bare-cid-or-{cid,enabled} entry shape, and the rule that an
 * omitted field means "not mentioned" while an empty array means "ungated" all
 * live in _shared.js replaceMods. Two copies of a wholesale replace is how the
 * two paths drift into storing different shapes, and these two are declared
 * siblings.
 *
 * Migration 2086 added the `enabled` column; 2079 had argued against one on the
 * grounds that nothing could ever throw it, which stopped being true the moment
 * the routine editor grew the same slide-to-hold the watch editor has. The
 * read side is ROUTINE_GET's schedule_allow_modifier, which projects the flag
 * for the reason stated on replaceMods.
 *
 * @param {object} tx
 * @param {string} routine_cid
 * @param {Array<string|{cid: string, enabled: number}>} [entries]
 */
async function _replaceAllowMods(tx, routine_cid, entries) {
    return replaceMods(tx, {
        table:        'routine_mod',
        owner_column: 'routine_cid',
        owner_cid:    routine_cid,
        modifier:     'schedule_allow',
        entries,
    });
}

/**
 * Work out whether an action DANGLES — i.e. whether what it aims at still
 * exists — for the row about to be written.
 *
 * is_dangling is DERIVED, not stored state that survives on its own. It used to
 * be treated as sticky: node removal set it, and saving the routine cleared it,
 * because an update deletes the action rows and re-inserts them without the
 * flag. A routine could therefore un-break itself just by being opened and
 * saved, and would then fire at a device that had been gone for weeks. Deriving
 * it at every write means the flag cannot drift from the truth.
 *
 * Note this asks only whether the target EXISTS. Whether it is currently
 * reachable is a different question with a different lifetime, and is derived
 * from live node status at read time rather than stored here (migration 0015).
 *
 * @param {AutoServer} app
 * @param {object}     action - { target_cid?, target_routine_cid? }
 * @returns {Promise<{is_dangling: number, dangling_cid: string|null}>}
 */
async function _danglingFields(app, action) {
    // An If aims at nothing itself; it dangles when a device or mode one of its
    // tests reads is gone — the same flag the cid sweep sets through the
    // routine_condition registry entry.
    if (action.action_type === BLOCK.IF) {
        for (const condition of action.conditions || []) {
            if (condition.target_cid && !await cidExists(app, condition.target_cid)) {
                return { is_dangling: 1, dangling_cid: condition.target_cid };
            }
        }
        return { is_dangling: 0, dangling_cid: null };
    }
    // A Run Routine step's answer can name a mode too (the registry flags it
    // the same way). cidExists answers true for a number or a word.
    const answer = action.action_type === 'run_routine' && typeof action.answer === 'string'
        ? action.answer : null;
    for (const target of [action.target_cid ?? action.target_routine_cid ?? null, answer]) {
        if (target && !await cidExists(app, target)) return { is_dangling: 1, dangling_cid: target };
    }
    return { is_dangling: 0, dangling_cid: null };
}

/**
 * Write one routine_action row. The ONE spelling of that INSERT.
 *
 * ★ IT WAS WRITTEN OUT TWICE, IDENTICALLY — once in ROUTINE_CREATE and once in
 * ROUTINE_UPDATE's replace-all — and every column added to the table had to be
 * added to both, correctly, or the two paths silently disagreed about what a
 * saved routine contains. Creating a routine with a "don't wait" line and then
 * editing it would have dropped the flag, or the reverse.
 *
 * ⚠ THE ARITY IS THE HAZARD. node:sqlite binds a MISSING parameter as NULL
 * without complaining (only too MANY throws), so a params array one short of its
 * column list does not fail — it writes a NULL. With `is_parallel` declared
 * NOT NULL that now raises a constraint error instead of quietly corrupting a
 * row, but the real protection is that there is only one list to keep in step.
 *
 * @param {object} tx           - transaction handle (never app.Database inside one)
 * @param {string} routine_cid
 * @param {number} order        - execution_order, 1-based
 * @param {object} a            - the action as the client sent it
 * @param {object} dangling     - from _danglingFields
 */
async function _insertAction(tx, routine_cid, order, a, dangling) {
    // ★ A STEP HAS NO params SINCE 3074 (the column went in 3075) — every
    // setting is a column or a row. A client still sending it is from before
    // that change, and storing the
    // step without what it put there would save a step that does less than
    // the one on its screen, so it is refused and a reload fixes it.
    if (a.params != null) throw new CommandError(ERRORS.INVALID_REQUEST, OUT_OF_DATE);
    const marker = isBlockMarker(a);
    const type   = a.action_type;
    const answer = type === 'run_routine' ? answerFields(a) : { answer: null, answer_type: null };
    const notify = type === 'notify';
    await tx.run(
        `INSERT INTO routine_action
             (routine_cid, execution_order, action_type, target_cid,
              command, delay_ms,
              target_routine_cid, on_error, enabled,
              is_parallel, is_dangling, dangling_cid, condition_match,
              annunciator_cid, answer, answer_type, message,
              attribute_id, repeat_times, repeat_seconds)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [routine_cid, order, type,
         a.target_cid ?? null, a.command ?? null,
         a.delay_ms ?? null,
         a.target_routine_cid ?? null, a.on_error ?? 'continue',
         // An If or a Repeat held holds its block; an Else held holds its
         // branch. An End on its own has nothing to hold.
         (marker && !opensBlock(a) && type !== BLOCK.ELSE) ? 1 : enabledFlag(a.enabled),
         // A marker or a Stop with error cannot "not wait": it decides which
         // steps run next.
         (!steersFlow(a) && a.is_parallel) ? 1 : 0,
         dangling.is_dangling, dangling.dangling_cid,
         type === BLOCK.IF ? (a.condition_match === 'any' ? 'any' : 'all') : null,
         // A Tell Someone step's speaker — a column since 3071, so the
         // registry can see it.
         notify ? (a.annunciator_cid ?? null) : null,
         answer.answer, answer.answer_type,
         // The sentence a Tell Someone step says (3073) or a Stop with error
         // stops with (3074).
         notify || type === STOP_WITH_ERROR ? (a.message ?? null) : null,
         type === 'write_attribute' ? (a.attribute_id ?? null) : null,
         type === BLOCK.REPEAT ? (a.repeat_times   ?? null) : null,
         type === BLOCK.REPEAT ? (a.repeat_seconds ?? null) : null]
    );
    if (type === BLOCK.IF) await _insertConditions(tx, routine_cid, order, a.conditions);
    if (notify) await insertNotifyRows(tx, routine_cid, order, a.channels, normalizeAudience(a.audience));
    try {
        await insertArgRows(tx, routine_cid, order, a.args);
    } catch (error) {
        throw new CommandError(ERRORS.INVALID_REQUEST, error.message);
    }
}

/**
 * Write an If step's tests, in the order given. Keyed by the If's
 * execution_order — safe because steps are only ever replaced wholesale, and
 * every such replace deletes routine_condition alongside routine_action.
 */
async function _insertConditions(tx, routine_cid, order, conditions) {
    for (let i = 0; i < (conditions?.length ?? 0); i++) {
        const c = conditions[i];
        await tx.run(
            `INSERT INTO routine_condition
                 (routine_cid, execution_order, seq, test_kind, target_cid,
                  target_type, subsystem_key, comparison_operator,
                  internal_value, threshold_value, member_match, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [routine_cid, order, i + 1, c.test_kind,
             c.target_cid ?? null, c.target_type ?? null, c.subsystem_key ?? null,
             c.comparison_operator ?? 'eq',
             c.internal_value == null ? null : String(c.internal_value),
             c.threshold_value == null || c.threshold_value === '' ? null : String(c.threshold_value),
             // A group checks every member unless told otherwise; a single
             // service has no members to count.
             c.target_type === 'group' || isGroupCidOf(c.target_cid)
                 ? (c.member_match === 'any' ? 'any' : 'every') : null,
             new Date().toISOString()]
        );
    }
}

/**
 * Refuse a step list the engine would refuse to run. Asked before any write,
 * so a malformed list never reaches the table.
 */
function _requireValidBlocks(app, actions) {
    if (actions === undefined) return;
    const why = invalidBlocksReason(actions, repeatLimits(app.config?.routines));
    if (why) throw new CommandError(ERRORS.INVALID_REQUEST, why);
}

/**
 * Refuse a step list whose "?" marks ask for different things. A routine asks
 * one question, so the engine would write the one answer to every marked step —
 * a cooling setpoint's answer into the heating setpoint. See mixedQuestion.
 *
 * On an update, the routines that pass their own "?" down to this one are
 * checked too: they ask whatever this one asks, so changing it can leave one
 * of them asking two things.
 *
 * @param {object[]} actions       - the steps as the client sent them
 * @param {string}   [routine_cid] - the routine being updated; absent on create
 */
async function _requireOneQuestion(app, actions, routine_cid = null) {
    if (actions === undefined) return;
    const steps = actions.map(withAnswerType);

    const called = await _calledQuestions(app, steps);
    const mixed  = mixedQuestion(steps, called);
    if (mixed) {
        throw new CommandError(ERRORS.INVALID_REQUEST,
            `A routine can ask for only one value with "?", but this one asks for ` +
            `${mixed[0].label} and for ${mixed[1].label}. Give one of them a value, ` +
            `or make them two routines.`);
    }
    if (routine_cid) {
        await _requireCallersAgree(app, new Map([[routine_cid, routineQuestion(steps, called)]]), routine_cid);
    }
}

/**
 * What each routine a set of steps passes its "?" down to asks, for questionOf.
 * `changed` holds questions not yet stored — a save in progress — and wins.
 */
async function _calledQuestions(app, steps, changed = new Map()) {
    const called = new Map(changed);
    for (const step of steps) {
        const cid = step.target_routine_cid;
        if (marksAnswer(step) && !called.has(cid)) called.set(cid, (await _storedParamFields(app, cid)).question);
    }
    return called;
}

/**
 * Refuse when a routine passing its "?" down to `routine_cid` would now ask two
 * things. Walked up the chain, because a caller whose question comes from this
 * one changes with it.
 *
 * @param {Map}    changed     - routine_cid → its new question, this save's
 * @param {string} routine_cid - whose callers to check
 * @param {Set}    [seen]      - ends a chain of routines calling each other
 * @param {boolean} [direct]   - false further up the chain, for the wording
 */
async function _requireCallersAgree(app, changed, routine_cid, seen = new Set([routine_cid]), direct = true) {
    const callers = await app.Database.all(
        `SELECT DISTINCT r.routine_cid, r.name
         FROM routine r
         JOIN routine_action ra ON ra.routine_cid = r.routine_cid
         WHERE ra.action_type = 'run_routine' AND ra.answer_type = 'mark'
           AND ra.target_routine_cid = ?`,
        [routine_cid]
    );
    for (const caller of callers) {
        if (seen.has(caller.routine_cid)) continue;
        seen.add(caller.routine_cid);
        const steps  = await loadSteps(app.Database, caller.routine_cid);
        const called = await _calledQuestions(app, steps, changed);
        const mixed  = mixedQuestion(steps, called);
        if (mixed) {
            throw new CommandError(ERRORS.INVALID_REQUEST,
                `"${caller.name}" passes its "?" ${direct ? 'to this routine' : 'down to this one through another routine'}, ` +
                `so it would then ask for ` +
                `${mixed[0].label} and for ${mixed[1].label}. A routine can ask for only ` +
                `one value with "?".`);
        }
        changed.set(caller.routine_cid, routineQuestion(steps, called));
        await _requireCallersAgree(app, changed, caller.routine_cid, seen, false);
    }
}

/**
 * Whether the STORED routine asks for a value.
 *
 * Read back from the database rather than from the actions the caller just
 * sent, for the same reason the derived name is: what matters is what landed.
 *
 * It rides home on the create/update response because the editor upserts the
 * saved routine straight into the client's shared list, and a field the client
 * cannot compute is a field it will be missing until the next full refetch.
 * That gap is invisible — a newly created "Cool To ?" simply never offers its
 * value input, and starts working later for no apparent reason.
 */
async function _storedParamFields(app, routine_cid) {
    return await _paramFields(app, await loadSteps(app.Database, routine_cid));
}

/**
 * Everything a surface needs to know about a routine's question, stamped
 * together so none of them can be shipped without the others.
 *
 * ★★ ONE WALK DECIDES ALL THREE. is_parameterized, param_type and param_options
 * used to be answered by three separate scans with three different orders, and
 * _buildRoutineParam had a fourth — so a routine marking a command ARGUMENT on
 * one line and a mode on a later one was described from the argument and typed
 * from the mode, and every run list then printed the answer as blank. See
 * markedAction for the whole account; the point here is that all of them now
 * read the same resolved slot and cannot disagree.
 *
 * ★ THE FULL DESCRIPTOR IS DELIBERATELY NOT BUILT HERE. That costs a query and
 * a pile of dictionary work per routine and is fetched only when a routine is
 * actually picked (ROUTINE_GET_PARAM). These fields ride on the LIST because
 * the labels need them: a routine answered at 21.67 is shown as "Cool To
 * ?=71 °F" to a caller who thinks in Fahrenheit, and a mode answer is a cid
 * with no name in it at all.
 *
 * param_type is the KIND of value; param_options is the key an answer that
 * names a RECORD is read back through. Only the mode question has one — a
 * setpoint's answer is a number and reads as itself, and a command's answer is
 * an identifier the CLIENT translates (see _describeCommandChoice).
 *
 * question is WHAT is asked ({key, label, kind}, shared questionOf) — the
 * editor reads it to keep a second "?" from asking something else, and a
 * routine passing its "?" down asks its callee's.
 *
 * A group target has no cluster in its cid, so _attrType answers null there and
 * the value prints as stored. Same limit _describeAttrParam already has.
 */
async function _paramFields(app, actions, ctx = {}, seen = new Set()) {
    const marked = markedAction(actions);
    if (!marked) return { is_parameterized: false, param_type: null, param_options: null, question: null };

    // A Run Routine step handing its "?" down asks what the called routine
    // asks, typed the same. `seen` ends a chain of routines calling each other.
    if (marked.slot === 'answer') {
        const called = marked.action.target_routine_cid;
        if (seen.has(called)) return { is_parameterized: true, param_type: null, param_options: null, question: null };
        seen.add(called);
        const inner = await _paramFields(app, await loadSteps(app.Database, called), ctx, seen);
        return { ...inner, is_parameterized: true };
    }

    if (marked.slot === 'target') {
        // ⚠ ONE READ PER REQUEST, NOT PER ROUTINE. The list handler builds these
        // fields for every routine it returns and the answer key is identical
        // for all of them. Same shape, same reason, as unavailableCids' ctx.
        ctx.modes ??= await app.Mode?.getAllModes() ?? [];
        return {
            is_parameterized: true,
            param_type:       'mode',
            param_options:    ctx.modes.map(m => ({ value: m.mode_cid, label: m.name })),
            question:         questionOf(marked.action),
        };
    }

    // A marked COMMAND has no type to declare — the client names it. A marked
    // argument has one only on a write_attribute row, which _attrType itself
    // is the judge of, so it needs no second test out here.
    return {
        is_parameterized: true,
        param_type:       marked.slot === 'args' ? _attrType(app, marked.action) : null,
        param_options:    null,
        question:         questionOf(marked.action),
    };
}

/**
 * The declared type of the attribute one write_attribute row writes to.
 *
 * ⚠ THE VALUE ALONE DOES NOT SAY WHAT IT IS. A stored 21.67 is a °C setpoint and
 * a stored 50 is a plain integer, and the difference decides whether a client
 * may print the number it was handed. Stamped onto every action row that has one
 * so a summary line can say "Set Occupied Cooling Setpoint (71 °F)" rather than
 * the sixteen-digit float the conversion actually leaves behind.
 */
function _attrType(app, action) {
    if (action?.action_type !== 'write_attribute') return null;

    const { protocol, cluster_id } = parseId(action.target_cid ?? '');
    const attribute_id = action.attribute_id ?? null;
    if (attribute_id == null) return null;

    return app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id]?.type ?? null;
}

/**
 * The declared types of the ARGUMENTS one command action stored, keyed by name.
 *
 * ⚠ THE SAME PROBLEM attr_type EXISTS FOR, one action type over. A stored 137
 * is a raw LevelControl level and a stored 285 is mireds; both print as
 * themselves, and the routine list would read "Level: 137" beside an editor
 * that says 54%. The client cannot work it out — the unit is a property of the
 * ARGUMENT, and the argument's descriptor is fetched only when a step is opened.
 *
 * ★ ONLY THE SCALED ONES ARE STAMPED. An integer that is already in the unit it
 * reads in needs nothing said about it, so only the two types that are not
 * (_SCALED_ARG_TYPES) are named, and the map is empty for every other action —
 * which is most of them.
 *
 * Read from the in-memory dictionaries: the action's own command's arguments
 * (Dictionaries.commandArgs), found by the command's name on its cluster.
 */
const _SCALED_ARG_TYPES = new Set(['level', 'color_temp']);

function _paramTypes(app, actions) {
    const Dict = app.Dictionaries;
    for (const action of actions || []) {
        if (action?.action_type !== 'command' || !action.command) continue;
        const { protocol, cluster_id } = parseId(action.target_cid ?? '');
        if (cluster_id == null) continue;
        const Cmd_ = Object.values(Dict?.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {})
            .find(c => c.name === action.command);
        if (!Cmd_) continue;
        const Args_ = action.args ?? {};

        const Types_ = {};
        for (const Arg_ of Dict.commandArgs(protocol, cluster_id, Cmd_.command_id)) {
            if (Arg_.name in Args_ && _SCALED_ARG_TYPES.has(Arg_.type)) Types_[Arg_.name] = Arg_.type;
        }
        if (Object.keys(Types_).length > 0) action.param_types = Types_;
    }
}

/**
 * Name the reading each of an If's device tests checks ("Contact State"), so
 * the editor can say the test as a sentence. The client has no attribute
 * dictionary, and a test shown as a cid is a test nobody audits.
 */
function _stampConditionNames(app, actions) {
    for (const action of actions || []) {
        for (const c of action.conditions || []) {
            if (c.test_kind !== 'attribute' || !c.target_cid) continue;
            // A calculated attribute is named for itself ("Dew point gap").
            const Calc_ = app.Calc?.CALCS?.[c.target_cid];
            if (Calc_) { c.attribute_name = Calc_.name; continue; }
            let cluster_cid, attribute_id;
            if (c.target_type === 'group') {
                const split = splitAttrSuffix(c.target_cid);
                cluster_cid  = app.Group?.getGroup(split.cid)?.members?.[0] ?? null;
                attribute_id = split.attribute_id;
            } else {
                ({ cluster_cid, attribute_id } = parseId(c.target_cid));
            }
            if (!cluster_cid) continue;
            const { protocol, cluster_id } = parseId(cluster_cid);
            c.attribute_name = app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id]?.name ?? null;
        }
    }
}

/** Stamp every row of a loaded routine with what its value IS. */
async function _stampActionTypes(app, actions) {
    for (const action of actions || []) action.attr_type = _attrType(app, action);
    _paramTypes(app, actions);
    return actions;
}

/**
 * Refuse to run a parameterized routine that was given no value.
 *
 * Without this the bind pass skips every marked action and the run "succeeds"
 * having done nothing — the caller is told the routine ran and the device never
 * moved. A run that cannot do its job should say so, not report a quiet
 * no-op. (The engine's skip stays as the last line of defence; this is the one
 * that produces an error a person can read.)
 */
async function _requireParamValue(app, params) {
    if (params.value !== undefined) return;

    if (hasParam(await loadSteps(app.Database, params.routine_cid))) {
        throw new CommandError(ERRORS.MISSING_PARAMS,
            'This routine asks for a value — supply one to run it');
    }
}

export function routineHandlers(app) {

    // ── The one routine projection ───────────────────────────────────────────
    //
    // ROUTINE_GET and ROUTINE_GET_ALL had written this out twice and had already
    // drifted the same way the watch pair did: the list set
    // `needs_home_location` and the detail did not, so a routine gated on an
    // Allow anchored to a sun event with no home location — which never runs,
    // because failing to place the gate CLOSES it — graded itself healthy
    // wherever the detail projection reached.
    //
    // ★ Asking Sun costs nothing when the location IS configured
    // (routinesNeedingLocation short-circuits to an empty set before any query),
    // and the field has exactly one reader, shared/Broken.js. There was never a
    // reason for the two projections to disagree about it.
    //
    // `ctx` is the same optional bulk-prefetch shape unavailableCids takes: the
    // list builds it once, a single-routine read passes nothing and pays two
    // narrow queries instead of two full-table ones.
    async function enrichRoutine(routine, ctx = null) {
        const needLocation = ctx?.needLocation ?? (await app.Sun?.routinesNeedingLocation()) ?? new Set();
        routine.needs_home_location = needLocation.has(routine.routine_cid) ? 1 : 0;

        routine.actions = await loadSteps(app.Database, routine.routine_cid);
        _stampConditionNames(app, routine.actions);
        await _stampActionTypes(app, routine.actions);
        // An If's device tests count: a routine that cannot see the door it
        // checks is as impaired as one that cannot reach the lock it turns.
        routine.unavailable_cids = await unavailableCids(app, [
            ...routine.actions.map(a => a.target_cid),
            ...routine.actions.flatMap(a => (a.conditions || [])
                .filter(c => c.test_kind === 'attribute' || c.test_kind === 'online')
                .map(c => baseCid(c.target_cid))),
        ], ctx?.unavailable ?? null);
        // Which server setting, if any, leaves one of this routine's
        // announcements reaching nobody. Same contract as needs_home_location
        // above — server-decided, one reader (shared/Broken.js), and computed by
        // the SAME function the Monitor's inventory uses, which is the whole
        // point of the note at the top of this block.
        routine.notify_gap = notifyGap(app, routine.actions);
        // A Repeat saved under a limit since lowered. It runs, capped — see
        // shared/RoutineBlocks.js — and Broken.js reports it until edited.
        routine.repeat_over_limit = repeatsOverLimit(routine.actions, repeatLimits(app.config?.routines)) ? 1 : 0;

        // Enough for a picker to show the "?" and know it must ask. The
        // descriptor behind it costs dictionary lookups per routine and is
        // fetched only when one is actually picked.
        Object.assign(routine, await _paramFields(app, routine.actions, ctx?.param ?? undefined));
        // A Run Routine step's answer rides as a plain value; how it is stored
        // is the server's business (answerFields reads it back on save).
        for (const action of routine.actions) {
            action.answer = answerOf(action);
            delete action.answer_type;
        }
        return routine;
    }

    // The facts that are the same for every routine in a list, read once.
    // `param` is _paramFields' own scratch cache (today the mode answer key).
    // Skipped entirely by the single-routine path — buildUnavailableContext reads
    // two whole tables, which is the cheap answer for many routines and the
    // expensive one for exactly one.
    async function routineListContext() {
        return {
            needLocation: (await app.Sun?.routinesNeedingLocation()) ?? new Set(),
            unavailable:  await buildUnavailableContext(app),
            param:        {},
        };
    }

    // Named, because `duplicate` below is create fed by get — the two handlers
    // that already know what a routine is made of.
    // What a routine step can do to ONE service: its commands and its
    // writable attributes. `Keep_` exempts the one command or attribute a
    // stored row already holds (see ROUTINE_GET_ENDPOINT_ACTIONS).
    async function serviceActions(endpoint_cid, { keep_command = null, keep_attribute_id = null } = {}) {
        const { protocol }     = parseId(endpoint_cid);
        const clusterDict      = app.Dictionaries?.CLUSTER_DICT;

        const epClusters = app.DeviceService.getClustersByEndpoint(endpoint_cid);

        if (epClusters.length === 0) return [];

        // ── Command entries ───────────────────────────────────────────────
        const commandActions = [];
        for (const cl of epClusters) {
            const clusterEntry = clusterDict?.[protocol]?.[cl.cluster_id];
            const cluster_name    = clusterEntry?.name ?? null;
            const dictCmds        = app.DeviceService.eligibleCommands(cl.cluster_cid);
            // Which of this cluster's commands a CALLER may be asked to name —
            // the option list a "?" in the command slot will offer, from the
            // same rule that builds it (askableChoice).
            const Choices_ = new Set((await askableChoice(app, cl.cluster_cid))?.commands ?? []);
            for (const cmd of dictCmds) {
                if (cmd.suppress_routine && cmd.name !== keep_command) continue;
                commandActions.push({
                    kind:        'command',
                    cluster_cid: cl.cluster_cid,
                    cluster_name,
                    command_id:  cmd.command_id,
                    action_name: cmd.name,
                    description: cmd.description ?? null,
                    // A one-tap command (On/Off/Toggle) or one that needs a
                    // value (MoveToLevel) — Dictionaries.commandHasArgs.
                    has_args:    app.Dictionaries.commandHasArgs(protocol, cl.cluster_id, cmd.command_id),
                    // ★ MAY THIS COMMAND BE A CALLER'S ANSWER — the one
                    // question the editor asks of it, so it is the one this
                    // field states. It shipped as `state_value` and was read
                    // as "not null", which is a NEARBY fact and not this one:
                    // Toggle is a legal answer that reaches no fixed state, so
                    // a plug's "?" could only be answered On or Off while its
                    // own picklist offered Toggle as well.
                    is_askable:  Choices_.has(cmd.name),
                });
            }
        }

        // ── Attribute entries ─────────────────────────────────────────────
        const Ep = app.DeviceService.getEndpoint(endpoint_cid);

        const attrActions = [];
        if (Ep) {
            const { endpoint_type_id } = Ep;

            const { cluster_ids, supportedAttrs } = clusterSupport(epClusters);

            const rows = _resolveEndpointAttrRows(app, {
                endpoint_type_id, protocol, cluster_ids, kind: 'routine', supportedAttrs,
                keep_attribute_id,
            });

            for (const attr of _groupAttrValueOptions(rows)) {
                const cluster_cid = buildId(endpoint_cid, attr.cluster_id);
                // The same values the service page offers for this device —
                // one rule, in DeviceService.allowedAttrValues.
                const value_options = _gateValueOptions(app, cluster_cid,
                    attr.attribute_id, attr.value_options);
                attrActions.push({
                    kind:           'attribute',
                    cluster_cid,
                    cluster_name:   attr.cluster_name,
                    attribute_id:   attr.attribute_id,
                    action_name:    attr.attribute_name,
                    value_category: value_options.length > 0 ? 'discrete' : 'numeric',
                    value_options,
                    // ⚠ NEEDED TO WRITE THE VALUE, not just to show it. A
                    // temperature is typed in the user's unit and stored in
                    // the system's, and 'numeric' alone cannot tell the
                    // editor that a conversion stands between the two.
                    type:           attr.attribute_type ?? null,
                });
            }
        }

        return [...commandActions, ...attrActions];
    }

    // What a routine step can do to a KIT: every member's actions. ★ Each keeps
    // its MEMBER's cluster cid (§5.5, option A) — the step acts on the member,
    // so it survives the member leaving the kit. Two members offering the same
    // action (two lamps' On) carry their own service names, as a kit's card
    // shows duplicate controls under each member's name; and each action is
    // worded by its OWN member's type (an annunciator says Start where a lamp
    // says On), which the kit's type cannot answer for.
    //
    // ★ A kit that can be OPERATED (an opener and a door) offers the door's two
    // states instead of the opener's Toggle, aimed at the KIT: a blind Toggle
    // in a routine opens a door that is already closed (Kit.operateTo). The
    // Toggle stays only for a step that already holds it, so it reopens.
    async function kitActions(kit_cid, Keep_) {
        const Op_ = await app.Kit.operable(kit_cid);
        const parts = [];
        for (const member_cid of app.Kit.getKit(kit_cid).members ?? []) {
            const { protocol } = parseId(member_cid);
            const type_id = app.DeviceService.getEndpoint(member_cid)?.endpoint_type_id;
            const actions = (await serviceActions(member_cid, Keep_)).filter(a =>
                !(Op_ && a.cluster_cid === Op_.press_cid && a.action_name !== Keep_.keep_command));
            parts.push({
                member_cid,
                endpoint_type_name: app.Dictionaries?.ENDPOINT_TYPE_DICT?.[protocol]?.[type_id]?.name ?? null,
                actions,
            });
        }
        const owners = new Map();   // "kind|name" → how many members offer it
        for (const { actions } of parts) {
            for (const key of new Set(actions.map(a => `${a.kind}|${a.action_name}`))) {
                owners.set(key, (owners.get(key) ?? 0) + 1);
            }
        }
        const Choices_ = new Set((await askableChoice(app, kit_cid))?.commands ?? []);
        const out = (Op_?.states ?? []).map(state => ({
            kind:               'command',
            cluster_cid:        kit_cid,
            command_id:         null,
            action_name:        state,
            description:        null,
            has_args:           false,
            is_askable:         Choices_.has(state),
            endpoint_type_name: app.Kit.typeOf(kit_cid)?.name ?? null,
        }));
        for (const { member_cid, endpoint_type_name, actions } of parts) {
            const shared = actions.some(a => owners.get(`${a.kind}|${a.action_name}`) > 1);
            const member_name = shared ? await kitMemberName(app, member_cid) : null;
            for (const a of actions) {
                out.push({ ...a, endpoint_type_name,
                    ...(owners.get(`${a.kind}|${a.action_name}`) > 1 ? { member_name } : {}) });
            }
        }
        return out;
    }

    const handlers = {

        // ----------------------------------------------------------------
        // Queries
        // ----------------------------------------------------------------

        [COMMANDS.ROUTINE_GET_ALL]: async (_params, _user) => {
            // Sorted on the name WITHOUT its auto marker: the marker sorts ahead
            // of every letter, so ordering on the raw column would clump every
            // auto-named routine at the top. The marker labels, it does not rank.
            // Bound rather than embedded so the character lives in exactly one
            // place (shared/Utils.js) — changing it must not need a sweep of SQL.
            const routines = await app.Database.all(
                `SELECT * FROM routine ORDER BY LTRIM(name, ?)`,
                [AUTO_NAME_PREFIX]
            );

            const ctx = await routineListContext();
            for (const routine of routines) await enrichRoutine(routine, ctx);

            return { routines };
        },

        [COMMANDS.ROUTINE_GET]: async (params, user) => {
            requireParams(params, ['routine_cid']);

            const routine = await app.Database.get(
                `SELECT * FROM routine WHERE routine_cid = ?`,
                [params.routine_cid]
            );

            if (!routine) {
                throw new CommandError(ERRORS.NOT_FOUND, `Routine not found: ${params.routine_cid}`);
            }

            await enrichRoutine(routine);

            // ⚠ THE ONE FIELD THE DETAIL ADDS, AND DELIBERATELY NOT SYMMETRIC.
            // Every row, held ones included, each with its switch — the same
            // shape (and the same reason) as a watch's schedule_allow_modifier.
            // Project a bare cid list and the editor cannot tell a held gate
            // from a live one, so its next save resurrects it.
            //
            // It stays detail-only because nothing on the list side reads it and
            // supplying it there would cost one query PER ROUTINE — an N+1 buying
            // a field no card renders. That is the opposite call from
            // needs_home_location above, and for the opposite reason: that one
            // has a reader (shared/Broken.js) and costs nothing.
            routine.schedule_allow_modifier = (await app.Database.all(
                `SELECT ref_cid, enabled FROM routine_mod
                  WHERE routine_cid = ? AND modifier = 'schedule_allow'
                  ORDER BY ref_cid`,
                [params.routine_cid]
            )).map(row => ({ schedule_allow_cid: row.ref_cid, enabled: enabledFlag(row.enabled) }));

            // In flight right now, and what it is doing — the page's Stop.
            routine.running = await app.Routine.runningOf(params.routine_cid);

            return { routine };
        },

        // The value input for this routine's "?" — a picklist, a text field, or
        // a number with the bounds and unit the device reports. Returns
        // { param: null } for an ordinary routine, so a caller can ask without
        // first knowing the answer.
        [COMMANDS.ROUTINE_GET_PARAM]: async (params, _user) => {
            requireParams(params, ['routine_cid']);
            return { param: await _buildRoutineParam(app, params.routine_cid) };
        },

        // Everything that runs this routine — the watches that fire it, the
        // modes that run it on select/deselect, and the routines that call it as
        // a step. One question, so one command: the editor's "Run by" list shows
        // all three, and only the watch half is authored there.
        [COMMANDS.ROUTINE_GET_INVOKERS]: async (params, user) => {
            requireParams(params, ['routine_cid']);
            return {
                ...await invokersOfRoutine(app, params.routine_cid),
                run_by_mode_switch: await _runByModeSwitch(app, params.routine_cid),
            };
        },

        // Returns a unified flat list of commands and writable attributes for an endpoint.
        // Both are tagged with a kind field ('command' | 'attribute') so the client can
        // branch internally without exposing the distinction to the user.
        [COMMANDS.ROUTINE_GET_ENDPOINT_ACTIONS]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);

            // ⚠⚠ WHAT MAY BE ADDED IS NOT WHAT IS SET, and a picklist that
            // confuses the two does not decline a choice — it unmakes one. An
            // action already pointing at a suppressed command or attribute is
            // missing from this list, so the editor cannot match it, never loads
            // its argument schema, and the next Save writes the row back with
            // its params gone: a brightness or a setpoint deleted by opening an
            // unrelated step of the same routine.
            //
            // So ONE command and ONE attribute may be exempted, and only when
            // the caller names the one its own row already holds. Adding is
            // still filtered; nothing else is offered that was not before.
            // pickableRoutines states the identical rule for system routines —
            // this is the same rule reaching the other picklist.
            const { endpoint_cid, keep_command = null, keep_attribute_id = null } = params;
            const Keep_   = { keep_command, keep_attribute_id };
            // A KIT is a service everywhere a service is (Ranges_Design §5.5).
            const actions = app.Kit?.getKit(endpoint_cid)
                ? await kitActions(endpoint_cid, Keep_)
                : await serviceActions(endpoint_cid, Keep_);
            return { actions: actions.sort((a, b) => (a.action_name ?? '').localeCompare(b.action_name ?? '')) };
        },

        // Returns the intersection of actionable commands and writable attributes
        // across all members of a group. Only actions supported by every member
        // are returned, so the routine can safely target the whole group.
        //
        // Response shape matches ROUTINE_GET_ENDPOINT_ACTIONS so the client
        // can use the same rendering path — with TWO EXCEPTIONS a reader has to
        // know about, because both are absent rather than false:
        //
        // ⚠ NO `has_args`, so a reader testing it falsy concludes every command
        // here is one-tap. `Play` on the annunciator group needs a sound, a
        // volume and a repeat. Anything offering these as one-tap rows must add
        // the field first (the endpoint handler's arg query, keyed WITH the
        // protocol — a group spans protocols, so cluster+command alone would let
        // one protocol's arg rows answer for another's same-numbered command).
        //
        // ⚠ NO `is_askable`: a group is never asked. Not an oversight —
        // askableChoice answers only a cluster or an operable kit and returns
        // null for a group, so a "?" on a group target would be undescribable:
        // is_parameterized true, descriptor null, and a question in the run list
        // with nothing to answer it.
        [COMMANDS.ROUTINE_GET_GROUP_ACTIONS]: async (params, user) => {
            requireParams(params, ['cluster_group_cid']);

            // Same exemption as ROUTINE_GET_ENDPOINT_ACTIONS, and a group needs
            // it for the same reason: a group action is stored and restored
            // exactly like an endpoint's. ★ IT SURVIVES THE INTERSECTION BELOW
            // ON ITS OWN — the kept name is added to EVERY member's set, so a
            // command every member still accepts stays in, and one that only
            // some accept drops out. Which is the correct answer either way.
            const { keep_command = null, keep_attribute_id = null } = params;

            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group) throw new CommandError(ERRORS.NOT_FOUND, `Group not found: ${params.cluster_group_cid}`);
            if (group.members.length === 0) return { actions: [] };

            const memberSet    = new Set(group.members);
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const allClusters  = app.DeviceService.getAllClusters();

            // Collect the unique endpoint_cids across all members so we can
            // load actions per endpoint, then filter to group members only.
            const uniqueEpCids = [...new Set(
                group.members.map(cid => parseId(cid).endpoint_cid)
            )];

            // ── Build per-member action sets ──────────────────────────────────
            // For each member, collect the set of (action_name) strings it supports.
            // We intersect these at the end to find universally-supported actions.

            // memberActionNames[cluster_cid] = Set of action_names
            const memberActionNames = new Map();

            // Also keep the full action objects from the first member we encounter
            // for each action_name — used to build the final response.
            const actionByName = new Map();

            for (const ep_cid of uniqueEpCids) {
                const { protocol } = parseId(ep_cid);
                const epClusters   = Object.values(allClusters)
                    .filter(cl => cl.cluster_cid.startsWith(ep_cid + '.') && memberSet.has(cl.cluster_cid));

                for (const cl of epClusters) {
                    const names = new Set();

                    // Commands
                    const clusterEntry    = clusterDict?.[protocol]?.[cl.cluster_id];
                    const cluster_name    = clusterEntry?.name ?? null;
                    // Per MEMBER, so the intersection below is over what each
                    // device actually accepts rather than what their shared type
                    // declares — two bulbs of one type can differ.
                    const dictCmds        = app.DeviceService.eligibleCommands(cl.cluster_cid);
                    for (const cmd of dictCmds) {
                        if (cmd.suppress_routine && cmd.name !== keep_command) continue;
                        names.add(cmd.name);
                        if (!actionByName.has(cmd.name)) {
                            actionByName.set(cmd.name, {
                                kind:        'command',
                                cluster_cid: cl.cluster_cid,
                                cluster_name,
                                command_id:  cmd.command_id,
                                action_name: cmd.name,
                                description: cmd.description ?? null,
                            });
                        }
                    }

                    // Writable attributes — endpoint type from the in-memory index
                    const Ep = app.DeviceService.getEndpoint(ep_cid);
                    if (Ep) {
                        const supportedAttrs = new Set(cl.getAttributeIds().map(id => `${cl.cluster_id}.${id}`));
                        const rows = _resolveEndpointAttrRows(app, {
                            endpoint_type_id: Ep.endpoint_type_id, protocol,
                            cluster_ids: [cl.cluster_id], kind: 'routine', supportedAttrs,
                            keep_attribute_id,
                        });

                        for (const attr of _groupAttrValueOptions(rows)) {
                            const actionName = attr.attribute_name;
                            names.add(actionName);
                            if (!actionByName.has(actionName)) {
                                // ⚠ GATED AGAINST THIS MEMBER, and the value list
                                // is this member's — the intersection below is
                                // over action NAMES only, as it always has been.
                                // Two members whose gates differ is a narrower
                                // question than this handler has ever answered.
                                const value_options = _gateValueOptions(app, cl.cluster_cid,
                                    attr.attribute_id, attr.value_options);
                                actionByName.set(actionName, {
                                    kind:           'attribute',
                                    cluster_cid:    buildId(ep_cid, attr.cluster_id),
                                    cluster_name:   attr.cluster_name,
                                    attribute_id:   attr.attribute_id,
                                    action_name:    actionName,
                                    value_category: value_options.length > 0 ? 'discrete' : 'numeric',
                                    value_options,
                                    type:           attr.attribute_type ?? null,
                                });
                            }
                        }
                    }

                    memberActionNames.set(cl.cluster_cid, names);
                }
            }

            // ── Intersect across all members ──────────────────────────────────
            // Start with all action names from the first member, then remove any
            // name not supported by every subsequent member.
            let intersection = null;
            for (const names of memberActionNames.values()) {
                if (intersection === null) {
                    intersection = new Set(names);
                } else {
                    for (const name of intersection) {
                        if (!names.has(name)) intersection.delete(name);
                    }
                }
            }

            if (!intersection || intersection.size === 0) return { actions: [] };

            const actions = [...intersection]
                .map(name => actionByName.get(name))
                .filter(Boolean)
                .sort((a, b) => (a.action_name ?? '').localeCompare(b.action_name ?? ''));

            return { actions };
        },

        // ----------------------------------------------------------------
        // CRUD
        // ----------------------------------------------------------------

        // Create a routine. Optional actions array saved in the same transaction.
        [COMMANDS.ROUTINE_CREATE]: async (params, user) => {
            // No required name: an absent, blank or marked name means the
            // server derives it (shared/Utils.js AUTO_NAME_PREFIX).

            _requireValidBlocks(app, params.actions);
            await _requireOneQuestion(app, params.actions);

            const routine_cid = buildCid(ENTITY.ROUTINE);
            const now         = new Date().toISOString();

            await app.Database.transaction(async (tx) => {
                // A marked or blank field is stored as a bare marker and filled
                // in by AutoName after the transaction commits — the actions it
                // derives from are written below, so there is nothing to read
                // from yet.
                // ⚠ 6 columns, 5 placeholders, 5 params (enabled is the literal
                // 1). Counted deliberately — node:sqlite binds a MISSING param
                // as NULL silently.
                //
                // ⚠ NO message_template. A routine holds no sentence: the Tell
                // Someone step that says something carries its own (migration
                // 2039, column dropped by 2041). A routine-level one meant the
                // step could not show what it said, and a routine could say only
                // one thing however many times it spoke.
                await tx.run(
                    `INSERT INTO routine (routine_cid, name, description, icon,
                                          enabled, created_at)
                     VALUES (?, ?, ?, ?, 1, ?)`,
                    [routine_cid,
                     AutoName.pending(params.name),
                     AutoName.pending(params.description, 'description'),
                     params.icon || null,
                     now]
                );
                for (let i = 0; i < (params.actions?.length ?? 0); i++) {
                    const a = params.actions[i];
                    await _insertAction(tx, routine_cid, i + 1, a, await _danglingFields(app, a));
                }
                // A routine created WITH its Allow already chosen. No system-key
                // guard here and none needed: system routines are minted by
                // migrations, never by this command.
                await _replaceAllowMods(tx, routine_cid, params.schedule_allow_cids);
            });

            // Now the actions exist, so an auto field can describe them. The
            // derived text comes back so the client shows what was stored
            // rather than guessing at it.
            const text = await app.AutoName.refresh(ENTITY.ROUTINE, routine_cid);

            return { routine_cid, ...text, ...(await _storedParamFields(app, routine_cid)) };
        },

        // Update routine. If actions is provided, existing actions are replaced entirely.
        [COMMANDS.ROUTINE_UPDATE]: async (params, user) => {
            requireParams(params, ['routine_cid']);

            // Disabling a system routine is deleting it slowly — the key still
            // resolves, executeRoutine skips it, and nothing says the house has
            // stopped reporting the thing. Only the `enabled` field is guarded:
            // a system routine's name, message and actions all stay editable,
            // which is the point of it being a routine at all.
            if (params.enabled !== undefined && !params.enabled) {
                await _refuseSystemRoutine(app, params.routine_cid, 'switched off');
            }

            // ★ REFUSED SO THE TABLE CANNOT HOLD A GATE THAT DOES NOTHING.
            // executeRoutine skips the Allow check for a system routine outright
            // — that is the rule, and it is where the rule has to be, because a
            // row stored before this guard existed still has to be harmless. But
            // a stored row nothing reads is a lie a future reader will believe,
            // and the honest answer to "why is this schedule ignored?" is that
            // it was never accepted. Same reasoning as the `enabled` guard above:
            // an Allow narrow enough is a system routine switched off.
            if (params.schedule_allow_cids !== undefined && params.schedule_allow_cids.length) {
                await _refuseSystemRoutine(app, params.routine_cid, 'given an Allow schedule');
            }

            _requireValidBlocks(app, params.actions);
            await _requireOneQuestion(app, params.actions, params.routine_cid);

            await app.Database.transaction(async (tx) => {
                // A field the caller left out keeps whatever it has — including
                // its marker if it was auto. One the caller sent is normalized
                // to a bare marker when marked or blank, then derived below.
                const existing = await tx.get(
                    `SELECT name, description, icon FROM routine WHERE routine_cid = ?`,
                    [params.routine_cid]
                );
                // ⚠ 5 placeholders, 5 params. node:sqlite binds a MISSING param
                // as NULL silently, so the count is stated rather than trusted.
                //
                // A field the caller LEFT OUT keeps whatever it has, matching
                // name/description above.
                //
                // ⚠ message_template IS GONE, and refusing it here is the point
                // rather than a consequence. 2039 blanked the column and left it
                // writable, which is a trap: anything that wrote one would have
                // resurrected the old behaviour — including executeRoutine
                // overwriting context.message, the bug that had System Fault
                // report its own NAME instead of the fault text. 2041 drops it.
                await tx.run(
                    `UPDATE routine
                     SET name = ?, description = ?, icon = ?, enabled = ?
                     WHERE routine_cid = ?`,
                    [
                        params.name !== undefined
                            ? AutoName.pending(params.name)
                            : AutoName.pending(existing?.name),
                        params.description !== undefined
                            ? AutoName.pending(params.description, 'description')
                            : existing?.description ?? null,
                        // An icon the caller left out keeps whatever it has;
                        // one sent as null or '' clears it back to the default
                        // glyph, which is how the picker says "Default".
                        params.icon !== undefined
                            ? (params.icon || null)
                            : existing?.icon ?? null,
                        params.enabled !== undefined ? enabledFlag(params.enabled) : 1,
                        params.routine_cid
                    ]
                );

                await _replaceAllowMods(tx, params.routine_cid, params.schedule_allow_cids);

                if (params.actions !== undefined) {
                    await deleteSteps(tx, params.routine_cid);
                    for (let i = 0; i < params.actions.length; i++) {
                        const a = params.actions[i];
                        // Re-derived, not carried over: this DELETE + INSERT is
                        // precisely where the old flag used to be lost.
                        const dangling = await _danglingFields(app, a);
                        await _insertAction(tx, params.routine_cid, i + 1, a, dangling);
                    }
                }
            });

            // Actions may have been replaced wholesale above, so re-derive from
            // what is now stored rather than from what the caller sent.
            const text = await app.AutoName.refresh(ENTITY.ROUTINE, params.routine_cid);

            return {
                routine_cid: params.routine_cid, ...text,
                ...(await _storedParamFields(app, params.routine_cid)),
            };
        },

        [COMMANDS.ROUTINE_DELETE]: async (params, user) => {
            requireParams(params, ['routine_cid']);

            // ★★ A SYSTEM ROUTINE CANNOT BE DELETED (migration 2036). It is not
            // reached by a watch or a schedule — HealthMonitor, SyncService and
            // the fault handler name a system_key, and fireSystem looks it up.
            // Delete "Device Offline" and the house stops mentioning that a
            // device went offline, with nothing anywhere saying why. There is no
            // dangling flag for a missing key, because the reference is a string
            // in code rather than a cid in a column.
            //
            // The lever that matters is untouched: every action on a system
            // routine stays individually switchable, so "stop emailing me about
            // the border router" is still one tap, while "stop noticing the
            // border router is down" stays impossible. Same rule the alert path
            // carried, and the same reason.
            await _refuseSystemRoutine(app, params.routine_cid, 'deleted');

            const force = params.force ?? true;

            if (!force) {
                // Every kind of caller, from the one place that knows them all.
                // Each list is a set of steps this delete leaves dangling, so
                // any of them being non-empty is a reason to ask first.
                const invokers = await invokersOfRoutine(app, params.routine_cid);

                return {
                    confirm_required: Object.values(invokers).some(list => list.length > 0),
                    ...invokers,
                };
            }

            await app.RemovedNames.record([params.routine_cid], REMOVED_HOW.DELETED);
            await app.Routine.flagActionsDanglingByRoutine(app.Database, params.routine_cid);
            await deleteSteps(app.Database, params.routine_cid);
            await app.Database.run(`DELETE FROM routine_mod     WHERE routine_cid = ?`, [params.routine_cid]);
            await app.Database.run(`DELETE FROM action          WHERE action_cid = ?`, [params.routine_cid]);
            await app.Database.run(`DELETE FROM routine         WHERE routine_cid = ?`, [params.routine_cid]);

            return { routine_cid: params.routine_cid };
        },

        // ----------------------------------------------------------------
        // Execution
        // ----------------------------------------------------------------

        [COMMANDS.ROUTINE_RUN]: async (params, user, _token, _onProgress, connection) => {
            requireParams(params, ['routine_cid']);
            await _requireParamValue(app, params);

            // ★ The report is the answer. This said 'complete' whatever
            // happened — skipped for an offline device, failed, stopped.
            // `watched`: the person who pressed Run reads this, so a problem
            // tells them here rather than by notice — unless the run outlived
            // their wait for it, or the phone that asked (replyLost).
            const started_at = Date.now();
            const context = {
                ...app.Routine._buildDefaultContext(params.routine_cid),
                report: newRunReport({ watched: true }),
                by:     actingPerson(user),
            };
            const run_report = await app.Routine.executeRoutine(params.routine_cid, context, params.value);
            await app.Notification?.closeRunReport(run_report, {
                source_cid: params.routine_cid, context,
                undelivered: replyLost(connection, started_at) });

            return { routine_cid: params.routine_cid, status: 'complete', run_report };
        },

        // Stop a run that is still going — the chain it is part of, and any
        // mode switch that chain is making. The answer to a run stuck on a step
        // that will never finish, which otherwise holds the routine "already
        // running" until the server restarts. See Routine.stopRoutine.
        [COMMANDS.ROUTINE_STOP]: async (params, user) => {
            requireParams(params, ['routine_cid']);
            const stopped = app.Routine.stopRoutine(params.routine_cid, actingPerson(user)?.name ?? null);
            return { routine_cid: params.routine_cid, stopped };
        },

        [COMMANDS.ROUTINE_TOGGLE]: async (params, user) => {
            requireParams(params, ['routine_cid']);
            const { routine_cid } = params;
            const row = await app.Database.get(
                'SELECT enabled FROM routine WHERE routine_cid=?', [routine_cid]
            );
            if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'Routine not found');
            const enabled = isEnabled(row.enabled) ? 0 : 1;

            // ★ THE GUARD BELONGS TO THE QUESTION, NOT TO ONE COMMAND. It was
            // attached to ROUTINE_UPDATE's `enabled` field alone — and no client
            // control disables a routine that way. Both of them, the editor
            // footer and the card's slide gesture, come through HERE, so a
            // system routine could be switched off by the two affordances the
            // refusal was written for while the guarded path went unused.
            //
            // Disabling a system routine is deleting it slowly: the key still
            // resolves, executeRoutine skips it, and nothing says the house has
            // stopped reporting the thing. Same refusal, same words, now on the
            // path the user actually takes.
            if (!enabled) await _refuseSystemRoutine(app, routine_cid, 'switched off');
            await app.Database.run(
                'UPDATE routine SET enabled=? WHERE routine_cid=?', [enabled, routine_cid]
            );
            return { routine_cid, enabled };
        },

        // ----------------------------------------------------------------
        // Copy
        // ----------------------------------------------------------------

        // ⚠ A COPY IS MADE WHERE THE RECORD LIVES, and this is why. The card
        // used to read the routine back and re-state the create payload field
        // by field — a third statement of what a routine is made of, after the
        // editor's save and create itself, and the only one nothing else
        // exercised. It shipped a copy with NO ALLOW GATE, which is not a
        // slightly-less-configured routine: an Allow is a restriction, so the
        // copy ran at times the original never would, persisted and silent. The
        // icon went the same way on the same line.
        //
        // Here the source of the payload is the projection ROUTINE_GET already
        // maintains, and the writer is ROUTINE_CREATE itself, so a field added
        // to a routine is carried by the copy without anyone remembering it.
        //
        // The NAME comes from the caller: "Copy of {name}" is a translated
        // string and translations live on the client.
        [COMMANDS.ROUTINE_DUPLICATE]: async (params, user) => {
            requireParams(params, ['routine_cid', 'name']);

            const { routine } = await handlers[COMMANDS.ROUTINE_GET](
                { routine_cid: params.routine_cid }, user);

            const { routine_cid } = await handlers[COMMANDS.ROUTINE_CREATE]({
                name:        params.name,
                description: routine.description ?? null,
                icon:        routine.icon ?? null,
                // The rows carry the column names _insertAction reads, which is
                // why there is nothing to map here.
                actions:     routine.actions ?? [],
                // replaceMods takes { cid, enabled }; the projection names the
                // reference after what it points at.
                schedule_allow_cids: (routine.schedule_allow_modifier ?? [])
                    .map(a => ({ cid: a.schedule_allow_cid, enabled: a.enabled })),
            }, user);

            // Answered in the shape the list speaks, so the caller appends the
            // record rather than assembling a second one by hand.
            return await handlers[COMMANDS.ROUTINE_GET]({ routine_cid }, user);
        },

    };

    return handlers;
}
