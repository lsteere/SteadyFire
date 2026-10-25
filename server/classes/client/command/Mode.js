// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, answerFields, actingPerson } from './_shared.js';
import { COMMANDS, ERRORS, ORIGIN } from '../../../../shared/Shared.js';
import { enabledFlag } from '../../../../shared/Utils.js';
import { answerOf } from '../../../../shared/RoutineParam.js';
import { newRunReport, replyLost } from '../../routine/RunReport.js';

// ============================================================================
// MODE HANDLERS — mode management
// ============================================================================

export function modeHandlers(app) {
    return {

        [COMMANDS.MODE_GET_ALL]: async (_params, _user) => {
            const modes = app.Mode ? await app.Mode.getAllModes() : [];
            // Attach each mode's routine links (its select/deselect routines, owned
            // in the unified `action` table) so the device "Control this" lens can
            // surface modes whose routines act on a service. Same two views as a
            // watch's: routine_runs keeps each link's answer to a parameterized
            // routine, routine_cids is the identity list derived from it.
            for (const mode of modes) {
                const rows = await app.Database.all(
                    `SELECT a.action_cid AS routine_cid, a.answer, a.answer_type
                     FROM action a
                     JOIN routine r ON r.routine_cid = a.action_cid
                     WHERE a.owner_cid = ?`,
                    [mode.mode_cid]
                );
                mode.routine_runs = rows.map(r => ({ routine_cid: r.routine_cid, answer: answerOf(r) }));
                mode.routine_cids = rows.map(r => r.routine_cid);
            }
            return {
                modes,
                activeMode: app.Mode ? await app.Mode.getActiveMode() : null,
                // Whether the Modes switch, off, still shows them (Mode.inUse).
                in_use:     app.Mode ? await app.Mode.inUse() : false,
            };
        },

        [COMMANDS.MODE_SET]: async (params, user, _token, _onProgress, connection) => {
            requireParams(params, ['mode_cid']);
            // The report rides back so the person who switched hears, on the
            // spot, what the mode's routines could not do — or, if the answer
            // can no longer reach them, by notice.
            const started_at = Date.now();
            const report = newRunReport({ watched: true });
            await app.Mode?.setActiveMode(params.mode_cid, { origin: ORIGIN.UI, report, by: actingPerson(user) });
            await app.Notification?.closeRunReport(report, {
                source_cid: params.mode_cid, undelivered: replyLost(connection, started_at) });
            return { mode_cid: params.mode_cid, run_report: report };
        },

        [COMMANDS.MODE_CLEAR]: async (_params, user, _token, _onProgress, connection) => {
            const started_at = Date.now();
            const report = newRunReport({ watched: true });
            await app.Mode?.clearActiveMode({ origin: ORIGIN.UI, report, by: actingPerson(user) });
            await app.Notification?.closeRunReport(report, {
                source_cid: null, undelivered: replyLost(connection, started_at) });
            return { run_report: report };
        },

        [COMMANDS.MODE_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const mode = await app.Mode.createMode(
                params.name.trim(),
                params.description?.trim() || null,
                params.icon || null
            );
            return { mode };
        },

        [COMMANDS.MODE_UPDATE]: async (params, user) => {
            requireParams(params, ['mode_cid', 'name']);
            const mode = await app.Mode.updateMode(
                params.mode_cid,
                params.name.trim(),
                params.description?.trim() || null,
                params.icon || null
            );
            return { mode };
        },

        [COMMANDS.MODE_DELETE]: async (params, user) => {
            requireParams(params, ['mode_cid']);

            const force = params.force ?? true;

            // Probe: everything the deletion breaks, from the same reader as the
            // editor's Used By. A watch listing several modes keeps firing in
            // the others — only one whose sole mode this is goes quiet. A routine
            // that switches to or tests this mode is flagged and stops at that step.
            // One that ASKS which mode loses nothing but a choice, so it is not named.
            // A watch or mode ANSWERING with this one (`kind`) loses its answer,
            // and then runs that routine with its marked steps skipped.
            if (!force) {
                const { watches, switches, checks, others } = await app.Mode.usedBy(params.mode_cid);
                const answers  = switches.filter(item => item.kind);
                const routines = [...switches.filter(item => !item.asks && !item.kind), ...checks, ...others]
                    .filter((item, i, all) => all.findIndex(x => x.owner_cid === item.owner_cid) === i);

                return {
                    confirm_required: watches.length + routines.length + answers.length > 0,
                    watches, routines, answers,
                };
            }

            await app.Mode.deleteMode(params.mode_cid);
            return { mode_cid: params.mode_cid };
        },

        [COMMANDS.MODE_GET_USED_BY]: async (params, _user) => {
            requireParams(params, ['mode_cid']);
            return await app.Mode.usedBy(params.mode_cid);
        },

        [COMMANDS.MODE_SAVE_ORDER]: async (params, user) => {
            requireParams(params, ['orders']);
            await app.Mode.saveSortOrder(params.orders);
            return {};
        },

        [COMMANDS.MODE_GET_ACTIONS]: async (params, user) => {
            requireParams(params, ['mode_cid']);
            const actions = await app.Mode.getModeActions(params.mode_cid);
            return { actions };
        },

        // Idempotent: links the action if it isn't linked, and updates its
        // position / parked flag if it is. The editor sends every current row
        // through here rather than sorting them into new-vs-existing itself.
        [COMMANDS.MODE_ADD_ACTION]: async (params, user) => {
            requireParams(params, ['mode_cid', 'action_cid', 'on_event']);
            const row = await app.Mode.setModeAction(
                params.mode_cid,
                params.action_cid,
                params.on_event,
                params.execution_order ?? 0,
                enabledFlag(params.enabled),
                answerFields(params)
            );
            return { action: row };
        },

        [COMMANDS.MODE_REMOVE_ACTION]: async (params, user) => {
            requireParams(params, ['mode_cid', 'action_cid', 'on_event']);
            await app.Mode.removeModeAction(
                params.mode_cid,
                params.action_cid,
                params.on_event
            );
            return { success: true };
        },

        // Standalone reorder. The mode editor no longer needs it — MODE_ADD_ACTION
        // carries execution_order for every row it writes — but it stays as the
        // narrow "just move these" operation for callers that aren't saving a
        // whole list (the MCP interface).
        [COMMANDS.MODE_REORDER_ACTIONS]: async (params, user) => {
            requireParams(params, ['items']);
            if (!Array.isArray(params.items) || params.items.length === 0) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'items must be a non-empty array');
            }
            await app.Mode.reorderModeActions(params.items);
            return { success: true };
        },

    };
}
