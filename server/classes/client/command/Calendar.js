// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// CALENDAR HANDLERS — holiday sets (computed) + user special dates
// ============================================================================
// Date anchors, the parallel of Sun's time anchors: both resolve a name to an
// instant so a schedule of either kind can be written against it. Used by Allow
// segments and Do rows alike, which is why this is its own module rather than
// part of either.

export function calendarHandlers(app) {
    return {

        [COMMANDS.CALENDAR_GET_ALL]: async (params, _user) => {
            const year = params.year ?? new Date().getFullYear();
            // Calendar publishes the set catalog so the client never keeps a
            // second copy of it — adding a set stays a one-file change.
            const { sets, enabled } = app.Calendar
                ? app.Calendar.listSets()
                : { sets: [], enabled: [] };
            return {
                sets,
                holiday_sets: enabled,
                dates:  app.Calendar ? app.Calendar.listDates(year) : [],
                custom: app.Calendar ? app.Calendar.getCustom()     : [],
            };
        },

        [COMMANDS.CALENDAR_ADD_CUSTOM]: async (params, _user) => {
            requireParams(params, ['name', 'month', 'day']);
            const row = await app.Calendar.addCustom(
                params.name,
                Number(params.month),
                Number(params.day),
                params.year != null ? Number(params.year) : null
            );
            return { custom_date: row, custom: app.Calendar.getCustom() };
        },

        [COMMANDS.CALENDAR_UPDATE_CUSTOM]: async (params, _user) => {
            requireParams(params, ['holiday_id', 'name', 'month', 'day']);
            const row = await app.Calendar.updateCustom(
                params.holiday_id,
                params.name,
                Number(params.month),
                Number(params.day),
                params.year != null ? Number(params.year) : null
            );
            return { custom_date: row, custom: app.Calendar.getCustom() };
        },

        [COMMANDS.CALENDAR_DELETE_CUSTOM]: async (params, _user) => {
            requireParams(params, ['holiday_id']);
            await app.Calendar.deleteCustom(params.holiday_id);
            return { holiday_id: params.holiday_id, custom: app.Calendar.getCustom() };
        },

    };
}
