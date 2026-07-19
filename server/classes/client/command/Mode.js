// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';

// ============================================================================
// MODE HANDLERS — mode management
// ============================================================================

export function modeHandlers(app) {
    return {

        [COMMANDS.MODE_GET_ALL]: async (_params, _user) => {
            const modes = app.Mode ? await app.Mode.getAllModes() : [];
            // Attach each mode's routine_cids (its select/deselect routines, owned
            // in the unified `action` table) so the device "Control this" lens can
            // surface modes whose routines act on a service.
            for (const mode of modes) {
                const rows = await app.Database.all(
                    `SELECT a.action_cid AS routine_cid
                     FROM action a
                     JOIN routine r ON r.routine_cid = a.action_cid
                     WHERE a.owner_cid = ?`,
                    [mode.mode_cid]
                );
                mode.routine_cids = rows.map(r => r.routine_cid);
            }
            return {
                modes,
                activeMode: app.Mode ? await app.Mode.getActiveMode() : null,
            };
        },

        [COMMANDS.MODE_SET]: async (params, user) => {
            requireParams(params, ['mode_cid']);
            await app.Mode?.setActiveMode(params.mode_cid);
            return { mode_cid: params.mode_cid };
        },

        [COMMANDS.MODE_CLEAR]: async (_params, _user) => {
            await app.Mode?.clearActiveMode();
            return {};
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

            if (!force) {
                const watchRows = await app.Database.all(
                    `SELECT DISTINCT t.watch_cid, t.name
                     FROM watch t
                     JOIN watch_mod tm ON tm.watch_cid = t.watch_cid
                     WHERE tm.modifier = 'mode'
                       AND tm.value LIKE ?`,
                    [`%${params.mode_cid}%`]
                );

                const watches = watchRows.map(r => ({ watch_cid: r.watch_cid, name: r.name }));

                return {
                    confirm_required: watches.length > 0,
                    watches,
                };
            }

            await app.Mode.deleteMode(params.mode_cid);
            return { mode_cid: params.mode_cid };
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

        [COMMANDS.MODE_ADD_ACTION]: async (params, user) => {
            requireParams(params, ['mode_cid', 'action_cid', 'on_event']);
            const row = await app.Mode.addModeAction(
                params.mode_cid,
                params.action_cid,
                params.on_event,
                params.execution_order ?? 0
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
