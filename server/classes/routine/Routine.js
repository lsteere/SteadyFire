// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ROUTINE ENGINE
// ============================================================================
// Owns routine execution — everything that happens AFTER a watch fires.
//
// Responsibilities:
//   - Concurrency guard (prevents the same routine running over itself)
//   - Loading and sequencing actions from the database
//   - Dispatching each action type to its handler
//   - Context threading through the full action chain
//   - Depth-guarded recursion for run_routine actions
//   - Repeat blocks (a count or a duration, capped by config.routines)
//   - dry_run support (validates the full chain without sending commands)
//   - Per-action on_error policy (continue | abort)
//   - Stop with error, and a stopped routine failing its caller's Run Routine step
//   - Template resolution for notification and log messages
//   - Binding the caller's value into a parameterized routine's actions
//
// ★ Parameter binding happens ONCE, here, between loading the action rows and
// dispatching them — never inside a handler. Every handler below therefore
// receives an action whose params are already final and none of them knows that
// parameters exist. Binding per-handler would have spread one idea across six
// methods permanently. See shared/RoutineParam.js for the rule itself.
//
// Call chain:
//   Event → Watch.evaluateWatch() → Routine.executeRoutine()
//   Commands (manual / dry_run)       → Routine.executeRoutine()
//
// Does NOT know about:
//   - How watches are matched or modifiers evaluated (that's Watch)
//   - Protocol wire formats (that's the protocol adapter)
//   - WebSocket clients directly (uses app.broadcastEvent)
// ============================================================================

import { log, buildCid, isEnabled, cidName, scrubCids } from '../../../shared/Utils.js';
import { ENTITY, isGroupCid, isKitCid, TARGET, baseCid, parseId } from '../../../shared/cid.js';
import { matchesCondition } from '../../../shared/Severity.js';
import { BLOCK, STOP_WITH_ERROR, steersFlow, stopMessage, blockStructure, combineAnswers, decidingIndexes,
         repeatSpec, repeatLimits } from '../../../shared/RoutineBlocks.js';
import { subsystemLabel } from '../../../shared/Subsystems.js';
import { ORIGIN, COMMAND_STATUS, EVENT_TYPE, LOG_EVENT, STUCK_MINUTES_DEFAULT, formatDurationWords } from '../../../shared/Shared.js';
import { bindMark, referenceValue, runKey } from '../../../shared/RoutineParam.js';
import { SPEAKER_CHANNELS, usesSpeaker, soundArg, notifyProblem, playArgsOf } from '../../../shared/Notify.js';
import { unavailableChannels } from '../../../shared/ChannelAvailability.js';
import { newRunReport, addProblem, failureFields, throwIfStepFailed, isExpectedOfflineSkip,
         settleGroupResults } from './RunReport.js';

const MAX_DEPTH = 10;

// What an awaited step reads as once its chain has been stopped by hand. Never
// a real result, so it cannot be mistaken for one.
const _STOPPED = Symbol('stopped');


// Steps that wait on another run, which is judged on its own. See reportStuckRuns.
const _WAITS_ON_ANOTHER_RUN = new Set(['run_routine', 'set_mode', 'clear_mode']);

// A subsystem's state in a sentence ("Voice is down").
const _STATE_WORDS = Object.freeze({
    up:             'up',
    degraded:       'degraded',
    down:           'down',
    not_configured: 'not set up',
});

// The tokens an answered If puts on the context for its block, cleared at its
// End and at the start of every routine so a called routine never quotes its
// caller's check.
const _IF_TOKENS = Object.freeze({ if_name: undefined, if_value: undefined, if_count: undefined });

// How an unreadable test reads in a sentence, by readConditionValue's reason.
const _UNKNOWN_WORDS = Object.freeze({
    offline:        'is offline',
    out_of_service: 'is out of service',
    not_reporting:  'is not reporting',
    deleted:        'was deleted',
    no_subsystem:   'is not a subsystem this server has',
    no_switch:      'was not started by a mode change',
});

/**
 * Hang each If row's tests on it, as `conditions`, in their saved order.
 *
 * ★ ONE READER for the engine and the routine projection, so the editor and
 * the run see the same tests. Keyed by execution_order, which is safe only
 * because a routine's steps are always replaced wholesale (migration 3007).
 *
 * @param {object}   db       - Database or a transaction handle
 * @param {string}   routine_cid
 * @param {object[]} actions  - routine_action rows, mutated in place
 */
export async function attachConditions(db, routine_cid, actions) {
    const Ifs_ = (actions || []).filter(a => a.action_type === BLOCK.IF);
    if (Ifs_.length === 0) return actions;

    const rows = await db.all(
        `SELECT * FROM routine_condition WHERE routine_cid = ?
          ORDER BY execution_order, seq`,
        [routine_cid]
    );
    for (const If_ of Ifs_) {
        If_.conditions = rows.filter(row => row.execution_order === If_.execution_order);
    }
    return actions;
}

// Shortest a single pass of a Repeat may occupy. A spin floor, not a pacing
// choice: a body whose steps all fail fast (every target deleted) returns in
// about a millisecond, and without it a 300-second loop would run it hundreds of
// thousands of times, each one logging. A real body's own Waits exceed it.
const MIN_REPEAT_PASS_MS = 50;

export class Routine {
    constructor(app) {
        this.app = app;

        // Tracks executions in flight to prevent re-entrant runs. Catches direct
        // cycles (A → A); indirect cycles (A → B → A) are caught by the depth
        // guard. Keyed by runKey() rather than routine_cid, because the same
        // parameterized routine run at two different values is two different
        // pieces of work — one Do schedule setting 72 at 08:00 and 73 at 11:30
        // would otherwise have one of them silently dropped.
        //
        // run_key -> { routine_cid, report, started_at, action }. A MAP rather
        // than a set so a skipped run can say how long the one already going
        // has been at it and which step it is on, and so stopRoutine can find
        // the chain it belongs to.
        this._runningRoutines = new Map();

        // report -> { signal, resolve }, that chain's Stop. The report IS the chain:
        // one object shared by reference down every Run Routine step, mode
        // switch and "don't wait" line. Weak, so a finished chain is not held.
        this._stops = new WeakMap();
    }

    /** Fetch a routine row by cid — used by the centralized cid name resolver. */
    async getById(routine_cid) {
        return await this.app.Database.get(
            `SELECT routine_cid, name FROM routine WHERE routine_cid = ?`, [routine_cid]
        );
    }

    // ========================================================================
    // EXECUTION ENTRY POINT
    // ========================================================================

    /**
     * Execute a single routine by ID.
     *
     * Context is built by Watch and passed through the entire chain.
     * When called manually (e.g. from Commands), context may be omitted
     * and a default is built here.
     *
     * Guards against:
     *   - Concurrent re-entrant execution of the same routine_cid
     *   - Recursion deeper than MAX_DEPTH levels
     *   - Disabled routines
     *   - Missing routine records
     *
     * @param {string} routine_cid
     * @param {object} [context]        Built by Watch._buildContext(); optional
     *                                  for manual invocation.
     * @param {*}      [param_value]    The value a parameterized routine asked
     *                                  its caller for. undefined for the
     *                                  ordinary case.
     * @returns {Promise<{problems: object[]}>} the RUN REPORT — see RunReport.js
     */
    async executeRoutine(routine_cid, context = null, param_value = undefined) {
        context = context ?? this._buildDefaultContext(routine_cid);
        // The report is created by whoever starts the chain and SHARED down it:
        // every nested context is a spread of this one, so a Run Routine step
        // three levels down writes into the same object the top-level caller
        // returns.
        if (context.report) return await this._runRoutine(routine_cid, context, param_value);

        // ★ HANDED NONE, THIS RUN OWNS ITS REPORT, AND WHOEVER OWNS ONE CLOSES
        // IT. A watch, a schedule, fireSystem: nobody is there to read it, so
        // closing is what turns it into a `run.failed` notice. A caller that
        // hands one in (Run, a mode switch from the app, a Run Routine step)
        // closes it itself, once the whole chain is done.
        const report = newRunReport();
        await this._runRoutine(routine_cid, { ...context, report }, param_value);
        await this.app.Notification?.closeRunReport(report, { source_cid: routine_cid, context });
        return report;
    }

    /** executeRoutine's body, run against a report someone else will close. */
    async _runRoutine(routine_cid, context, param_value) {
        const report = context.report;

        // A stopped chain starts nothing new: the next routine in a mode pass,
        // or a Run Routine step the Stop arrived ahead of.
        if (report.stopped) return report;

        if (context.depth > MAX_DEPTH) {
            log(this.app, 'ERROR', 'Routine',
                `Max recursion depth (${MAX_DEPTH}) exceeded - aborting at ${routine_cid}`);
            await this._reportRoutine(context, routine_cid,
                'did not run — too many routines calling each other');
            return report;
        }

        const run_key = runKey(routine_cid, param_value);
        const Other_  = this._runningRoutines.get(run_key);
        if (Other_) {
            // ★ SAY WHAT THE OTHER RUN IS DOING. "Already running" alone reads
            // the same for a siren two seconds in and a run hung for fifteen
            // hours on a step that will never answer — and only the second one
            // needs the Stop the client offers beside this sentence.
            const doing = await this._runningSaid(Other_);
            log(this.app, 'WARN', 'Routine',
                `${routine_cid} already running (${doing}) — skipping to prevent re-entrant execution`);
            // Not a failure: the run already going is doing this very work.
            await this._reportRoutine(context, routine_cid,
                `was already running (${doing}), so this run was skipped`,
                { notify: false, running_cid: routine_cid });
            return report;
        }

        const Run_ = { routine_cid, report, started_at: Date.now(), action: null,
                       step_started_at: null, stuck_reported: false };
        this._runningRoutines.set(run_key, Run_);
        // The Repeat in progress, if any. Blocks do not nest, so there is at
        // most one; outside the try so the finally can still close it.
        let Loop_ = null;

        try {
            const routine = await this.app.Database.get(
                `SELECT * FROM routine WHERE routine_cid = ?`,
                [routine_cid]
            );

            if (!routine) {
                log(this.app, 'ERROR', 'Routine', `Routine not found: ${routine_cid}`);
                this._report(context, { text: 'A routine this run needed no longer exists',
                                        key: routine_cid, cause: 'missing' });
                return report;
            }

            if (!routine.enabled) {
                log(this.app, 'INFO', 'Routine',
                    `Routine "${routine.name}" is disabled - skipping`);
                this._report(context, { text: `"${routine.name}" is disabled, so it did not run`,
                                        key: routine_cid, cause: 'disabled' });
                return report;
            }

            if (!await this._allowsNow(routine, context)) {
                // Not a failure: an Allow schedule is the user saying "not now".
                this._report(context, { text: `"${routine.name}" is outside its Allow schedule, so it did not run`,
                                        key: routine_cid, notify: false });
                return report;
            }

            // ★★ WHAT KIND OF NEWS THIS IS BELONGS TO THE ROUTINE, NOT THE CALLER.
            // A notice's event_type decides which switch on Notification
            // Preferences withholds it — System Alerts or Routine Alerts — and it
            // used to be whatever the caller happened to put in the context.
            // fireSystem said 'system'; everything else said nothing and fell
            // through to DEFAULT_EVENT_TYPE, which is 'routine'. So one routine
            // answered to two different switches depending on who started it.
            //
            // ⚠ THAT BROKE THE ONE THING RUN IS FOR. Running a system routine
            // from its card is how a user tests it — the routines are editable on
            // purpose, and firing them is the only way to see what they actually
            // do — but the test posted as a Routine Alert. With System Alerts
            // switched off and Routine Alerts on, the test mailed you and the
            // real outage would not have: the test reported success about a path
            // that was shut, which is the one direction a test must never fail in.
            //
            // ⚠ IT OVERRIDES, IT DOES NOT FILL IN. Filling in only when absent
            // would leave the other half: _runRoutineAction spreads the parent
            // context into the child, so a system routine's Run Routine step
            // handed 'system' down to a user-created routine and its notices
            // answered to a switch its author never chose. Derived every time,
            // the label cannot be inherited or forgotten, and a system_key is
            // exactly what the System tab means by "system".
            context = {
                ...context,
                event_type: routine.system_key ? EVENT_TYPE.SYSTEM : EVENT_TYPE.ROUTINE,
                // A routine called from inside an If block does not inherit
                // its caller's {if_…} — it has no If of its own saying them.
                ..._IF_TOKENS,
            };

            const actions = await this.app.Database.all(
                `SELECT * FROM routine_action
                 WHERE routine_cid = ?
                 ORDER BY execution_order`,
                [routine_cid]
            );
            await attachConditions(this.app.Database, routine_cid, actions);

            // ★★ A MALFORMED LIST DOES NOT RUN AT ALL. An If with no End, or an
            // Else outside any If, leaves the engine guessing where a block
            // ends — and that guess is which steps a lock-up routine skips. The
            // save refuses such a list and Broken.js reports one; this catches
            // anything that got past both.
            const { problem: block_problem, jumps } = blockStructure(actions);
            if (block_problem) {
                log(this.app, 'ERROR', 'Routine',
                    `"${routine.name}" has a block step out of place (${block_problem}) — not running`);
                this._report(context, { key: routine_cid, cause: 'malformed',
                    text: block_problem === 'empty_if'
                        ? `"${routine.name}" has an If step with nothing to check, so it did not run`
                        : block_problem === 'empty_repeat'
                            ? `"${routine.name}" has a Repeat with no steps inside it, so it did not run`
                            : `"${routine.name}" has an If, Else, Repeat or End step out of place, so it did not run` });
                return report;
            }

            // The value is recorded beside the name because without it the
            // history of a parameterized routine reads "Cool To ?" for every
            // run it ever made — the same line five times for five different
            // temperatures.
            this.app.EventLog.record({
                event_id:        context.event_id,
                parent_event_id: context.parent_event_id,
                // Called from inside a Repeat: the loop's two rows stand for it.
                loop_event_id:   context.loop_event_id ?? null,
                event_type:      LOG_EVENT.ROUTINE,
                source:          context.run_by === 'manual' ? 'user' : 'routine',
                initiated_by:    context.origin ?? ORIGIN.ROUTINE,
                target_cid:      routine_cid,
                metadata:        {
                    routine_name: routine.name,
                    depth:        context.depth,
                    dry_run:      context.dry_run,
                    ...(param_value !== undefined ? { param_value } : {}),
                    // Who pressed Run, or switched the mode that ran it — see
                    // actingPerson. Inherited down the chain with the context.
                    ...(context.by ? { by: context.by } : {}),
                },
            });

            log(this.app, 'INFO', 'Routine',
                `${context.dry_run ? '[DRY RUN] ' : ''}Starting "${routine.name}" ` +
                `(${actions.length} action(s), depth=${context.depth}, ` +
                `run_by=${context.run_by})`);

            // ★★ A ROUTINE HOLDS NO SENTENCE, AND NOTHING IS RESOLVED HERE.
            // This is where routine.message_template used to be rendered into
            // context.message — one sentence per routine, referenced by every
            // action as {message}. Migration 2039 moved the sentence onto the
            // Tell Someone step that says it and 2041 dropped the column.
            //
            // ★ THE PROPERTY IT DEFENDED SURVIVED THE MOVE, at a truer scope.
            // "One resolution, every channel" is now per STEP, in
            // _executeNotify: the app row, the email and the spoken line of one
            // announcement still come from a single render, so
            // {device_name} cannot name one sensor on a screen and
            // another out loud. What the routine-level field additionally
            // enforced — that two announcements in one routine say the SAME
            // thing — was never a property anybody wanted.
            //
            // ⚠⚠ context.message IS NOT WRITTEN HERE, AND MUST NOT BE. It is an
            // INCOMING value: fireSystem's callers pass one (Server.js hands
            // System Fault its fault text) and a Tell Someone step's own
            // template reads it as {message}. The unconditional write that used
            // to stand here would replace it with the routine's name — which is
            // how the loudest thing the house says came to report its own title.
            // Read by the notify action, so it does not have to go back to the
            // database for a row this function is already holding.
            context.routine_name = routine.name;
            // Where a problem happened is half of its repeat-suppression key.
            context.routine_cid  = routine_cid;

            let actionsRun = 0;
            let actionsSkipped = 0;
            // Lines marked "don't wait" (migration 2033). Each entry keeps the
            // order and type so a failure can be NAMED at the join — "something
            // failed" is not an answer when three lines launched at once.
            const Detached_ = [];
            // Named at the join — see _joinDetached.
            const Failures_ = [];
            let aborted_order = null;
            // Stamped up front rather than as the loop reaches each row, because
            // a block jump passes over rows the loop never visits and a step's
            // number must not depend on which branch ran.
            actions.forEach((action, i) => { action.step = i + 1; });

            // An index loop, not for…of, because If / Else move it: a false If
            // jumps to its Else or End, and reaching an Else means the Then half
            // has finished and the rest of the block is passed over.
            for (let index = 0; index < actions.length; index++) {
                const action = actions[index];
                if (report.stopped) break;
                this._onStep(Run_, action);

                // ── If / Else / End ───────────────────────────────────────────
                // Answered before every skip check below: a marker has no target
                // to be offline, and a HELD If holds its whole block — both
                // branches — rather than being stepped over like one line.
                if (action.action_type === BLOCK.END) {
                    Object.assign(context, _IF_TOKENS);
                    continue;
                }

                // ── Repeat / End Repeat ───────────────────────────────────────
                // A HELD Repeat holds its whole block, like a held If: the steps
                // inside do not run even once.
                if (action.action_type === BLOCK.REPEAT) {
                    if (!isEnabled(action.enabled)) {
                        index = jumps.get(index).end_at;
                        continue;
                    }
                    Loop_ = this._startLoop(action, index, context, routine);
                    continue;
                }
                if (action.action_type === BLOCK.END_REPEAT) {
                    // ★ A PASS IS NOT FINISHED UNTIL ITS "DON'T WAIT" LINES ARE.
                    // Joined only at the routine's end, a hundred passes would
                    // launch a hundred overlapping copies of the same line.
                    const Tally_ = await this._joinDetached(Detached_, Run_, context, routine_cid);
                    actionsRun += Tally_.run;
                    actionsSkipped += Tally_.skipped;
                    // Once per failing line, not once per pass.
                    for (const f of Tally_.failures) if (!Failures_.includes(f)) Failures_.push(f);
                    if (report.stopped) break;
                    if (await this._loopAgain(Loop_, context, report)) {
                        // The for-loop's ++ lands on the first step inside.
                        index = Loop_.at;
                        continue;
                    }
                    // Stopped during the pass floor: closed below as stopped.
                    if (report.stopped) break;
                    this._endLoop(Loop_, context, routine, 'done');
                    Loop_ = null;
                    continue;
                }
                if (action.action_type === BLOCK.ELSE) {
                    index = jumps.get(index).end_at;
                    continue;
                }
                if (action.action_type === BLOCK.IF) {
                    const Jump = jumps.get(index);
                    if (!isEnabled(action.enabled)) {
                        index = Jump.end_at;
                        continue;
                    }
                    const decided = await this._orStop(report, this._decideIf(action, context));
                    if (decided === _STOPPED) break;
                    const { answer, tokens } = decided;
                    // Both branches quote the If — see _decideIf.
                    if (tokens) Object.assign(context, tokens);
                    if (answer === true) continue;
                    if (answer === false) {
                        // A HELD Else holds its branch: false then runs nothing.
                        const Else_ = Jump.else_at !== undefined ? actions[Jump.else_at] : null;
                        index = Else_ && isEnabled(Else_.enabled) ? Jump.else_at : Jump.end_at;
                        continue;
                    }
                    // Could not tell. The If's own on_error says what that
                    // means: carry on past the whole block, or stop here.
                    if (action.on_error === 'abort') {
                        // The If's own "could not check" entry is the notice;
                        // this line only says the routine stopped because of it.
                        aborted_order = this._stopHere(context, action,
                            'stopped the routine here (it is set to stop when it cannot check)',
                            { notify: false });
                        break;
                    }
                    index = Jump.end_at;
                    continue;
                }

                // Held (disabled) actions are skipped but keep their slot/order —
                // the user parked this step without deleting it. NOT reported:
                // a step somebody deliberately held is not a problem.
                if (!isEnabled(action.enabled)) {
                    actionsSkipped++;
                    continue;
                }
                // ── Stop with error ───────────────────────────────────────────
                // Answered here rather than dispatched: it ends the loop, which
                // no handler can do. A dry run stops too — nothing is sent, and
                // where the routine WOULD stop is what a dry run is for.
                if (action.action_type === STOP_WITH_ERROR) {
                    const said = await this.app.Notification._renderText(stopMessage(action), context)
                        || 'no reason given';
                    log(this.app, 'WARN', 'Routine',
                        `${context.dry_run ? '[DRY RUN] ' : ''}"${routine.name}" stopped with error ` +
                        `at action [order ${action.execution_order}]: ${said}`);
                    aborted_order = this._stopHere(context, action, `stopped the routine — ${said}`);
                    break;
                }
                // Two different reasons to skip, kept apart because they need
                // different words: one is permanent and the user must fix it,
                // the other clears itself when the device comes back.
                if (action.is_dangling) {
                    log(this.app, 'WARN', 'Routine',
                        `Skipping dangling action [order ${action.execution_order}] ` +
                        `in ${routine_cid} (dangling_cid: ${action.dangling_cid})`);
                    this._reportStep(context, action, 'skipped — what it acts on was deleted',
                        { cause: `deleted:${action.dangling_cid}` });
                    actionsSkipped++;
                    continue;
                }
                if (this._targetUnavailable(action)) {
                    log(this.app, 'WARN', 'Routine',
                        `Skipping action [order ${action.execution_order}] in ${routine_cid} — ` +
                        `target is offline (${action.target_cid})`);
                    this._reportStep(context, action,
                        `skipped — ${await this._nameOf(action.target_cid)} is offline`,
                        { cids: [action.target_cid], cause: `NODE_OFFLINE:${action.target_cid}` });
                    actionsSkipped++;
                    continue;
                }

                // THE bind point. An unmarked row is passed through untouched
                // rather than re-serialized, so the overwhelming majority of
                // actions reach their handler as the exact row the database
                // returned.
                //
                // WHICH slot the mark sits in is bindMark's to know, not this
                // loop's — an argument inside params (a setpoint), the command
                // itself (Lock vs Unlock), or a Change Mode step's target. This
                // used to test all three here, which made it the fifth copy of a
                // precedence four other readers also depend on.
                //
                // Unbound is the skip that must never fall through: dispatching
                // would send the literal "?" to a device as a setpoint or a
                // command name, or ask Mode to activate "?".
                const bound = bindMark(action, param_value);
                if (bound?.unbound) {
                    log(this.app, 'WARN', 'Routine',
                        `Skipping action [order ${action.execution_order}] in ${routine_cid} — ` +
                        `routine asks for a value and its caller supplied none`);
                    this._reportStep(context, action, 'skipped — no value was given for its "?"');
                    actionsSkipped++;
                    continue;
                }
                const prepared = bound ? { ...action, ...bound.patch } : action;

                // ── "Don't wait" — launch it and move to the next line ────────
                // ⚠ THE CONTEXT IS COPIED, NOT SHARED. A detached action resolves
                // its own target (the '@watch' sentinel, and `depth` for cascade
                // guards) whenever it gets there, which may be several steps
                // later — against an object the loop is still walking. A shallow
                // copy freezes what it reads at the moment it was dispatched.
                //
                // ⚠ THE REJECTION IS HANDLED HERE, AT DISPATCH, not at the join.
                // The loop awaits sequential actions between launches, so a
                // detached promise that rejects in one of those gaps would be an
                // unhandled rejection for real time before anything collected it.
                // Settling it into a plain object closes that window entirely,
                // which is also why the join needs no allSettled.
                if (this._runsInParallel(prepared)) {
                    Detached_.push({
                        order:   action.execution_order,
                        type:    action.action_type,
                        action,
                        on_error: action.on_error,
                        // What the step acted on, resolved now for the same reason.
                        target_cid: this._resolveActionTarget(prepared, context),
                        settled: this._executeAction(prepared, { ...context })
                            .then(ran => ({ ok: true, ran }), error => ({ ok: false, error })),
                    });
                    continue;   // counted at the join, not here
                }

                try {
                    const ran = await this._orStop(report, this._executeAction(prepared, context));
                    if (ran === _STOPPED) break;
                    if (ran === false) {
                        actionsSkipped++;
                    } else {
                        actionsRun++;
                    }
                } catch (error) {
                    // ★ ONE LINE PER STEP, even when it also stops the routine —
                    // "failed" and "stopped here" as two lines made a three-deep
                    // chain of Run Routine steps read six lines for one stop.
                    let said;
                    const fields = failureFields(error, this._resolveActionTarget(prepared, context));
                    if (isExpectedOfflineSkip(this.app, error)) {
                        // Offline carries no severity at this device's importance,
                        // so the target being unreachable is normal rather than a
                        // failure. Expected skip, no alert.
                        log(this.app, 'WARN', 'Routine',
                            `Action [order ${action.execution_order}, type "${action.action_type}"] ` +
                            `skipped in "${routine.name}" — target offline (no severity at its importance)`);
                        said = `skipped — ${await this._nameOf(action.target_cid)} is offline`;
                    } else {
                        // ★ AN OFFLINE FAILURE IS REPORTED HERE TOO, not left to
                        // fireOffline: that notice says the device went dark, and
                        // only this one says the routine did nothing about it —
                        // which stays true after the device comes back.
                        log(this.app, 'ERROR', 'Routine',
                            `Action [order ${action.execution_order}, type "${action.action_type}"] ` +
                            `failed in ${routine_cid}: ${error.message}`);
                        said = await this._failedSaid(error);
                    }
                    actionsSkipped++;

                    if (action.on_error === 'abort') {
                        log(this.app, 'WARN', 'Routine',
                            `on_error=abort — stopping "${routine.name}" ` +
                            `at action [order ${action.execution_order}]`);
                        // ⚠ BREAK, NOT RETURN. Returning here used to be safe
                        // because nothing outlived the loop. It no longer is: a
                        // detached line may still be in flight, and abandoning
                        // its promise both leaks the rejection and loses the
                        // failure from the routine's own report. Abort stops
                        // starting NEW work; it cannot un-start what is running.
                        aborted_order = this._stopHere(context, action,
                            `${said} — set to stop on error, so this routine stopped too`, fields);
                        break;
                    }
                    // on_error = 'continue' (default): log and move to the next action
                    this._reportStep(context, action, said, fields);
                }
            }

            // ── The join ──────────────────────────────────────────────────────
            // ★ THE ROUTINE IS NOT FINISHED UNTIL ITS DETACHED LINES ARE. Without
            // this the completion log and the run counters are computed before
            // the parallel work has answered, a nested run_routine returns with
            // orphans still going, and a failure surfaces after the line that
            // says the routine completed. Costs nothing when nothing detached.
            const Tally_ = await this._joinDetached(Detached_, Run_, context, routine_cid);
            actionsRun += Tally_.run;
            actionsSkipped += Tally_.skipped;
            for (const f of Tally_.failures) if (!Failures_.includes(f)) Failures_.push(f);

            // A loop still open here was left mid-pass: stopped by hand, by a
            // step set to stop on error, or by a Stop with error. Closed after
            // the join, so its last "don't wait" lines are inside it.
            if (Loop_) {
                this._endLoop(Loop_, context, routine,
                    report.stopped ? 'stopped_by_hand' : aborted_order !== null ? 'stopped' : 'ended');
                Loop_ = null;
            }

            // A block not taken is not a skip — an If that answered no did its
            // job — so "nothing succeeded" is asked only of steps that were
            // actually attempted.
            // Stopped by hand (stopRoutine): said once per routine in the
            // chain, at the step each one was on, so whoever is reading the
            // report sees where it was when it was ended. Not a notice — the
            // person who pressed Stop already knows.
            if (report.stopped) {
                log(this.app, 'WARN', 'Routine',
                    `"${routine.name}" stopped by hand at step ${Run_.action?.step ?? '?'}`);
                if (Run_.action) this._reportStep(context, Run_.action, 'stopped here by hand', { notify: false });
                return report;
            }

            const allSkipped = actionsSkipped > 0 && actionsRun === 0;
            const prefix = context.dry_run ? '[DRY RUN] ' : '';
            const suffix = actionsSkipped > 0 ? ` (${actionsSkipped} skipped)` : '';
            // Named, not counted: three lines launched at once and "1 failed"
            // does not say which. Aborting is reported the same way, because a
            // routine that stopped early and one that finished are not the same
            // outcome and the log is where a person goes to tell them apart.
            const failed  = Failures_.length ? ` — failed: ${Failures_.join('; ')}` : '';
            const stopped = aborted_order !== null ? ` — stopped at action ${aborted_order}` : '';
            log(this.app, (allSkipped || failed || stopped) ? 'WARN' : 'INFO', 'Routine',
                `${prefix}${allSkipped ? 'No actions succeeded' : 'Completed'} "${routine.name}"${suffix}${stopped}${failed}`);

            return report;
        } finally {
            // Thrown past the loop — Finished is still written.
            if (Loop_) this._endLoop(Loop_, context, null, 'ended');
            this._runningRoutines.delete(run_key);
        }
    }

    /**
     * Wait for the "don't wait" lines launched so far and empty the list —
     * at a routine's end, and at every End Repeat.
     *
     * @returns {Promise<{run: number, skipped: number, failures: string[]}>}
     */
    async _joinDetached(Detached_, Run_, context, routine_cid) {
        const Tally_ = { run: 0, skipped: 0, failures: [] };
        for (const D_ of Detached_) {
            // Waiting at the join is waiting on THIS line, so that is the
            // step a stuck run is reported as sitting on.
            this._onStep(Run_, D_.action);
            const R_ = await this._orStop(context.report, D_.settled);
            if (R_ === _STOPPED) break;
            if (!R_.ok) {
                const expected = isExpectedOfflineSkip(this.app, R_.error);
                log(this.app, expected ? 'WARN' : 'ERROR', 'Routine',
                    `Action [order ${D_.order}, type "${D_.type}", don't wait] ` +
                    `${expected ? 'skipped' : 'failed'} in ${routine_cid}: ${R_.error.message}`);
                this._reportStep(context, D_.action, expected
                    ? `skipped — ${await this._nameOf(D_.action.target_cid)} is offline`
                    : await this._failedSaid(R_.error),
                    failureFields(R_.error, D_.target_cid));
                Tally_.skipped++;
                // ⚠ on_error='abort' on a parallel line is recorded, never
                // obeyed — every other line has already run. The editor does
                // not offer the combination; this is what happens if a stale
                // client or a direct write produces one anyway.
                if (!expected) Tally_.failures.push(`[${D_.order}] ${D_.type}: ${R_.error.message}`);
            } else if (R_.ran === false) {
                Tally_.skipped++;
            } else {
                Tally_.run++;
            }
        }
        Detached_.length = 0;
        return Tally_;
    }

    // ========================================================================
    // REPEAT
    // ========================================================================

    /**
     * A Repeat step was reached: start the loop, and its log.
     *
     * ★★ THE OUTERMOST LOOP OWNS THE LOG. A routine called from inside
     * another routine's Repeat inherits that loop's id on its context, so its
     * own Repeat writes no rows — the outer loop's two already cover it.
     *
     * ★ A LIMIT LOWERED SINCE THE SAVE CAPS THE LOOP; it does not stop it.
     * Broken.js reports the routine until it is edited.
     */
    _startLoop(action, at, context, routine) {
        // A row the save would refuse reads as one pass — the loop it was
        // meant to be cannot be guessed, and zero would skip steps silently.
        const Spec_   = repeatSpec(action) ?? { times: 1 };
        const Limits_ = repeatLimits(this.app.config?.routines);
        const times   = Spec_.times   != null ? Math.min(Spec_.times,   Limits_.times)   : null;
        const seconds = Spec_.seconds != null ? Math.min(Spec_.seconds, Limits_.seconds) : null;
        const Loop_ = {
            at, times, seconds,
            capped:          (times ?? seconds) !== (Spec_.times ?? Spec_.seconds),
            passes:          1,
            started_at:      Date.now(),
            pass_started_at: Date.now(),
            step:            action.step,
            owns_log:        !context.loop_event_id,
            loop_event_id:   null,
            finished_event_id: null,
            closed:          false,
        };
        const said = times != null ? `${times} time(s)` : `${seconds}s`;
        log(this.app, Loop_.capped ? 'WARN' : 'INFO', 'Routine',
            `${context.dry_run ? '[DRY RUN] ' : ''}"${routine.name}" repeating ${said} from step ${action.step}` +
            (Loop_.capped ? ` — capped from ${Spec_.times ?? Spec_.seconds} by the server's Repeat limit` : ''));

        if (Loop_.owns_log) {
            Loop_.loop_event_id     = buildCid(ENTITY.EVENT);
            Loop_.finished_event_id = buildCid(ENTITY.EVENT);
            this.app.EventLog.record({
                event_id:        Loop_.loop_event_id,
                parent_event_id: context.event_id,
                event_type:      LOG_EVENT.LOOP,
                source:          context.run_by === 'manual' ? 'user' : 'routine',
                initiated_by:    context.origin ?? ORIGIN.ROUTINE,
                target_cid:      context.routine_cid,
                metadata:        { phase: 'started', routine_name: routine.name, step: action.step,
                                   times, seconds, capped: Loop_.capped, dry_run: !!context.dry_run },
            });
            this.app.EventLog.openLoop(Loop_.loop_event_id, Loop_.finished_event_id);
            context.loop_event_id = Loop_.loop_event_id;
        }
        return Loop_;
    }

    /**
     * Should the loop go round again? Holds each pass to MIN_REPEAT_PASS_MS
     * first, and counts the pass it is about to start.
     *
     * ★ A DURATION IS CHECKED BETWEEN PASSES, NEVER INSIDE ONE. A step that has
     * been sent cannot be unsent, and cutting a pass off between "go red" and
     * "go blue" would leave the light on whichever half the clock landed in. So
     * "for 30 seconds" means "for at least 30", overshooting by up to one pass.
     *
     * A dry run goes through once: it sends nothing, and would only spin the
     * clock.
     */
    async _loopAgain(Loop_, context, report) {
        if (context.dry_run) return false;
        const more = Loop_.times != null
            ? Loop_.passes < Loop_.times
            : Date.now() - Loop_.started_at < Loop_.seconds * 1000;
        if (!more) return false;

        const remaining = MIN_REPEAT_PASS_MS - (Date.now() - Loop_.pass_started_at);
        if (remaining > 0) {
            const waited = await this._orStop(report, new Promise(resolve => setTimeout(resolve, remaining)));
            if (waited === _STOPPED) return false;
        }
        Loop_.passes++;
        Loop_.pass_started_at = Date.now();
        return true;
    }

    /**
     * The loop ended — write its Finished row and release the changes it held.
     * Called exactly once, however it ended.
     *
     * @param {'done'|'stopped_by_hand'|'stopped'|'ended'} outcome
     */
    _endLoop(Loop_, context, routine, outcome) {
        if (Loop_.closed) return;
        Loop_.closed = true;
        const elapsed_ms = Date.now() - Loop_.started_at;
        const stopped_by = outcome === 'stopped_by_hand' ? (context.report?.stopped_by ?? null) : null;

        log(this.app, outcome === 'done' ? 'INFO' : 'WARN', 'Routine',
            `${context.dry_run ? '[DRY RUN] ' : ''}Repeat at step ${Loop_.step} ${outcome === 'done' ? 'finished' : outcome} — ` +
            `${Loop_.passes} pass(es) over ${elapsed_ms}ms`);

        if (!Loop_.owns_log) return;
        context.loop_event_id = undefined;
        this.app.EventLog.record({
            event_id:        Loop_.finished_event_id,
            parent_event_id: Loop_.loop_event_id,
            event_type:      LOG_EVENT.LOOP,
            source:          context.run_by === 'manual' ? 'user' : 'routine',
            initiated_by:    context.origin ?? ORIGIN.ROUTINE,
            target_cid:      context.routine_cid,
            metadata:        { phase: 'finished', routine_name: routine?.name ?? context.routine_name,
                               step: Loop_.step, passes: Loop_.passes, elapsed_ms,
                               times: Loop_.times, seconds: Loop_.seconds, capped: Loop_.capped,
                               outcome, stopped_by, dry_run: !!context.dry_run },
        });
        this.app.EventLog.closeLoop(Loop_.loop_event_id);
    }

    // ========================================================================
    // STOP
    // ========================================================================

    /**
     * Stop every chain this routine is running in, by hand.
     *
     * ★★ THE WHOLE CHAIN, NOT THE ONE ROUTINE. A routine stuck on a step holds
     * its caller too — "Mode Change" waits on "Mode - Home", which waits on the
     * speaker — so releasing only the routine named would leave its caller
     * answering "already running" instead.
     *
     * ★★ IT ENDS THE RUN, IT DOES NOT JUST FORGET IT. Every awaited step races
     * the chain's Stop (_orStop), so a step that will never answer is abandoned
     * and the chain unwinds through its own `finally` blocks, releasing each
     * run it held. Forgetting the run alone would let the hung step answer
     * later and carry on with the rest of the routine beside a fresh run of it.
     * What a step already sent is not undone.
     *
     * A mode switch the chain was making does not complete (Mode reads
     * report.stopped) — the mode has not changed until its routines finish.
     *
     * @param {string} routine_cid
     * @param {string} [stopped_by] - who, for the report and the log
     * @returns {number} how many chains were stopped (0: it was not running)
     */
    stopRoutine(routine_cid, stopped_by = null) {
        const Reports_ = new Set();
        for (const Run_ of this._runningRoutines.values()) {
            if (Run_.routine_cid === routine_cid) Reports_.add(Run_.report);
        }
        for (const report of Reports_) {
            if (report.stopped) continue;
            report.stopped = true;
            // A Repeat's Finished row names who ended it.
            report.stopped_by = stopped_by;
            this._stops.get(report)?.resolve(_STOPPED);
        }
        if (Reports_.size > 0) {
            log(this.app, 'WARN', 'Routine',
                `${routine_cid} stopped by hand${stopped_by ? ` (${stopped_by})` : ''} — ` +
                `${Reports_.size} run chain(s) ended`);
        }
        return Reports_.size;
    }

    /**
     * Is this routine running, and since when? For the routine's page, which
     * offers the same Stop as the skip sentence. The earliest run wins — it is
     * the one most likely to be stuck.
     *
     * @returns {Promise<{started_at: string, doing: string}|null>}
     */
    async runningOf(routine_cid) {
        let Oldest_ = null;
        for (const Run_ of this._runningRoutines.values()) {
            if (Run_.routine_cid !== routine_cid) continue;
            if (!Oldest_ || Run_.started_at < Oldest_.started_at) Oldest_ = Run_;
        }
        if (!Oldest_) return null;
        return {
            started_at: new Date(Oldest_.started_at).toISOString(),
            doing:      await this._runningSaid(Oldest_),
        };
    }

    /**
     * Wait on a step, unless its chain is stopped first — then answer _STOPPED.
     *
     * ⚠ The abandoned promise is given a handler, because it may still reject
     * after nothing is waiting on it — an unhandled rejection would take the
     * process down.
     */
    _orStop(report, promise) {
        promise.catch(() => {});
        if (report.stopped) return Promise.resolve(_STOPPED);
        return Promise.race([promise, this._stopSignal(report).signal]);
    }

    /** The chain's one Stop signal, made on first need; every waiter races it. */
    _stopSignal(report) {
        let Signal_ = this._stops.get(report);
        if (!Signal_) {
            Signal_ = {};
            Signal_.signal = new Promise(resolve => { Signal_.resolve = resolve; });
            this._stops.set(report, Signal_);
        }
        return Signal_;
    }

    /** "started 15 hours 2 minutes ago, on step 6 (Tell Someone)", for the skip sentence. */
    async _runningSaid(Run_) {
        const since = `started ${formatDurationWords((Date.now() - Run_.started_at) / 1000)} ago`;
        return Run_.action ? `${since}, on ${await this._stepSaid(Run_.action)}` : since;
    }

    /** "step 6 (Tell Someone)": a step by number and in words. */
    async _stepSaid(action) {
        const what = await this.app.AutoName?.actionSummary(action, true).catch(() => null);
        return `step ${action.step}${what ? ` (${what})` : ''}`;
    }

    /** The run has moved on to this step — what the stuck check measures from. */
    _onStep(Run_, action) {
        Run_.action          = action;
        Run_.step_started_at = Date.now();
    }

    // ========================================================================
    // STUCK RUNS
    // ========================================================================

    /**
     * Tell the admins about runs that look stuck. Asked by the health poll.
     *
     * ★★ JUDGED BY THE STEP, NOT THE RUN. Twenty minutes of Waits is a healthy
     * routine; twenty minutes on one lock command is not. A step is stuck when
     * it has been going longer than what it declares for itself (a Wait's delay,
     * a Play's Duration) plus `config.routines.stuck_minutes` (default 10).
     * Everything else a step does is already bounded by timeouts far shorter
     * than that, so a step past it is not slow.
     *
     * ★ A STEP WAITING ON ANOTHER RUN IS NOT JUDGED — Run Routine, Change Mode,
     * Clear Mode. The run it waits on has its own entry and is judged itself, so
     * a chain stuck at its bottom is reported once, by the routine actually on
     * the stuck step, rather than once per level above it.
     *
     * ★ ONCE PER RUN. It says so, and the Stop is on the routine's page; saying
     * it again every poll would train the reader to ignore it. It never stops
     * anything itself — that would be the timeout that hides the next cause.
     */
    reportStuckRuns() {
        const minutes = Number(this.app.config?.routines?.stuck_minutes);
        const floor_ms = (minutes > 0 ? minutes : STUCK_MINUTES_DEFAULT) * 60_000;
        const now = Date.now();

        for (const Run_ of this._runningRoutines.values()) {
            if (Run_.stuck_reported || !Run_.action || Run_.report.stopped) continue;
            if (_WAITS_ON_ANOTHER_RUN.has(Run_.action.action_type)) continue;
            const on_step_ms = now - Run_.step_started_at;
            if (on_step_ms <= floor_ms + this._stepAllowanceMs(Run_.action)) continue;

            Run_.stuck_reported = true;
            // ⚠ NOT AWAITED. The notice is a routine run like any other, and the
            // health poll that asks this must never wait on one.
            this._announceStuck(Run_, on_step_ms).catch(err =>
                log(this.app, 'ERROR', 'Routine', `Stuck-run notice failed: ${err.message}`));
        }
    }

    async _announceStuck(Run_, on_step_ms) {
        const name = await this._nameOf(Run_.routine_cid);
        const step = await this._stepSaid(Run_.action);
        const message = `"${name}" looks stuck — on ${step} for ` +
                        `${formatDurationWords(on_step_ms / 1000)}. Open the routine to stop it.`;
        log(this.app, 'WARN', 'Routine', message);
        await this.app.Notification?.fireSystem('run.stuck', { message });
    }

    /** How long a step declares it will take, beyond which the floor starts. */
    _stepAllowanceMs(action) {
        if (action.action_type === 'delay') return Number(action.delay_ms) || 0;
        if (action.action_type === 'command' && action.command === 'Play') {
            let seconds = 0;
            // Unreadable params (or an unbound "?") declare nothing; the floor stands.
            try { seconds = Number(this._parseParams(action, 'command').Duration); } catch { /* none */ }
            return seconds > 0 ? seconds * 1000 : 0;
        }
        // A fade the step waits for (see _whenFaded) — a 15-minute sunrise is
        // not a stuck step.
        if (action.action_type === 'command') {
            let fade_ms = 0;
            try { fade_ms = Number(this._parseParams(action, 'command').transition_ms); } catch { /* none */ }
            return fade_ms > 0 ? fade_ms : 0;
        }
        return 0;
    }

    // ========================================================================
    // IF
    // ========================================================================

    /**
     * Answer an If step: true, false, or null when it cannot tell — and, when it
     * can, the {if_name} / {if_value} / {if_count} tokens for the steps in its
     * block.
     *
     * ★ Unknown is reported where it is DECIDED, here, because only here are
     * the unreadable devices known by name. It goes into the run report like
     * any other problem, carrying the unreadable devices so that — with nobody
     * looking — the run's notice is as loud as the loudest of them.
     *
     * ★ THE TOKENS NAME WHAT DECIDED THE ANSWER, not every test. "Any window
     * open" that passed names the open windows; "all doors closed" that failed
     * names the open doors (decidingIndexes). Both branches get them — an Else
     * is exactly where "these doors are open" is wanted — and they describe the
     * If's own check in both, since that is the question "otherwise" answers.
     *
     * ★ A dry run evaluates for real. Reading a sensor sends nothing, and the
     * branch a routine WOULD take is the most useful thing a dry run can say.
     *
     * @param {object} action  - the If row, with `conditions` attached
     * @param {object} context
     * @returns {Promise<{answer: boolean|null, tokens: object|null}>}
     */
    async _decideIf(action, context) {
        const Unknown_ = [];   // { cid, reason } — what could not be read, and why
        const Tests_   = [];   // one _testCondition result per test
        let answer;

        if (action.is_dangling) {
            // A test's target was deleted (the cid sweep flags the If row).
            // Nothing can be read from a record that is gone.
            answer = null;
            Unknown_.push({ cid: action.dangling_cid, reason: 'deleted' });
        } else {
            for (const condition of action.conditions || []) {
                Tests_.push(await this._testCondition(condition, Unknown_, context));
            }
            answer = combineAnswers(Tests_.map(T_ => T_.answer), action.condition_match);
        }

        const said = answer === null ? 'could not tell' : answer ? 'yes' : 'no';
        log(this.app, 'INFO', 'Routine',
            `${context.dry_run ? '[DRY RUN] ' : ''}"${context.routine_name}" If at step ` +
            `${action.step}: ${said}`);
        if (answer !== null) return { answer, tokens: await this._ifTokens(action, Tests_, answer) };

        // Only the reads that could have changed the answer are named — by
        // construction, since a known answer returned above.
        // A deleted record has no name left to resolve — cidName would hand
        // back the raw cid, and a name must never be a cid.
        const names = [];
        for (const U_ of Unknown_) {
            const who = U_.name
                ?? (U_.reason === 'deleted' ? 'a device it tests' : await this._nameOf(U_.cid));
            names.push(`${who} ${_UNKNOWN_WORDS[U_.reason] ?? 'could not be read'}`);
        }
        const why  = [...new Set(names)].join(', ') || 'a test could not be read';
        const then = action.on_error === 'abort' ? 'the routine stopped' : 'its block was skipped';
        // A device that cannot be read stays unreadable until it comes back, so
        // the cause persists: one notice while it keeps happening, not one a run.
        this._reportStep(context, action, `could not check — ${why} — so ${then}`, {
            cids:  Unknown_.map(U_ => U_.cid).filter(Boolean),
            cause: `unknown:${[...new Set(names)].sort().join(',')}`,
        });
        return { answer: null, tokens: null };
    }

    /**
     * The tokens an answered If hands the steps in its block.
     *
     * Two levels of "what decided it": the tests that settled the If under its
     * All/Any, and within each, the group members that settled the test under
     * its every/any. Names and sentences are resolved here, once, so every step
     * in the block quotes the same words.
     */
    async _ifTokens(action, Tests_, answer) {
        const Picked_ = [];
        const tests = decidingIndexes(Tests_.map(T_ => T_.answer), action.condition_match, answer);
        for (const t of tests) {
            const Test_ = Tests_[t];
            const members = decidingIndexes(Test_.Members_.map(M_ => M_.answer), Test_.member_match, Test_.answer);
            for (const m of members) Picked_.push(Test_.Members_[m]);
        }

        const names  = [];
        const values = [];
        for (const M_ of Picked_) {
            const name = M_.name ?? await this._nameOf(parseId(M_.cid ?? '').endpoint_cid ?? M_.cid);
            names.push(name);
            values.push(M_.said ?? `${name} is ${M_.shown}`);
        }
        return {
            if_name:  [...new Set(names)].join(', '),
            if_value: [...new Set(values)].join(', '),
            if_count: Picked_.length,
        };
    }

    /**
     * One test of an If: its answer (true, false or null), and the member
     * readings behind it — one for a single service, the mode or a subsystem;
     * one per member for a group. Unknown reads are pushed onto `Unknown_` so
     * the caller can name them.
     *
     * @param {object}   condition - routine_condition row
     * @param {object[]} Unknown_
     * @param {object}   context   - the run; a mode switch test reads its
     *                               `mode_switch`
     * @returns {Promise<{answer: boolean|null, member_match: string,
     *                    Members_: Array<{answer, cid?, name?, shown?, said?}>}>}
     */
    async _testCondition(condition, Unknown_, context) {
        const negate       = condition.comparison_operator === 'ne';
        const member_match = condition.member_match ?? 'every';
        const one = (Member_) => ({ answer: Member_.answer, member_match, Members_: [Member_] });

        switch (condition.test_kind) {
            case 'attribute': {
                // The fail-closed reader every predicate uses: offline, out of
                // service and never reported are unknown, never a stale value.
                const Members_ = this.app.DeviceService
                    .readConditionValues(condition.target_cid, condition.target_type)
                    .map(reading => {
                        if ('value' in reading) {
                            return { answer: matchesCondition(condition, reading.value),
                                     cid: reading.cid,
                                     shown: this.app.ValueResolver?.displayAt(reading.cid, reading.value)
                                         ?? String(reading.value) };
                        }
                        Unknown_.push({ cid: reading.cid, reason: reading.unknown });
                        return { answer: null, cid: reading.cid };
                    });
                return { answer: combineAnswers(Members_.map(M_ => M_.answer), member_match),
                         member_match, Members_ };
            }

            case 'online': {
                // Reachability is never unknown: "offline" IS the answer.
                const want_online = condition.internal_value !== 'offline';
                const members = isGroupCid(condition.target_cid)
                    ? (this.app.Group?.getGroup(condition.target_cid)?.members ?? [])
                    : [condition.target_cid];
                const Members_ = members.map(cid => {
                    const online = this.app.DeviceService.isTargetAvailable(cid);
                    return { answer: online === want_online, cid, shown: online ? 'online' : 'offline' };
                });
                return { answer: combineAnswers(Members_.map(M_ => M_.answer), member_match),
                         member_match, Members_ };
            }

            case 'mode': {
                // The server always knows its own mode, so this is never unknown.
                const active = await this.app.Mode?.getActiveMode();
                return one({
                    answer: (active?.mode_cid === condition.target_cid) !== negate,
                    name:   'Mode',
                    shown:  active?.name ?? 'not set',
                });
            }

            case 'mode_from':
            case 'mode_to': {
                // The switch this run is part of (Mode._runModeActions). A run
                // no switch started has no from or to — it cannot tell, and
                // "no" would be a guess; the editor offers these tests only on
                // a routine a mode runs, so this is a hand-run or a dry run of one.
                const from = condition.test_kind === 'mode_from';
                const label = from ? 'Switching from' : 'Switching to';
                const Switch_ = context?.mode_switch;
                if (!Switch_) {
                    Unknown_.push({ cid: null, name: 'This run', reason: 'no_switch' });
                    return one({ answer: null, name: label });
                }
                const end = from ? Switch_.from : Switch_.to;
                const name = end
                    ? (await this.app.Mode?.getModeById(end))?.name ?? 'a deleted mode'
                    : 'no mode';
                return one({
                    answer: ((end ?? null) === (condition.target_cid ?? null)) !== negate,
                    name:   label,
                    shown:  name,
                    said:   `${label} ${name}`,
                });
            }

            case 'subsystem': {
                // Nor its own subsystems — the same answer the status pips show.
                const Row_ = this.app.Health?.getStatus()
                    .find(row => row.key === condition.subsystem_key);
                if (!Row_) {
                    Unknown_.push({ cid: null, name: condition.subsystem_key, reason: 'no_subsystem' });
                    return one({ answer: null, name: condition.subsystem_key });
                }
                return one({
                    answer: (Row_.state === condition.internal_value) !== negate,
                    name:   subsystemLabel(condition.subsystem_key),
                    shown:  _STATE_WORDS[Row_.state] ?? Row_.state,
                });
            }

            default:
                log(this.app, 'WARN', 'Routine',
                    `Unknown If test kind "${condition.test_kind}" — treating as could not tell`);
                return { answer: null, member_match, Members_: [] };
        }
    }

    // ========================================================================
    // RUN REPORT
    // ========================================================================
    // What went wrong in a run, in words, for the person who started it.
    //
    // ★★ IT EXISTS BECAUSE A RUN USED TO ANSWER "complete" WHATEVER HAPPENED.
    // routine.run and mode.set replied with success while steps were skipped for
    // an offline device, failed outright, or stopped the routine — the same
    // silent success the safety interlock had until its outcome was spread into
    // the reply. A person who presses Away on their way out needs to hear, right
    // there, that the back door was not locked.
    //
    // ★ HELD STEPS ARE NOT PROBLEMS. A person parked them on purpose.
    //
    // Nobody-looking runs (a watch, a schedule) are reported too: closing their
    // report is what sends the `run.failed` notice (Notification.closeRunReport).
    // Each problem therefore carries what that notice needs — see
    // RunReport.addProblem for the fields.

    /** A problem against a STEP of the running routine. */
    _reportStep(context, action, text, fields = {}) {
        this._report(context, {
            ...fields,
            text: `"${context.routine_name}" step ${action.step}: ${text}`,
            key:  `${context.routine_cid}|${action.step}`,
        });
    }

    /** A problem against a whole routine that has not loaded, named by its cid. */
    async _reportRoutine(context, routine_cid, text, fields = {}) {
        this._report(context, {
            ...fields,
            text: `"${await this._nameOf(routine_cid)}" ${text}`,
            key:  routine_cid,
        });
    }

    /**
     * Stop the running routine at this step: say why in the report, and mark
     * the run STOPPED so a Run Routine step that called it fails (see
     * _executeRunRoutine). Every way a routine stops itself comes through here —
     * a step set to stop on error that failed, an If set to stop that could not
     * check, and Stop with error — so all three reach the caller alike.
     *
     * @returns {number} the step's execution_order, for the completion log
     */
    _stopHere(context, action, text, fields = {}) {
        if (context.outcome) context.outcome.stopped = true;
        this._reportStep(context, action, text, fields);
        return action.execution_order;
    }

    /** Add one problem to the run report (RunReport.addProblem). */
    _report(context, entry) {
        addProblem(context?.report, entry);
    }

    /**
     * How a failed step reads in the report. A state that could not be CONFIRMED
     * is not said to have failed — the device may well have got there.
     */
    async _failedSaid(error) {
        const why = await scrubCids(this.app, error.message);
        return error.code === 'UNCONFIRMED' ? why : `failed — ${why}`;
    }

    /** A person-readable name for a target, never a cid. */
    async _nameOf(cid) {
        if (!cid) return 'its target';
        return await cidName(this.app, baseCid(cid));
    }

    // ========================================================================
    // ALLOW GATE
    // ========================================================================

    /**
     * May this routine run right now?
     *
     * ★ THE GATE IS HERE BECAUSE EVERY WAY IN PASSES THROUGH HERE. A routine is
     * reachable from a watch, a mode select/deselect, a Home tile, another
     * routine's Run Routine step, a system notice and the AI tools — and all six
     * arrive at executeRoutine. An Allow schedule attached to any of those
     * callers would gate that one way of asking; attached to the routine it
     * gates the thing being done, which is what "never run the sprinklers after
     * dark" actually means.
     *
     * ★ NO ALLOW ATTACHED MEANS UNGATED, and that is why the length test comes
     * before anyActive() rather than relying on its answer — see the warning on
     * anyActive: "is any of none active" is correctly false, which is the
     * opposite of what an unconfigured routine wants.
     *
     * ★ THE WINDOW IS READ ONCE, AT THE START. A window closing mid-run stops
     * nothing: routine steps are not interruptible (the same rule _loopAgain
     * states for its deadline), and cutting a body off between "go red" and "go
     * blue" leaves the light on whichever half the clock landed in. "Turn it off
     * at 9pm" is a Do schedule, a different tool.
     *
     * @param {object} routine - the routine row, already loaded
     * @param {object} context
     * @returns {Promise<boolean>}
     */
    async _allowsNow(routine, context) {
        // ★★ A SYSTEM ROUTINE IS NEVER GATED, AND THE RULE LIVES HERE RATHER THAN
        // ONLY AT THE WRITE PATH. system_key routines cannot be deleted or
        // switched off, precisely so the house cannot stop reporting itself — and
        // a narrow Allow attached to one would be that same shutdown wearing a
        // schedule. The command layer refuses to store the row as well, so the
        // table cannot hold a gate that silently does nothing, but the refusal
        // that MATTERS is the one an already-stored row still has to pass.
        //
        // It is answered FIRST so the system routines — the ones that fire on
        // every outage and every fault — never pay for the read below.
        if (routine.system_key) return true;

        const allow_cids = await this._allowCids(routine.routine_cid);
        if (allow_cids.length === 0) return true;

        if (await this.app.ScheduleAllow?.anyActive(allow_cids)) return true;

        // ★★ A HAND-RUN IGNORES THE GATE, AND THE WHOLE CHAIN COUNTS AS HAND-RUN.
        // The Allow says when the HOUSE may act on its own; a person pressing the
        // tile is not the house acting on its own, which is the same stance user
        // override takes when it stops routines fighting a manual flip. The flag
        // rides the context, so _executeRunRoutine's `{...context}` spread carries
        // it down — press Run on a routine whose third step runs another one and
        // the whole thing happens, rather than half of it stopping with no
        // explanation.
        //
        // ⚠ IT IS ITS OWN FLAG, NOT `user_initiated`. That one already answers a
        // different question — whether the device change that fired a watch was
        // caused by a person — and a hand-flipped switch tripping a motion watch
        // sets it while being nobody's hand-run of the routine.
        //
        // ★ TESTED HERE RATHER THAN AT THE TOP SO THE OVERRIDE IS ON RECORD. An
        // early return would be one line cheaper and would leave "why did the
        // sprinklers run at 2am?" unanswerable — the run would look exactly like
        // any other. Asking last costs a hand-run one indexed read and buys a log
        // line that names the reason.
        if (context?.by_hand) {
            log(this.app, 'INFO', 'Routine',
                `Routine "${routine.name}" is outside its Allow schedule - running ` +
                `anyway because it was started by hand`);
            return true;
        }

        log(this.app, 'INFO', 'Routine',
            `Routine "${routine.name}" is outside its Allow schedule - skipping`);
        return false;
    }

    /**
     * The Allow schedules this routine is gated on.
     *
     * One row per referenced cid, exactly as watch_mod stores a watch's — the
     * grouping IS the OR. Unlike watch_mod there is no per-row switch to honour:
     * a routine's escape hatch from its own Allow is to be run by hand, so the
     * table carries no `enabled` column to filter on. See migration 2079.
     *
     * @param {string} routine_cid
     * @returns {Promise<string[]>}
     */
    async _allowCids(routine_cid) {
        const rows = await this.app.Database.all(
            // The gates IN FORCE only. A held row is absent rather than marked,
            // so the caller's "no cids ⇒ ungated" branch catches it for free —
            // holding every Allow on a routine leaves it running unconstrained,
            // which is what suspending a constraint means and matches what the
            // same gesture does on a watch (Watch.readMods).
            `SELECT ref_cid FROM routine_mod
              WHERE routine_cid = ? AND modifier = 'schedule_allow' AND enabled = 1
              ORDER BY ref_cid`,
            [routine_cid]
        );
        return rows.map(row => row.ref_cid);
    }

    /**
     * Which routines reference `cid` as a modifier of `modifier` type, and would
     * deleting it silence them outright.
     *
     * The twin of Watch.watchesReferencingMod, and `sole` means the same thing
     * for the same reason: a routine gated on three Allow schedules keeps
     * running under the other two, so telling the user it will go quiet is
     * false. Only the routine whose entire OR-set is this one schedule stops.
     *
     * `kind` is stated rather than inferred by the caller, so the delete dialog
     * can merge these rows with the watch ones and let each row say what it is.
     *
     * @param {string} modifier - 'schedule_allow'
     * @param {string} cid      - the referenced cid about to be deleted
     * @returns {Promise<Array<{routine_cid, name, sole: boolean, kind: 'routine'}>>}
     */
    async routinesReferencingMod(modifier, cid) {
        const rows = await this.app.Database.all(
            `SELECT r.routine_cid, r.name,
                    (SELECT COUNT(*) FROM routine_mod m2
                      WHERE m2.routine_cid = r.routine_cid AND m2.modifier = ?) AS mod_count
               FROM routine r
               JOIN routine_mod m ON m.routine_cid = r.routine_cid
              WHERE m.modifier = ? AND m.ref_cid = ?
              ORDER BY r.name`,
            [modifier, modifier, cid]
        );

        return rows.map(row => ({
            routine_cid: row.routine_cid,
            name:        row.name,
            sole:        Number(row.mod_count) === 1,
            kind:        'routine',
        }));
    }

    /**
     * Does this action decline to hold up the next one?
     *
     * ★ THE COLUMN IS A REQUEST, THIS IS THE ANSWER. Both exclusions below are
     * enforced here rather than only hidden in the editor, because a stale
     * client, an imported routine or a direct API write would otherwise store a
     * flag the editor would never have offered — and the failure would be
     * silent reordering, which is the worst kind to debug.
     *
     * A `delay` cannot be parallel: its entire meaning is "the next step starts
     * later", which is a claim about the following line that a line running
     * beside it has no standing to make. A parallel delay would sleep in the
     * background and do nothing at all.
     *
     * A NOISEMAKER cannot be parallel: one output has one queue, so plays are
     * serialised whatever this says. Marking it would not buy concurrency, it
     * would only make the order ambiguous while looking like a promise. A GROUP
     * counts if ANY member sounds — a mixed group still ends up behind a
     * speaker's queue, and expanding it is the caller's job (DeviceService
     * deliberately answers null for a group cid).
     *
     * @param {object} action - routine_action row
     * @returns {boolean}
     */
    _runsInParallel(action) {
        if (!action?.is_parallel) return false;
        if (action.action_type === 'delay') return false;
        if (steersFlow(action)) return false;

        // The client half of this is canRunInParallel, and it now has a third
        // exclusion to mirror: a Tell Someone step whose channels include a
        // speaker is aimed at a noisemaker without saying so through target_cid.
        if (action.action_type === 'notify') {
            try { return !usesSpeaker(JSON.parse(action.params || '{}').channels); }
            catch { return true; }
        }

        // ⚠ THE SENTINEL IS RESOLVED FIRST, AND IT WAS NOT. '@speaker' is a
        // literal string here, so isAnnunciatorService never matched it and a
        // Play aimed at the house's default speaker escaped the noisemaker
        // exclusion entirely — the one target guaranteed to BE a noisemaker. It
        // was unreachable only because the editor cannot store that sentinel;
        // migration 2039's folded rows carry it, so it stopped being theoretical.
        const target_cid = this._resolveActionTarget(action, {});
        if (!target_cid) return true;

        if (isGroupCid(target_cid)) {
            const group = this.app.Group?.getGroup(target_cid);
            return !(group?.members ?? []).some(
                cid => this.app.DeviceService.isAnnunciatorService(cid));
        }
        return !this.app.DeviceService.isAnnunciatorService(target_cid);
    }

    /**
     * Run all linked actions for an owner, in the single execution_order the
     * user arranged them. The one dispatch path for both the Watch engine
     * (owner_cid 'Wsrc.…' — the source that fired, on_event '') and Mode select/deselect (owner_cid
     * 'Mode.…', on_event 'select'/'deselect').
     *
     * Every row is a 'Rout.…' and runs through executeRoutine, each with its own
     * event_id, all sharing the caller's parent_event_id.
     *
     * `a.params` is this reference's answer to a parameterized routine's
     * question — the value THIS watch, time-frame or mode wants it run with. It
     * belongs to the reference rather than the routine precisely because the
     * next time-frame down wants the same routine run with a different one.
     *
     * @param {string} owner_cid    'Wsrc.…' or 'Mode.…'
     * @param {string} [on_event]   '' for watches; 'select'/'deselect' for modes
     * @param {object} [context]    execution context passed to each action
     * @returns {Promise<number>}   number of actions dispatched
     */
    async runActions(owner_cid, on_event = '', context = {}) {
        const rows = await this.app.Database.all(
            `SELECT a.action_cid, a.execution_order, a.params, r.enabled AS routine_enabled
             FROM action a
             LEFT JOIN routine r ON r.routine_cid = a.action_cid
             WHERE a.owner_cid = ? AND a.on_event = ? AND a.enabled = 1
             ORDER BY a.execution_order`,
            [owner_cid, on_event]
        );

        // ★ A SKIPPED ROUTINE HERE BELONGS TO NO RUN. Each routine this owner
        // dispatches owns its own report (executeRoutine), so a watch or a mode
        // switched with nobody watching hands none in — and a missing or
        // disabled routine, which never starts, would say its sentence into
        // nothing. These go in a report of their own, closed below.
        const skips = context.report ?? newRunReport();
        const skipsContext = { ...context, report: skips };

        let dispatched = 0;
        for (const row of rows) {
            // ★ EVERY ACTION ROW IS A ROUTINE NOW. This forked on the cid's
            // prefix — Alert.… fired an alert, Rout.… ran a routine — and that
            // fork IS the duplication the whole alerts-into-routines change set
            // existed to remove: one list, two kinds of thing in it, two code
            // paths behind them. Migration 2036 rewrote all three Alert.… rows.
            //
            // Skip if disabled or missing (routine_enabled is NULL when the
            // routine row no longer exists). Both look healthy from the owner's
            // side, so leave a trace — otherwise disabling a shared routine
            // silently mutes every watch pointing at it.
            if (!row.routine_enabled) {
                log(this.app, 'WARN', 'Routine',
                    `Skipping ${row.action_cid} linked to ${owner_cid} — routine is ` +
                    `${row.routine_enabled == null ? 'missing' : 'disabled'}`);
                if (row.routine_enabled == null) {
                    this._report(skipsContext, { text: 'A routine this run needed no longer exists',
                                                 key: row.action_cid, cause: 'missing' });
                } else {
                    await this._reportRoutine(skipsContext, row.action_cid,
                        'is disabled, so it did not run', { cause: 'disabled' });
                }
                continue;
            }
            await this.executeRoutine(
                row.action_cid,
                { ...context, event_id: buildCid(ENTITY.EVENT) },
                referenceValue(row.params)
            );
            dispatched++;
        }
        if (skips !== context.report) {
            await this.app.Notification?.closeRunReport(skips, { source_cid: owner_cid, context });
        }
        return dispatched;
    }

    // ========================================================================
    // CONTEXT
    // ========================================================================

    /**
     * Build a minimal context for manual (non-watch) execution.
     * Watch._buildContext() is used for all watch-driven execution.
     *
     * @param {string}  routine_cid
     * @param {boolean} [dry_run=false]
     * @returns {object}
     */
    _buildDefaultContext(routine_cid, dry_run = false) {
        return {
            routine_cid,
            origin:                  ORIGIN.ROUTINE,
            run_by:            'manual',
            source_cluster_cid:  null,
            source_attribute_id: null,
            source_value:        null,
            subjects:            [],
            source_group_cid:    null,
            source_group_name:   null,
            depth:                   0,
            dry_run,
            started_at:              new Date().toISOString(),
            event_id:                buildCid(ENTITY.EVENT),
            parent_event_id:         null,
            user_initiated:          1,
            // ★ THE ONLY PLACE THIS IS SET. This context is built for exactly two
            // callers — routine.run and routine.dryRun — and both of them are a
            // person pressing something. Every other way in supplies its own
            // context (a watch's, a mode's, fireSystem's) and none of them
            // mentions the flag, so autonomous stays the default by omission
            // rather than by anyone remembering to say so. _executeRunRoutine
            // spreads the parent context, which is how the whole chain inherits
            // it. See _allowsNow.
            by_hand:                 true,
        };
    }

    // ========================================================================
    // ACTION DISPATCH
    // ========================================================================

    /**
     * Dispatch a single action row to its handler based on action_type.
     *
     * @param {object} action  - routine_action row
     * @param {object} context - Execution context
     */
    async _executeAction(action, context) {
        switch (action.action_type) {
            // Returned, so a handler that SKIPPED (false) is counted as skipped
            // rather than as run.
            case 'command':
                return await this._executeCommand(action, context);

            case 'write_attribute':
                return await this._executeWriteAttribute(action, context);

            case 'delay':
                await this._executeDelay(action, context);
                break;

            case 'run_routine':
                await this._executeRunRoutine(action, context);
                break;

            case 'set_mode':
                await this._executeSetMode(action, context);
                break;

            case 'clear_mode':
                await this._executeClearMode(action, context);
                break;

            case 'notify':
                await this._executeNotify(action, context);
                break;

            default:
                log(this.app, 'WARN', 'Routine',
                    `Unknown action type: "${action.action_type}" — skipping`);
                return false;
        }
    }

    // ========================================================================
    // ACTION HANDLERS
    // ========================================================================

    /**
     * Resolve an action's effective target_cid, expanding a SENTINEL target to
     * the device it names at execution time.
     *
     * '@watch' — the device that fired this execution. Lets one routine act on
     * "whatever tripped" rather than a fixed device: a band watch "if a light is
     * left on, turn IT off" works for every member of a group, scoping to
     * whichever member entered the band (Watch sets context.source_cluster_cid
     * per member).
     *
     * '@speaker' — the house's default speaker, right now.
     *
     * ★★ '@speaker' EXISTS BECAUSE THE ANSWER CANNOT BE COMPUTED IN SQL, and
     * that is worth stating because the obvious alternative was tried once and
     * deleted. An `audio` alert action with target_cid NULL meant "the default
     * speaker at fire time"; turning that into a routine `command` needs a
     * target, and the derivation is `outputEndpointId` — a hash inside the Local
     * adapter that no SQL expression reproduces. Migration 2031 hit the same
     * wall and answered it with a boot-time reconcile, which was deleted a
     * release later as a decoy. A sentinel needs no hash in SQL, no reconcile,
     * and no function that queries a column to guess at a value.
     *
     * ★ IT IS ALSO MORE FAITHFUL THAN A BAKED CID. NULL always meant "whatever
     * the default is WHEN THIS FIRES", so a routine that follows a changed
     * default preserves the old behaviour rather than freezing a snapshot of it.
     *
     * Returns the literal target_cid for normal actions, the resolved device for
     * a sentinel, or null when a sentinel can't resolve (a manual run with no
     * firing device; no default speaker configured) so the caller skips cleanly.
     *
     * @param {object} action
     * @param {object} context
     * @returns {string|null}
     */
    _resolveActionTarget(action, context) {
        if (action.target_cid === TARGET.WATCH) {
            return context?.source_cluster_cid ?? null;
        }
        if (action.target_cid === TARGET.SPEAKER) {
            // Asked of the adapter every time rather than cached: the whole
            // point is that it tracks the CURRENT default.
            return this.app.Local?.annunciatorClusterCid(
                this.app.config?.default_audio_device) ?? null;
        }
        return action.target_cid;
    }

    /**
     * Why a target came back empty, in the words of the sentinel that failed.
     *
     * ⚠ BOTH SKIP SITES NAMED '@watch', WHATEVER HAD ACTUALLY FAILED. There are
     * two sentinels and they fail for opposite reasons — no firing device, or no
     * speaker on the box — and a person grepping the log for why the house said
     * nothing was told, in both cases, about a firing device they had not asked
     * about. One sentence per sentinel, read by every site that can hit one.
     */
    _unresolvedTargetReason(action) {
        if (action.target_cid === TARGET.SPEAKER)
            return `acts on the default speaker, and none is set up`;
        if (action.target_cid === TARGET.WATCH)
            return `acts on whatever set off its watch, and no watch started this run`;
        return `acts on something that could not be found`;
    }

    /**
     * Send a cluster command to a device (or every member of a group) via
     * the protocol adapter.
     *
     * target_cid may be either:
     *   - a cluster_cid  (e.g. "Matter.fabric.node.ep.cluster")
     *   - a cluster_group_cid (e.g. "Group.<uuid>")
     *   - the '@watch' sentinel (resolved to the firing device)
     *
     * Group targets fan-out in parallel via Promise.allSettled().
     * params JSON contains named arguments per cluster_command_arg_dict.
     * Example: { "level": 128, "transitionTime": 10 }
     */
    async _executeCommand(action, context) {
        const target_cid = this._resolveActionTarget(action, context);
        if (target_cid == null) {
            log(this.app, 'WARN', 'Routine',
                `Command action ${this._unresolvedTargetReason(action)} ` +
                `(${action.target_cid ?? 'no target'}) — skipping`);
            this._reportStep(context, action, `skipped — it ${this._unresolvedTargetReason(action)}`);
            return false;
        }
        action = { ...action, target_cid };

        let args = {};
        if (action.params) {
            try {
                args = JSON.parse(action.params);
            } catch {
                throw new Error(`Invalid params JSON in command action: ${action.params}`);
            }
        }

        args = await this._resolveArgTokens(args, context);

        // processClusterCommand expects null (not {}) when there are no args,
        // because sendClusterCommand checks `value !== null` to build the payload.
        const value = Object.keys(args).length > 0 ? args : null;

        if (isGroupCid(action.target_cid)) {
            return await this._executeCommandOnGroup(action, context, value);
        }
        if (isKitCid(action.target_cid)) {
            return await this._executeKitOperate(action, context);
        }

        if (context.dry_run) {
            log(this.app, 'INFO', 'Routine',
                `[DRY RUN] Would send command "${action.command}" ` +
                `to ${action.target_cid} with args: ${JSON.stringify(args)}`);
            return;
        }

        const cmdResult = await this.app.DeviceService.processClusterCommand(
            action.target_cid, action.command, value, 'routine', context
        );
        if (cmdResult?.status === COMMAND_STATUS.ALREADY_IN_STATE) {
            log(this.app, 'INFO', 'Routine',
                `Command "${action.command}" skipped — already in state on ${action.target_cid}`);
        }

        // ★ AN OUTCOME THE ENGINE COUNTS AS A FAILURE MUST BE THROWN, because
        // the catch in run() is the ONLY thing that reads the user's "If this
        // fails" (routine_action.on_error). A returned status walks straight
        // past it and is tallied as a step that ran — which for a refused
        // interlock would report a lock as latched when the bolt never moved.
        //
        // isStepFailure holds the whole policy (shared/Shared.js). Every status
        // that existed before it keeps its old path; only a safety refusal is
        // new, and anything unrecognised fails closed.
        throwIfStepFailed(cmdResult, `Command "${action.command}"`, action.target_cid);

        // ⚠ A STEP THAT MAKES A NOISE IS NOT DONE UNTIL THE NOISE IS. Sending
        // only starts a sound, so without this the next step ran while the
        // speaker was still talking — "INTRUDER, LEAVE IMMEDIATELY" with the
        // hardware siren switched on over the top of it, three words in.
        // Nothing silent waits: whenSilent answers at once for every device
        // that cannot sound, which is why this is not gated on the command
        // name. See DeviceService.whenSilent.
        await this.app.DeviceService.whenSilent(action.target_cid);
        await this._whenFaded(cmdResult, value);
    }

    /**
     * A KIT step names the STATE to reach ("Closed"), never a cluster command:
     * Kit.operateTo presses the opener only when the door is in the other
     * state, refuses while that state is unknown, and is done when the door
     * sensor says so. A refusal or a door that never arrives is thrown, so
     * the step's "If this fails" reads it like any failed command.
     */
    async _executeKitOperate(action, context) {
        if (context.dry_run) {
            log(this.app, 'INFO', 'Routine',
                `[DRY RUN] Would move ${action.target_cid} to "${action.command}"`);
            return;
        }
        const result = await this.app.Kit.operateTo(action.target_cid, action.command, 'routine', context);
        if (result.already) {
            log(this.app, 'INFO', 'Routine',
                `Kit step "${action.command}" skipped — already in state on ${action.target_cid}`);
        }
    }

    /**
     * ★ A STEP THAT FADES IS NOT DONE UNTIL THE FADE IS. Sending only starts
     * it, so "fade down over 5 s, fade up over 5 s" sent the second command a
     * tenth of a second into the first and the two cancelled out. Same rule as
     * whenSilent, for light instead of sound. "Don't wait" is the way to run a
     * fade beside the next step.
     *
     * ⚠ ONLY THE FADE THE STEP ASKED FOR — its own transition_ms. The level
     * curve turns a plain On into a 5-second fade on the way out
     * (DeviceService._applyLevelCurve); waiting for that would slow every On
     * in every routine aimed at a light with a curve, a fade nobody wrote.
     *
     * Nothing to wait for when nothing was sent (already in state, refused).
     * The step's own await is raced against Stop, so a long fade never holds
     * a stopped chain.
     */
    async _whenFaded(result, value) {
        const ms = Number(value?.transition_ms);
        if (!(ms > 0)) return;
        if (result?.status !== COMMAND_STATUS.SENT && result?.status !== COMMAND_STATUS.VERIFIED) return;
        await new Promise(resolve => setTimeout(resolve, ms));
    }


    /**
     * Fan-out a command to all members of a group in parallel.
     * Logs individual member failures, then throws if any member failed
     * so the action-level on_error policy is respected by the caller.
     *
     * @param {object} action
     * @param {object} context
     * @param {object|null} value  - Pre-parsed args (or null)
     */
    async _executeCommandOnGroup(action, context, value) {
        const what = `Command "${action.command}"`;
        return this._fanOutToGroup(action, context, {
            skipped: `command "${action.command}"`,
            dry_run: `send command "${action.command}"`,
            settled: what,
        }, async cluster_cid => {
            const result = await this.app.DeviceService.processClusterCommand(
                cluster_cid, action.command, value, 'routine', context
            );
            // One member refused is one member that did not act, and
            // settleGroupResults tallies REJECTIONS — a resolved status object
            // counts as a success there however it reads. Same conversion as the
            // single-target path, applied per member.
            throwIfStepFailed(result, what, cluster_cid);

            // ⚠ COMMANDS WAIT FOR SILENCE, ATTRIBUTE WRITES DO NOT, and that is
            // the one real difference between the two fan-outs. A group of
            // annunciators must end the step with the LAST of them still
            // finishing; an attribute write has nothing to finish sounding.
            await this.app.DeviceService.whenSilent(cluster_cid);
            // Members fade together, so the step ends with one fade, not N.
            await this._whenFaded(result, value);
            return result;
        });
    }

    /**
     * Write a value directly to a writable cluster attribute.
     * target_cid may be a cluster_cid, a cluster_group_cid (fan-out), or the
     * '@watch' sentinel (resolved to the firing device).
     * params JSON: { "attribute_id": <int>, "value": <any> }
     */
    async _executeWriteAttribute(action, context) {
        const target_cid = this._resolveActionTarget(action, context);
        if (target_cid == null) {
            log(this.app, 'WARN', 'Routine',
                `write_attribute action ${this._unresolvedTargetReason(action)} ` +
                `(${action.target_cid ?? 'no target'}) — skipping`);
            this._reportStep(context, action, `skipped — it ${this._unresolvedTargetReason(action)}`);
            return false;
        }
        action = { ...action, target_cid };

        let parsed = {};
        try {
            parsed = JSON.parse(action.params || '{}');
        } catch {
            throw new Error(`Invalid params JSON in write_attribute action: ${action.params}`);
        }

        const { attribute_id, value } = parsed;
        if (attribute_id === undefined || value === undefined) {
            throw new Error(`write_attribute action requires attribute_id and value in params`);
        }

        if (isGroupCid(action.target_cid)) {
            return await this._executeWriteAttributeOnGroup(action, context, attribute_id, value);
        }

        if (context.dry_run) {
            log(this.app, 'INFO', 'Routine',
                `[DRY RUN] Would write attribute ${attribute_id}=${value} ` +
                `to ${action.target_cid}`);
            return;
        }

        const writeResult = await this.app.DeviceService.writeClusterAttribute(
            action.target_cid, attribute_id, value, 'routine', context
        );
        if (writeResult?.status === COMMAND_STATUS.ALREADY_IN_STATE) {
            log(this.app, 'INFO', 'Routine',
                `Write attribute ${attribute_id}=${value} skipped — already in state on ${action.target_cid}`);
        }

        throwIfStepFailed(writeResult, `Write attribute ${attribute_id}`, action.target_cid);
    }

    /**
     * Fan-out a write_attribute to all members of a group in parallel.
     * Follows the same error-aggregation pattern as _executeCommandOnGroup.
     *
     * @param {object} action
     * @param {object} context
     * @param {number} attribute_id
     * @param {*}      value
     */
    async _executeWriteAttributeOnGroup(action, context, attribute_id, value) {
        return this._fanOutToGroup(action, context, {
            skipped: `write_attribute ${attribute_id}=${value}`,
            dry_run: `write attribute ${attribute_id}=${value}`,
            settled: `Write attribute ${attribute_id}=${value}`,
        }, async cluster_cid => {
            const result = await this.app.DeviceService.writeClusterAttribute(
                cluster_cid, attribute_id, value, 'routine', context
            );
            throwIfStepFailed(result, `Write attribute ${attribute_id}`, cluster_cid);
            return result;
        });
    }

    /**
     * Send one step to every member of a group, in parallel, and settle as one.
     *
     * ★ THE SCAFFOLD WAS THE DUPLICATION, NOT THE STEP. Both callers resolved
     * the group, refused a missing one, logged and bailed on an empty one,
     * short-circuited a dry run, ran Promise.allSettled over the members and
     * handed the results to settleGroupResults — identically. Only the per-member
     * body and the wording differ, so only those are still written out.
     *
     * ⚠ IN PARALLEL, AND THAT IS THE POINT. A group of annunciators has to sound
     * TOGETHER; sending one after another staggers a siren across the house. The
     * step ends with the last member, which is the same rule a single target
     * follows, applied to every member.
     *
     * ⚠ THE THREE WORDINGS ARE NOT ONE STRING. `settled` reaches
     * settleGroupResults, which builds the Error a failed group throws — and
     * that message travels out through the action's on_error policy to a person.
     * The other two are log lines. They read differently on purpose and are
     * passed separately rather than derived, so tidying one cannot silently
     * reword what a user is told.
     *
     * @param {object}   action
     * @param {object}   context
     * @param {{skipped: string, dry_run: string, settled: string}} labels
     * @param {Function} perMember  cluster_cid → Promise, rejecting on failure
     * @returns {Promise<false|undefined>} false when the group is empty
     */
    async _fanOutToGroup(action, context, labels, perMember) {
        const group = this.app.Group.getGroup(action.target_cid);
        if (!group) {
            throw new Error(`Group not found: ${action.target_cid}`);
        }

        if (group.members.length === 0) {
            log(this.app, 'WARN', 'Routine',
                `Group "${group.name}" has no members — skipping ${labels.skipped}`);
            this._reportStep(context, action, `skipped — group "${group.name}" has no members`,
                { cause: `empty:${action.target_cid}` });
            return false;
        }

        if (context.dry_run) {
            log(this.app, 'INFO', 'Routine',
                `[DRY RUN] Would ${labels.dry_run} to ` +
                `${group.members.length} member(s) of group "${group.name}"`);
            return;
        }

        const results = await Promise.allSettled(group.members.map(perMember));
        await settleGroupResults(this.app, results, group, labels.settled);
    }

    /**
     * Pause execution for the specified number of milliseconds.
     * Skipped entirely in dry_run to keep validation fast.
     */
    async _executeDelay(action, context) {
        const ms = action.delay_ms ?? 0;

        if (context.dry_run) {
            log(this.app, 'INFO', 'Routine', `[DRY RUN] Would delay ${ms}ms`);
            return;
        }

        log(this.app, 'INFO', 'Routine', `Delay ${ms}ms`);
        await new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Invoke another routine recursively.
     * Passes a new context with incremented depth and updated run_by.
     * The depth guard in executeRoutine catches runaway chains.
     *
     * A nested routine is a caller like any other, so it answers the callee's
     * question from its own params. This needs no param-passing machinery: the
     * bind pass has already run over THIS action, so a run_routine row whose
     * params read {"value":"?"} arrives here holding the outer routine's value,
     * and one holding a literal passes that literal down.
     *
     * ★★ A CALLED ROUTINE THAT STOPPED ITSELF FAILS THIS STEP, so this step's
     * own on_error decides whether the caller stops too — and, if it does, the
     * caller is stopped in turn and ITS caller's Run Routine step fails. That is
     * the whole propagation: no flag travels up, each level decides. Before
     * this, executeRoutine swallowed every step failure and returned normally,
     * so "stop on error" on a Run Routine step never fired.
     *
     * ★ ONLY A STOP COUNTS — a failed step set to continue is its author saying
     * that failure is fine, and a routine that did not run at all (disabled,
     * outside its Allow schedule, already running) did not fail. The WHY was
     * already reported once, where it happened; this adds only who stopped.
     */
    async _executeRunRoutine(action, context) {
        const target_cid = action.target_routine_cid;
        if (!target_cid) {
            throw new Error(`run_routine action is missing target_routine_cid`);
        }

        log(this.app, 'INFO', 'Routine',
            `${context.dry_run ? '[DRY RUN] ' : ''}` +
            `Invoking nested routine ${target_cid} at depth ${context.depth + 1}`);

        const nested_context = {
            ...context,
            routine_cid:     target_cid,
            run_by:    context.routine_cid,
            depth:           context.depth + 1,
            event_id:        buildCid(ENTITY.EVENT),
            parent_event_id: context.event_id,
            // Fresh per call, and shared by reference with the called run —
            // _stopHere marks it. Never inherited: a grandchild gets its own.
            outcome:         { stopped: false },
        };
        await this.executeRoutine(target_cid, nested_context, referenceValue(action.params));
        await this._throwIfStopped(target_cid, nested_context);
    }

    /** Fail the Run Routine step whose called routine stopped itself. */
    async _throwIfStopped(routine_cid, nested_context) {
        if (nested_context.outcome.stopped) {
            const error = new Error(`"${await this._nameOf(routine_cid)}" stopped`);
            // Its own entries already say why — see RunReport.failureFields.
            error.code = 'CALLEE_STOPPED';
            throw error;
        }
    }

    /**
     * Activate a mode (deactivates all others — enforced by Mode service).
     *
     * The mode is `target_cid` — the same column every other action names its
     * subject in. It used to live in params as {"mode_cid":…}, where the cid
     * reference registry could not see it and so never flagged a step pointing
     * at a deleted mode (migration 2091).
     */
    async _executeSetMode(action, context) {
        const mode_cid = action.target_cid;
        if (!mode_cid) throw new Error(`set_mode action requires a target mode`);

        if (context.dry_run) {
            log(this.app, 'INFO', 'Routine', `[DRY RUN] Would set mode ${mode_cid}`);
            return;
        }

        // Cascade guard: a mode change runs the mode's select/deselect routines,
        // which may themselves change mode. Bail before the flip once the chain
        // reaches MAX_DEPTH so a routine↔mode loop can't run away.
        if (context.depth >= MAX_DEPTH) {
            log(this.app, 'ERROR', 'Routine',
                `set_mode to ${mode_cid} aborted — max cascade depth (${MAX_DEPTH}) reached`);
            throw new Error('the mode was not switched — too many routines and modes calling each other');
        }

        // The switch is recorded against THIS routine's event, so the mode row
        // continues the chain that reached it (unlock → watch → routine → mode)
        // instead of standing alone with no cause.
        await this.app.Mode.setActiveMode(mode_cid, {
            depth:           context.depth + 1,
            origin:          context.origin ?? ORIGIN.ROUTINE,
            parent_event_id: context.event_id,
            report:          context.report,
            // A Run by a person reaches the mode's routines too.
            by:              context.by ?? null,
        });
    }

    /**
     * Deactivate the current mode with no replacement.
     */
    async _executeClearMode(action, context) {
        if (context.dry_run) {
            log(this.app, 'INFO', 'Routine', `[DRY RUN] Would clear active mode`);
            return;
        }

        // Cascade guard — see _executeSetMode.
        if (context.depth >= MAX_DEPTH) {
            log(this.app, 'ERROR', 'Routine',
                `clear_mode aborted — max cascade depth (${MAX_DEPTH}) reached`);
            throw new Error('the mode was not cleared — too many routines and modes calling each other');
        }

        await this.app.Mode.clearActiveMode({
            depth:           context.depth + 1,
            origin:          context.origin ?? ORIGIN.ROUTINE,
            parent_event_id: context.event_id,
            report:          context.report,
            // A Run by a person reaches the mode's routines too.
            by:              context.by ?? null,
        });
    }

    /**
     * Fill {token} placeholders in a command's string arguments.
     *
     * ★ TOKEN RESOLUTION USED TO BE ALERT-ONLY, which is why a routine could not
     * say a device's name out loud without hardcoding it. A Play's Message is
     * the case that matters — `{message}` there is what makes the spoken line
     * and the emailed line the same sentence — but every string argument goes
     * through, because an argument that resolves in one command and not another
     * is a rule nobody can remember.
     *
     * Non-strings pass untouched: a Volume of 80 is a number, not a template.
     *
     * @param {object} args
     * @param {object} context
     * @returns {Promise<object>} a NEW args object; the caller's is not mutated
     */
    async _resolveArgTokens(args, context) {
        const Out_ = {};
        for (const [key, val] of Object.entries(args)) {
            Out_[key] = typeof val === 'string' && val.includes('{')
                ? await this.app.Notification._renderText(val, context)
                : val;
        }
        return Out_;
    }

    /**
     * Tell a PERSON — the routine action that replaces an alert's channels.
     *
     * params JSON: { channels, audience, annunciator_cid, play }
     *   channels         any of app_notification | email | sound | tts
     *   audience         ['all'] | ['role:admin', 'user:User.x'] — EMAIL ONLY
     *   annunciator_cid  the speaker, group or '@speaker' — SPEAKER CHANNELS ONLY
     *   Sound/Volume/…   the Play arguments, at the TOP LEVEL and PascalCase so
     *                    each is a leaf a "?" can be written on (see playArgsOf)
     *
     * ★★ SOUND AND SPEECH ARE CHANNELS, NOT A SEPARATE STEP. They used to be a
     * `command` row aimed at an annunciator, sitting immediately after this one:
     * every Play on the live database did, nine of ten as steps #1 and #2, and
     * the pair disagreed about is_parallel in every instance because those were
     * the two defaults rather than anyone's decision. Announcing one thing is one
     * step. `Play` itself is untouched and still reachable from a Control step —
     * this composes it, the way the email channel composes SMTP.
     *
     * ⚠ ONE SENTENCE, EVERY CHANNEL, AND IT LIVES ON THIS ACTION. It used to live
     * on the routine, which meant a step that said something could not show what
     * it said — the editor pointed at a collapsed card three sections up, and a
     * Play spoke by referencing `{message}`, a token that meant the routine's
     * sentence there and an incoming context value inside the routine's own
     * message field. One token, two meanings, told apart by which box it was
     * typed in. Migration 2039 moved the sentence here and the second meaning
     * went with it.
     *
     * ★ NO subject_template. The email's subject is the ROUTINE'S NAME —
     * _sendEmail already falls back to `alert.name`, which notify() fills with
     * it, so removing the field left one path rather than adding one. A routine
     * says what it is about in its name; a second box was only ever a chance for
     * the two to disagree.
     *
     * ★ ONE STEP CAN SAY IT ON BOTH CHANNELS. Telling somebody is one intent,
     * and splitting it across two rows made the user order and manage two lines
     * that always moved together. Delivery stays per-channel one level down:
     * Notification.notify() is the primitive, and its repeat-suppression
     * discriminator is keyed by channel so the app row cannot silence the email.
     *
     * ⚠ THE AUDIENCE IS THE EMAIL'S ALONE. An app notification goes to the whole
     * house by design — getInbox filters by admin-vs-system and never by
     * user_id — so the addressing fields are stored only when email is among the
     * channels. The editor hides them otherwise. A stored target_role that
     * nothing applies reads as a rule being followed; that is the same trap
     * argApplies guards on the command side.
     *
     * ⚠ IT HAS NO target_cid, AND THAT IS LOAD-BEARING RATHER THAN INCIDENTAL.
     * The offline-target skip earlier in executeRoutine is keyed on target_cid,
     * so "the email was skipped because a speaker was unplugged" is not merely
     * avoided here — it is unreachable. Do not give this action a target.
     *
     * ⚠⚠ THAT RULE SURVIVED GAINING A SPEAKER, WHICH IS WHY THE CID IS IN params.
     * The obvious shape for the merged step — put the annunciator in target_cid,
     * it is what the action aims at — reintroduces exactly the outcome above, and
     * silently: the step would vanish from the run with the email unsent because
     * a speaker in another room was unplugged. `annunciator_cid` lives in params
     * and its reachability is asked in _announceOnSpeaker, for that channel only.
     *
     * @param {object} action
     * @param {object} context
     */
    async _executeNotify(action, context) {
        const params = this._parseParams(action, 'notify');
        const channels = params.channels ?? [];

        // One predicate, asked here and by the editor's Save button, so a row
        // written by a stale tab is refused by the same rule that would have
        // stopped it being written.
        // ★ RESOLVED ONCE, HERE, FOR EVERY CHANNEL OF THIS ANNOUNCEMENT. The app
        // row, the email and the spoken line then come from ONE resolution, so
        // {device_name} cannot name one sensor on screen and another out
        // loud. It is also why the resolution is per ACTION rather than per
        // routine: two Tell Someone steps are two announcements and may say
        // different things, which the routine-level field could not express.
        //
        // ⚠ RESOLVED AGAINST THE CONTEXT AS IT ARRIVED, so a template containing
        // {message} still reads what fireSystem passed in (System Fault's fault
        // text). The local copy below is what every channel then sees.
        const message = await this.app.Notification._renderText(
            params.message ?? '', context);

        const problem = notifyProblem({
            channels,
            audience:        params.audience,
            annunciator_cid: params.annunciator_cid,
            message,
        });
        if (problem) throw new Error(`notify action is not deliverable: ${problem}`);

        // ⚠ A COPY, NOT AN ASSIGNMENT INTO context. Two Tell Someone steps in one
        // routine must not overwrite each other's sentence, and a step that says
        // nothing must not blank what a later {message} argument reads.
        const Said_ = { ...context, message };

        // ★ A DRY RUN MUST NOT SEND. This is the one action whose side effect
        // leaves the building — an email cannot be recalled after the fact —
        // so the guard sits before anything reaches Notification, not inside it.
        if (context.dry_run) {
            log(this.app, 'INFO', 'Routine',
                `[DRY RUN] Would notify via ${channels.join(' + ')}: "${message}"`);
            return;
        }

        // Concurrent, because no channel depends on another and email can block
        // for as long as an SMTP round-trip takes. The app notification is the
        // delivery that always works; queueing it behind a hung mail server would
        // be the one arrangement with nothing to recommend it.
        //
        // ⚠ ONE PLAY CARRIES BOTH SPEAKER CHANNELS, NOT ONE EACH. A sound and the
        // words after it are ONE announcement — that is what Repeat counts (see
        // Local._buildJobs) — so sending two Plays would queue them as two, and a
        // user who asked for two announcements would hear two chimes and one
        // message. The channels choose the PARTS of a single Play.
        const Sends_ = channels
            .filter(c => !SPEAKER_CHANNELS.includes(c))
            .map(channel => this.app.Notification.notify({
                source_cid: context.routine_cid,
                name:       context.routine_name ?? '',
                action:     { ...params, channel },
                context:    Said_,
            }));

        if (usesSpeaker(channels)) Sends_.push(this._announceOnSpeaker(channels, params, Said_));

        // ⚠ Promise.all, SO ANY CHANNEL FAILING FAILS THE STEP. Deliberate, and
        // narrower than it looks: an annunciator that is merely OFFLINE never
        // rejects (see _announceOnSpeaker), so the thing this actually reports is
        // a channel that tried and could not — never a speaker someone unplugged.
        await Promise.all(Sends_);
    }

    /**
     * Say and/or sound this routine's announcement on the chosen annunciator.
     *
     * ⚠ THE ANNUNCIATOR RIDES IN params, NEVER IN action.target_cid, and the
     * reason is written on _executeNotify: the offline-target skip in
     * executeRoutine is keyed on target_cid, so giving this action one would let
     * an unplugged speaker skip the EMAIL. Keeping the cid in params is what
     * keeps that outcome unreachable rather than merely unlikely — the speaker's
     * reachability is answered here, for the speaker channels alone.
     *
     * ★ IT BUILDS A Play AND HANDS IT TO _executeCommand, which is the whole
     * point of the merge. Group fan-out, the '@speaker' sentinel, dry-run and
     * "not done until the noise is" all already live there; a second dispatch
     * path would be a second set of those rules to keep in agreement.
     */
    async _announceOnSpeaker(channels, params, context) {
        const target_cid = params.annunciator_cid;

        // ── Is this server able to make this noise at all? ───────────────────
        // ★★ ASKED FIRST, BEFORE OFFLINE AND BEFORE THE REPEAT GATE, because it
        // is the only one of the three that can see the case. With no speaker
        // configured, '@speaker' resolves to nothing — and isTargetAvailable
        // reads an unresolvable target as AVAILABLE by contract, so the offline
        // check waves it through and _executeCommand drops it with a WARN naming
        // the wrong sentinel. A fresh install announced nothing, said nothing
        // about announcing nothing, and reported the routine as Completed.
        //
        // ⚠ NOT SET UP IS NOT OFFLINE. This asks whether the house HAS the
        // thing; the check below asks whether it is answering. Two different
        // repairs — install it, or plug it back in — so two different questions
        // in two different places.
        const Speaker_Channels = channels.filter(c => SPEAKER_CHANNELS.includes(c));
        const Facts_ = this.app.Notification.channelFacts({
            // Resolved through the executor's own resolver, so "does this step
            // have a speaker" is answered by the same code that will aim the
            // Play. A group or a named speaker passes through as itself; only
            // the sentinel can come back empty.
            speaker_configured: !!this._resolveActionTarget({ target_cid }, context),
        });
        const Unavailable_ = unavailableChannels(Speaker_Channels, Facts_);
        const Sounding_    = Speaker_Channels.filter(c => !Unavailable_[c]);

        const recordSkips = async () => {
            for (const [channel, reason] of Object.entries(Unavailable_)) {
                await this.app.Notification.recordChannelSkip({
                    source_cid: context.routine_cid,
                    name:       context.routine_name ?? '',
                    context,
                    channel,
                    reason,
                });
            }
        };

        // ★★ NOTHING LEFT TO SOUND — record and leave WITHOUT stamping the
        // repeat gate. Same reasoning the gate's own note gives for sitting
        // below the offline check: the window must not be spent on an
        // announcement that was never made.
        if (Sounding_.length === 0) { await recordSkips(); return; }

        // The same question executeRoutine asks of a normal action's target,
        // asked of this one channel. A speaker that is off carries no severity
        // at its importance, so it is a SKIP: the announcement still reached
        // every screen it was addressed to, and reporting a failure would spend
        // an abort on a house where nothing is wrong.
        if (this._targetUnavailable({ target_cid })) {
            log(this.app, 'WARN', 'Routine',
                `Tell Someone: speaker ${target_cid} is offline — sounded nothing, ` +
                `other channels unaffected`);
            return;
        }

        // ★ THE SAME GATE THE OTHER CHANNELS PASSED, asked for this one. The
        // speaker is reached as a Play command rather than through notify(), so
        // without this a flapping subsystem sends one email and speaks on every
        // cycle. 'speaker' is the discriminator for the same reason the senders
        // use their channel name: this must collapse repeats of ITSELF without
        // the email silencing it, or it silencing the email.
        //
        // ⚠ AFTER the availability check, not before. The gate stamps the clock
        // when it lets one through, so asking first would spend the window on an
        // announcement an offline speaker never made.
        if (this.app.Notification.isRepeatSuppressed({
            source_cid:       context.routine_cid,
            name:             context.routine_name ?? '',
            message_template: '{message}',
            context,
            discriminator:    'speaker',
        })) return;

        // The announcement is going ahead, so anything it could NOT carry is
        // recorded now — after the gate, so a suppressed repeat does not leave a
        // trail of skips for a sound nobody was going to hear anyway.
        await recordSkips();

        // Read by case, not from a nested object — see playArgsOf for why the
        // arguments are leaves. By the time this runs any "?" among them has
        // already been bound by executeRoutine, exactly as on a Play row.
        //
        // ★★ BUILT FROM `Sounding_`, NOT `channels` — THE CHIME STILL SOUNDS
        // WHEN THE WORDS CANNOT. A house with a speaker but no speech service
        // asked for "chime, then say there is water in the basement" and got
        // silence, because one unavailable half took the whole Play with it. It
        // now gets the chime: a siren for a leak is worth sounding without its
        // narration, the skipped words are on the record above, and every screen
        // in the house still has the sentence. The reverse case falls out of the
        // same line — words with no chime — because soundArg and Message each
        // read only their own channel.
        const Args_ = playArgsOf(params);
        Args_.Sound = soundArg(Sounding_, Args_.Sound);
        // '{message}' rather than the resolved text: _executeCommand resolves arg
        // tokens against the same context, so the spoken line and the emailed one
        // come from one resolution instead of two that can disagree.
        if (Sounding_.includes('tts')) Args_.Message = '{message}';
        else delete Args_.Message;

        try {
            await this._executeCommand(
                { target_cid, command: 'Play', params: JSON.stringify(Args_) }, context);
        } catch (error) {
            // The race the pre-check cannot close: reachable when asked, gone by
            // the time it was told. Same verdict, so the two cannot disagree.
            if (isExpectedOfflineSkip(this.app, error)) {
                log(this.app, 'WARN', 'Routine',
                    `Tell Someone: speaker ${target_cid} went offline mid-step — sounded nothing`);
                return;
            }
            throw error;
        }
    }

    /**
     * True when an action aims at a device that is currently OFFLINE.
     *
     * Reachability itself belongs to DeviceService.isTargetAvailable — read its
     * contract for why an unknown target counts as available and why a group cid
     * does. This function is only the routine-shaped question ("should I skip
     * this action?") asked of it.
     *
     * Derived on the spot rather than read from a column. It is an O(1) lookup
     * against the in-memory node index, and the moment it was stored it became
     * something an unrelated node's recovery could clear (see migration 0015).
     *
     * A target that is absent because it was DELETED is a different fault and is
     * already caught by is_dangling. A nested routine target returns false: it
     * checks its own actions when it runs.
     *
     * @param {object} action - { target_cid? }
     * @returns {boolean}
     */
    _targetUnavailable(action) {
        // `=== false`, not `!`: with no DeviceService at all the optional call
        // yields undefined, and negating that would skip every action in the
        // house rather than none of them.
        return this.app.DeviceService?.isTargetAvailable(action.target_cid) === false;
    }

    // ========================================================================
    // DANGLING FLAG MANAGEMENT
    // ========================================================================
    // Only REMOVAL writes these. A node merely going offline no longer touches
    // any row: "target unavailable" is derived from live node status at read
    // time (see migration 0015). That is what keeps a transient outage from
    // overwriting — and then clearing — a genuine dangling reference.

    /**
     * Flag every routine_action whose target_cid references a cluster belonging
     * to a node that has been REMOVED.
     * Group targets (target_cid starting with "Group.") are not affected —
     * a group dangles only if the group record itself is deleted.
     *
     * @param {object} db       - Database or transaction object
     * @param {string} node_cid
     */
    async flagActionsDanglingByNode(db, node_cid) {
        await db.run(
            `UPDATE routine_action
             SET is_dangling = 1, dangling_cid = target_cid
             WHERE target_cid LIKE ?`,
            [`${node_cid}.%`]
        );
    }

    /**
     * Flag every routine_action whose target_routine_cid references the given
     * routine. Called when a routine is deleted.
     *
     * @param {object} db           - Database or transaction object
     * @param {string} routine_cid  - The deleted routine
     */
    async flagActionsDanglingByRoutine(db, routine_cid) {
        await db.run(
            `UPDATE routine_action
             SET is_dangling = 1, dangling_cid = target_routine_cid
             WHERE target_routine_cid = ?`,
            [routine_cid]
        );
    }

    // ========================================================================
    // UTILITIES
    // ========================================================================

    /**
     * Parse action.params as JSON.
     * Throws a descriptive error if the JSON is invalid rather than silently
     * returning an empty object — caller receives a clear error message.
     *
     * @param {object} action
     * @param {string} action_type - Used in the error message
     * @returns {object}
     */
    _parseParams(action, action_type) {
        if (!action.params) return {};
        try {
            return JSON.parse(action.params);
        } catch {
            throw new Error(`Invalid params JSON in ${action_type} action: ${action.params}`);
        }
    }
}