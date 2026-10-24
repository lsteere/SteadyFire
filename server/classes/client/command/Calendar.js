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

        // The whole list, as the Scheduling card's header Save keeps it.
        [COMMANDS.CALENDAR_SET_CUSTOM]: async (params, _user) => {
            requireParams(params, ['custom']);
            return { custom: await app.Calendar.setCustom(params.custom) };
        },

    };
}
