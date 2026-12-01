// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MODE
// ============================================================================
// Manages system modes (Home, Away, Sleep, etc.)
// Modes are a global system state — mutually exclusive, only one active
// at a time. Many components reference the active mode: watches check it,
// the UI displays it, routines condition on it.
//
// Responsibilities:
// - Mode CRUD operations
// - Active mode tracking (enforces mutual exclusivity)
// - Broadcasting mode changes to clients
// - Running linked routines on mode select/deselect
//
// Does NOT know about:
// - Routine execution logic
// - Watch evaluation
// - Protocol-specific anything
// ============================================================================

import { EVENTS, ORIGIN, LOG_EVENT } from '../../../shared/Shared.js';
import { log, buildCid, enabledFlag, cidName } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { TEST_KIND, STEP } from '../../../shared/RoutineBlocks.js';
import { isScheduleSql } from '../../../shared/WatchKind.js';
import { PARAM_MARK, answerOf } from '../../../shared/RoutineParam.js';
import { anyReferenceTo, ownersReferencing } from '../storage/CidReferences.js';
import { REMOVED_HOW } from './RemovedNames.js';

export class Mode {
    constructor(app) {
        this.app = app;
    }

    // ========================================================================
    // QUERIES
    // ========================================================================

    async getActiveMode() {
        return await this.app.Database.get(`SELECT * FROM mode WHERE is_active = 1`);
    }

    async getAllModes() {
        return await this.app.Database.all(`SELECT * FROM mode ORDER BY COALESCE(sort, 9999), name`);
    }

    /**
     * Is anything built around modes? With the Modes feature switched off they
     * show only while this answers true (useModesOffer in the client). A fresh
     * install is SEEDED with Home, Away and Sleep, so "a mode exists" cannot be
     * the test the other switches use: off would then never hide anything.
     * While nothing uses a mode, which one is active changes nothing, so hiding
     * them hides nothing that works.
     *
     * The registry answers for every column that names a mode. The rest name
     * none: a Change Mode step that asks for its mode, a Clear, a "switching
     * from / to no mode" test, and a mode's own routines.
     *
     * ⚠ A failed read answers TRUE — hiding modes in use is the harmful way.
     */
    async inUse() {
        if (await anyReferenceTo(this.app, 'mode')) return true;
        try {
            const row = await this.app.Database.get(
                `SELECT 1 AS used WHERE
                        EXISTS (SELECT 1 FROM routine_action WHERE action_type IN (?, ?))
                     OR EXISTS (SELECT 1 FROM routine_condition WHERE test_kind IN (?, ?))
                     OR EXISTS (SELECT 1 FROM action a JOIN mode m ON m.mode_cid = a.owner_cid)`,
                [STEP.SET_MODE, STEP.CLEAR_MODE, TEST_KIND.MODE_FROM, TEST_KIND.MODE_TO]
            );
            return !!row;
        } catch (error) {
            log(this.app, 'ERROR', 'Mode', 'Mode usage check failed', error);
            return true;
        }
    }

    async getModeById(mode_cid) {
        return await this.app.Database.get(
            `SELECT * FROM mode WHERE mode_cid = ?`, [mode_cid]
        );
    }

    /**
     * Everything that uses this mode, by HOW it uses it: the watches and Do
     * schedules that fire only in it, the routines whose Change Mode step
     * switches to it, and the routines whose If tests it. Read by the mode
     * editor's Used By section AND by the delete probe, so the confirm names
     * every record the delete would break — it used to ask only the watches.
     *
     * Watches come from watchesReferencingMod, which also answers whether this
     * is the watch's ONLY mode. The rest is the registry read backwards, so a
     * new column naming a mode lands in `others` rather than nowhere.
     *
     * ★ A link or a Run Routine step ANSWERING "which mode?" with this one
     * switches to it through the routine it runs, so it is listed under
     * `switches` too — a When by its watch, a mode by itself (`kind` says
     * which; a routine row has none).
     *
     * ★ A routine whose Change Mode step ASKS which mode ('?' in target_cid)
     * can switch to this one too, so it is listed under EVERY mode, marked
     * `asks`. It names no mode, which is why the registry cannot find it — and
     * why it is no loss to delete: the routine just has one fewer to offer.
     *
     * @param {string} mode_cid
     * @returns {Promise<{watches: object[], switches: object[], checks: object[], others: object[]}>}
     */
    async usedBy(mode_cid) {
        const [watches, rows] = await Promise.all([
            this.app.Watch.watchesReferencingMod('mode', mode_cid),
            ownersReferencing(this.app, mode_cid),
        ]);
        const lists = { switches: [], checks: [], others: [] };
        const listOf = { routine_action: lists.switches, routine_condition: lists.checks };
        for (const { owner_cid, table } of rows) {
            if (table === 'watch_mod') continue;
            if (table === 'action') {
                const owner = await this._linkOwner(owner_cid);
                if (!lists.switches.some(item => item.owner_cid === owner.owner_cid)) lists.switches.push(owner);
                continue;
            }
            const list = listOf[table] ?? lists.others;
            if (list.some(item => item.owner_cid === owner_cid)) continue;
            list.push({ owner_cid, name: await cidName(this.app, owner_cid) });
        }
        const asking = await this.app.Database.all(
            `SELECT DISTINCT routine_cid FROM routine_action
              WHERE action_type = ? AND target_cid = ?`, [STEP.SET_MODE, PARAM_MARK]);
        for (const { routine_cid } of asking) {
            if (lists.switches.some(item => item.owner_cid === routine_cid)) continue;
            lists.switches.push({ owner_cid: routine_cid, name: await cidName(this.app, routine_cid), asks: true });
        }
        for (const list of Object.values(lists)) list.sort((a, b) => String(a.name).localeCompare(String(b.name)));
        return { watches, ...lists };
    }

    /**
     * Who holds one `action` link, as Used By names it. A watch owns its links
     * through its Whens, so a When is named as its watch; the only other owner
     * is a mode. The JOIN says which, never the cid's prefix.
     */
    async _linkOwner(owner_cid) {
        const watch = await this.app.Database.get(
            `SELECT w.watch_cid, w.name, ${isScheduleSql('w')} AS is_schedule
               FROM watch_source s JOIN watch w ON w.watch_cid = s.watch_cid
              WHERE s.source_cid = ?`, [owner_cid]);
        if (watch) {
            return { owner_cid: watch.watch_cid, name: watch.name,
                     kind: Number(watch.is_schedule) === 1 ? 'schedule_do' : 'watch' };
        }
        return { owner_cid, name: await cidName(this.app, owner_cid), kind: 'mode' };
    }

    // ========================================================================
    // STATE MANAGEMENT
    // ========================================================================

    /**
     * Set the active mode. Deactivates all other modes first
     * (mutually exclusive).
     *
     * @param {string} mode_cid - Mode composite ID
     * @param {object} [context] - Who is switching, and from where.
     * @param {number} [context.depth=0] - Cascade depth of the caller. A routine's
     *   set_mode action passes its own depth+1 so the mode's select/deselect
     *   routines continue the recursion count and the engine's MAX_DEPTH guard
     *   governs routine→mode→routine chains. User/watch-initiated changes
     *   start at 0.
     * @param {string} [context.origin=ORIGIN.UI] - What caused the switch.
     * @param {string} [context.parent_event_id] - The event this switch answers,
     *   so the recorded row joins that chain instead of starting a new one.
     * @param {object} [context.by] - The person who switched from the app
     *   ({ user_id, name } — see actingPerson). Named on the mode row and
     *   handed to the mode's routines, so what they do names them too.
     * @param {object} [context.report] - A run report (Routine's newRunReport)
     *   the mode's routines write their problems into, so the person who
     *   switched hears what did not happen. The mode still changes: refusing
     *   Away over one unlocked door would leave every other part of Away undone.
     * @param {boolean} [context.by_hand] - The switch is a step of a routine a
     *   person pressed Run on, so its routines pass their Allow gates like the
     *   rest of that chain (Routine._allowsNow). Never set by a mode tile: that
     *   asks for the mode, not for each of its routines.
     * @returns {object|null} The activated mode
     */
    async setActiveMode(mode_cid, { depth = 0, origin = ORIGIN.UI, parent_event_id = null, report = null, by = null, by_hand = false } = {}) {
        const mode = await this.getModeById(mode_cid);
        if (!mode) throw new Error(`Mode not found: ${mode_cid}`);

        // The switch is not instant — the two routine passes below can run for
        // several seconds. Say so up front, so every client can show the picked
        // mode as working while the mode it is replacing stays the active one.
        // The mode has NOT changed yet; MODE_CHANGED at the bottom is still the
        // only event that says it has.
        this.app.broadcastEvent(EVENTS.MODE_CHANGING, { mode });

        // The switch's own row id, minted BEFORE its routines run so they can
        // name it as their parent — see _runModeActions. The row itself is
        // still written only once the switch is real, below.
        const event_id = buildCid(ENTITY.EVENT);

        try {
            // Run deselect routines for the outgoing mode before making any changes.
            const outgoing = await this.getActiveMode();
            const pass = { depth, report, by, by_hand, event_id,
                           mode_switch: { from: outgoing?.mode_cid ?? null, to: mode_cid } };
            if (outgoing) {
                await this._runModeActions(outgoing.mode_cid, 'deselect', pass);
            }
            if (report?.stopped) return this._switchStopped(mode, outgoing);

            // Deactivate all modes (mutually exclusive)
            await this.app.Database.run(`UPDATE mode SET is_active = 0`);

            // Activate the specified mode
            await this.app.Database.run(
                `UPDATE mode SET is_active = 1 WHERE mode_cid = ?`, [mode_cid]
            );

            // Run select routines for the newly activated mode.
            await this._runModeActions(mode_cid, 'select', pass);
            if (report?.stopped) return this._switchStopped(mode, outgoing);

            // ★ RECORDED HERE, WHERE THE SWITCH IS REAL. A mode is not changed
            // until its routines have run, so a row written any earlier would
            // claim a switch that could still fail — and the catch below exists
            // precisely because that happens. This is the only place that knows
            // both which mode is going and which is arriving.
            //
            // Recorded at all because nothing did: the mode was broadcast live
            // and then forgotten, so "why is the server in Home?" was a question
            // the log could not answer from any screen. The row carries its
            // parent, so it joins the chain that caused it — the unlock, the
            // watch and the routine that set it — rather than appearing as an
            // event with no cause. The routines it ran already name it as
            // their parent, so the chain continues through it.
            this.app.EventLog?.record({
                event_id,
                parent_event_id,
                event_type:   LOG_EVENT.MODE_CHANGE,
                source:       'system',
                target_cid:   mode_cid,
                old_value:    outgoing?.name ?? null,
                new_value:    mode.name,
                initiated_by: origin,
                metadata:     by ? { by } : null,
            });
        } catch (err) {
            // Nothing is going to arrive to retire the "working" state, so retire
            // it here before the failure propagates.
            this.app.broadcastEvent(EVENTS.MODE_CHANGING, { mode: null });
            throw err;
        }

        log(this.app, 'INFO', 'Mode', `Mode changed to: ${mode?.name}`);

        this._changed(mode);

        return mode;
    }

    /**
     * Clear the active mode (no mode active).
     *
     * @param {object} [context] - See setActiveMode.
     */
    async clearActiveMode({ depth = 0, origin = ORIGIN.UI, parent_event_id = null, report = null, by = null, by_hand = false } = {}) {
        const outgoing = await this.getActiveMode();
        const event_id = buildCid(ENTITY.EVENT);     // see setActiveMode
        if (outgoing) {
            await this._runModeActions(outgoing.mode_cid, 'deselect',
                { depth, report, by, by_hand, event_id, mode_switch: { from: outgoing.mode_cid, to: null } });
            // Stopped by hand: the mode is not cleared — see _switchStopped.
            if (report?.stopped) {
                log(this.app, 'WARN', 'Mode', `Clearing ${outgoing.name} was stopped — mode unchanged`);
                return;
            }
        }

        await this.app.Database.run(`UPDATE mode SET is_active = 0`);

        // The server leaving a mode is as much a switch as entering one, and it
        // is recorded against the mode that ENDED — the only cid the row has to
        // hang on, and the timeline that a reader asking "when did Away stop?"
        // is looking at.
        if (outgoing) {
            this.app.EventLog?.record({
                event_id,
                parent_event_id,
                event_type:   LOG_EVENT.MODE_CHANGE,
                source:       'system',
                target_cid:   outgoing.mode_cid,
                old_value:    outgoing.name,
                new_value:    null,
                initiated_by: origin,
                metadata:     by ? { by } : null,
            });
        }

        log(this.app, 'INFO', 'Mode', 'Active mode cleared');

        this._changed(null);
    }

    // ── Private helpers ──────────────────────────────────────────────────────

    /**
     * The active mode changed: every client is told, and so is the watch
     * engine — a watch gated on a mode may owe a state When that came due while
     * the server was in another one (Watch.gateMayHaveOpened). The one way a
     * mode change is announced, so none of the three ways to change it can
     * forget the watches.
     *
     * ★ NOT AWAITED. A Change Mode step waits on setActiveMode, and must not
     * also wait on whatever the watches it sets off go on to run.
     */
    _changed(mode) {
        this.app.broadcastEvent(EVENTS.MODE_CHANGED, { mode });
        this.app.Watch?.gateMayHaveOpened().catch(err =>
            log(this.app, 'ERROR', 'Mode', 'Could not ask the watches owed a mode', err));
    }

    /**
     * A switch whose routines were stopped by hand (Routine.stopRoutine) does
     * not happen: the mode has not changed until its routines finish, and these
     * never did. The is_active flip between the two passes is put back, and the
     * "working" state retired, since no MODE_CHANGED is coming to retire it.
     * Clients were never told the mode changed, so there is nothing to undo there.
     *
     * @returns {null} no mode was activated
     */
    async _switchStopped(mode, outgoing) {
        await this.app.Database.run(`UPDATE mode SET is_active = 0`);
        if (outgoing) {
            await this.app.Database.run(
                `UPDATE mode SET is_active = 1 WHERE mode_cid = ?`, [outgoing.mode_cid]);
        }
        this.app.broadcastEvent(EVENTS.MODE_CHANGING, { mode: null });
        log(this.app, 'WARN', 'Mode',
            `Switch to ${mode.name} was stopped — mode stays ${outgoing?.name ?? 'none'}`);
        return null;
    }

    /**
     * Run one pass (select or deselect) of a mode's routines.
     *
     * ★ `event_id` IS THE SWITCH'S OWN ROW, and every routine run here is its
     * child. Without it the routines were recorded with no parent: an app
     * switch was a lone row with nothing before or after it, and even a fob
     * press's chain stopped at the switch while "Mode - Sleep" and everything
     * it did floated as a separate story. The row is written after these
     * routines (a switch is not real until they finish), so for those seconds
     * a child names a parent not yet written — harmless, nothing joins on it.
     * A stopped or failed switch never writes it, and its routines read as
     * they always did: run by a mode, with nothing above.
     */
    async _runModeActions(mode_cid, on_event, { depth = 0, report = null, mode_switch = null, by = null, by_hand = false, event_id = null } = {}) {
        // Routines AND alerts linked to this mode/event, dispatched through the
        // single shared path (same one the Watch engine uses). `depth` carries
        // the caller's cascade depth so a routine that changes mode does not reset
        // the recursion counter — the engine's MAX_DEPTH guard then bounds
        // routine→mode→routine loops.
        //
        // ★ `mode_switch` ({ from, to }, a null end = no mode) is BOTH ends of
        // the switch, handed to both passes. It is what an If's "Switching from
        // / to" test reads: inside the switch the active mode is only ever the
        // end the routine already knows — the old one during deselect, the new
        // one during select. It rides the context, so a Run Routine step
        // inherits it, and a Set Mode step starts its own switch with its own.
        await this.app.Routine?.runActions(mode_cid, on_event,
            { origin: ORIGIN.MODE, run_by: 'mode', depth, mode_switch, parent_event_id: event_id,
              ...(report ? { report } : {}),
              ...(by ? { by } : {}),
              // Only ever true: absent is how every other run says "not by hand".
              ...(by_hand ? { by_hand } : {}) });
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    async createMode(name, description = null, icon = null) {
        const mode_cid  = buildCid(ENTITY.MODE);
        const created_at = new Date().toISOString();
        await this.app.Database.run(
            `INSERT INTO mode (mode_cid, name, description, icon, is_active, created_at) VALUES (?, ?, ?, ?, 0, ?)`,
            [mode_cid, name, description, icon, created_at]
        );
        log(this.app, 'INFO', 'Mode', `Mode created: ${name}`);
        return { mode_cid, name, description, icon, is_active: 0, created_at };
    }

    async updateMode(mode_cid, name, description = null, icon = null) {
        const mode = await this.getModeById(mode_cid);
        if (!mode) throw new Error(`Mode not found: ${mode_cid}`);
        await this.app.Database.run(
            `UPDATE mode SET name = ?, description = ?, icon = ? WHERE mode_cid = ?`,
            [name, description, icon, mode_cid]
        );
        log(this.app, 'INFO', 'Mode', `Mode updated: ${name}`);
        return { ...mode, name, description, icon };
    }

    async saveSortOrder(orders) {
        for (const { mode_cid, sort } of orders) {
            await this.app.Database.run(
                `UPDATE mode SET sort = ? WHERE mode_cid = ?`, [sort, mode_cid]
            );
        }
        log(this.app, 'INFO', 'Mode', 'Sort order saved');
    }

    async deleteMode(mode_cid) {
        const mode = await this.getModeById(mode_cid);
        if (!mode) throw new Error(`Mode not found: ${mode_cid}`);
        await this.app.RemovedNames.record([mode_cid], REMOVED_HOW.DELETED);
        await this.app.Database.run(`DELETE FROM action WHERE owner_cid = ?`, [mode_cid]);
        await this.app.Database.run(`DELETE FROM mode WHERE mode_cid = ?`, [mode_cid]);
        log(this.app, 'INFO', 'Mode', `Mode deleted: ${mode.name}`);
        if (mode.is_active) {
            this._changed(null);
        }
    }

    // ========================================================================
    // MODE ACTIONS  (linked routines AND alerts, via the unified `action` table)
    // ========================================================================
    // A mode owns actions keyed by on_event ('select' / 'deselect'). The action
    // kind (routine vs alert) is carried in the action_cid prefix, so there is
    // no kind column or argument — the name resolves polymorphically against
    // both target tables.

    async getModeActions(mode_cid) {
        const rows = await this.app.Database.all(
            `SELECT a.owner_cid AS mode_cid, a.action_cid, a.on_event,
                    a.execution_order, a.enabled, a.answer, a.answer_type,
                    r.name AS name
             FROM action a
             LEFT JOIN routine r  ON r.routine_cid = a.action_cid
             WHERE a.owner_cid = ?
             ORDER BY a.on_event, a.execution_order`,
            [mode_cid]
        );
        return rows.map(_linkRow);
    }

    /**
     * Put an action on a mode's list, or update the one already there.
     *
     * An UPSERT rather than a plain insert, because (owner_cid, action_cid,
     * on_event) is the row's whole identity: everything else about it —
     * position, and whether the user has parked it — is a mutable property of a
     * link that already exists. Inserting-only forced the editor to work out
     * which rows were new and route every other change down a separate command,
     * and left "the user switched this one off" with no path at all. One
     * idempotent write is a smaller idea than a fourth single-purpose command,
     * and it is what the watch and routine editors already do with their own
     * action lists.
     *
     * @param {number} [enabled=1] 0 parks the link — the mode still fires, this
     *                             one entry sits it out. Mode.js skips it at run
     *                             time and the System Monitor counts it.
     * @param {{answer: string|null, answer_type: string|null}} [answer] This
     *                             mode's answer to a parameterized routine's
     *                             question, as answerFields stores it. Part of the
     *                             link, like position and enabled, so it is
     *                             written by the same idempotent upsert.
     */
    async setModeAction(mode_cid, action_cid, on_event, execution_order, enabled = 1,
                        { answer = null, answer_type = null } = {}) {
        if (on_event !== 'select' && on_event !== 'deselect') {
            throw new Error(`Invalid on_event: ${on_event}`);
        }
        await this.app.Database.run(
            `INSERT INTO action (owner_cid, action_cid, on_event, execution_order, enabled,
                                 answer, answer_type)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (owner_cid, action_cid, on_event)
             DO UPDATE SET execution_order = excluded.execution_order,
                           enabled         = excluded.enabled,
                           answer          = excluded.answer,
                           answer_type     = excluded.answer_type`,
            [mode_cid, action_cid, on_event, execution_order, enabledFlag(enabled), answer, answer_type]
        );
        const row = await this.app.Database.get(
            `SELECT a.owner_cid AS mode_cid, a.action_cid, a.on_event,
                    a.execution_order, a.enabled, a.answer, a.answer_type,
                    r.name AS name
             FROM action a
             LEFT JOIN routine r  ON r.routine_cid = a.action_cid
             WHERE a.owner_cid = ? AND a.action_cid = ? AND a.on_event = ?`,
            [mode_cid, action_cid, on_event]
        );
        return row ? _linkRow(row) : row;
    }

    async removeModeAction(mode_cid, action_cid, on_event) {
        await this.app.Database.run(
            `DELETE FROM action
             WHERE owner_cid = ? AND action_cid = ? AND on_event = ?`,
            [mode_cid, action_cid, on_event]
        );
    }

    async reorderModeActions(items) {
        for (const { mode_cid, action_cid, on_event, execution_order } of items) {
            await this.app.Database.run(
                `UPDATE action SET execution_order = ?
                 WHERE owner_cid = ? AND action_cid = ? AND on_event = ?`,
                [execution_order, mode_cid, action_cid, on_event]
            );
        }
    }
}

/** A mode's link row as the wire carries it: its answer as a plain value. */
function _linkRow({ answer_type, ...row }) {
    return { ...row, answer: answerOf({ answer: row.answer, answer_type }) };
}
