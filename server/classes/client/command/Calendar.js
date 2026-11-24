// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';
import { cidName } from '../../../../shared/Utils.js';
import { ownersReferencing } from '../../storage/CidReferences.js';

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
                // Every date, offered or not: a schedule anchored to a date
                // whose set is off still names it.
                special_dates: app.Calendar ? app.Calendar.allDates() : [],
            };
        },

        // What uses these dates — asked before a Save that removes some, so
        // the confirm can name them. Each user of a date once per date.
        [COMMANDS.CALENDAR_GET_USES]: async (params, _user) => {
            requireParams(params, ['special_date_cids']);
            const rows = await ownersReferencing(app, params.special_date_cids);
            const seen = new Set();
            const uses = [];
            for (const { target_cid, owner_cid } of rows) {
                const key = `${target_cid}|${owner_cid}`;
                if (seen.has(key)) continue;
                seen.add(key);
                uses.push({ special_date_cid: target_cid, owner_cid, name: await cidName(app, owner_cid) });
            }
            return { uses };
        },

        // The whole list, as the Scheduling card's header Save keeps it.
        [COMMANDS.CALENDAR_SET_CUSTOM]: async (params, _user) => {
            requireParams(params, ['custom']);
            const custom = await app.Calendar.setCustom(params.custom);
            // A Do edge anchored to a date that moved was armed for the old day,
            // and a "skip holidays" time counts the user's dates as holidays.
            await app.rearmClockDriven();
            return { custom };
        },

    };
}
