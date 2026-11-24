// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';

// ============================================================================
// ALLOW-SCHEDULE HANDLERS — the reusable time predicates that gate a watch
// ============================================================================
// These serve the Allow kind of schedule only: the reusable predicate that GATES
// a watch. The Do kind is a watch whose sources fire on a clock moment, so it is
// created and read through the WATCH_* commands and never reaches this file.

export function scheduleAllowHandlers(app) {
    return {

        [COMMANDS.SCHEDULE_ALLOW_GET_ALL]: async (_params, _user) => {
            return { schedule_allows: app.ScheduleAllow ? await app.ScheduleAllow.getAll() : [] };
        },

        [COMMANDS.SCHEDULE_ALLOW_GET]: async (params, _user) => {
            requireParams(params, ['schedule_allow_cid']);
            return { schedule_allow: await app.ScheduleAllow.getById(params.schedule_allow_cid) };
        },

        [COMMANDS.SCHEDULE_ALLOW_CREATE]: async (params, _user) => {
            requireParams(params, ['name']);
            const schedule_allow = await app.ScheduleAllow.create(
                params.name,
                params.description ?? null,
                params.segments ?? []
            );
            return { schedule_allow };
        },

        // Copy a schedule, made where the schedule lives. getById projects
        // through _loadAllSegments — every segment including the HELD ones —
        // so the copy is the same schedule, keeping which of its times the user
        // had switched off. A card rebuilding the payload had to know that.
        [COMMANDS.SCHEDULE_ALLOW_DUPLICATE]: async (params, _user) => {
            requireParams(params, ['schedule_allow_cid', 'name']);
            const source = await app.ScheduleAllow.getById(params.schedule_allow_cid);
            if (!source) {
                throw new CommandError(ERRORS.NOT_FOUND,
                    `Schedule not found: ${params.schedule_allow_cid}`);
            }
            const schedule_allow = await app.ScheduleAllow.create(
                params.name,
                source.description ?? null,
                source.segments ?? []
            );
            return { schedule_allow };
        },

        [COMMANDS.SCHEDULE_ALLOW_UPDATE]: async (params, _user) => {
            requireParams(params, ['schedule_allow_cid', 'name']);
            const schedule_allow = await app.ScheduleAllow.update(
                params.schedule_allow_cid,
                params.name,
                params.description ?? null,
                params.segments ?? []
            );
            // A watch owed a When by this schedule may be let in now, and one
            // still shut out waits for the new times' next opening.
            await app.Watch?.gateMayHaveOpened();
            return { schedule_allow };
        },

        [COMMANDS.SCHEDULE_ALLOW_DELETE]: async (params, _user) => {
            requireParams(params, ['schedule_allow_cid']);

            const force = params.force ?? true;

            // Probe: what references this Allow schedule as a gating modifier.
            // An Allow schedule can never be a fire source — it only gates.
            //
            // ⚠ BOTH TABLES, OR THE DIALOG UNDERSTATES THE DAMAGE. A routine can
            // be gated on an Allow directly (routine_mod, migration 2079), and
            // asking only watch_mod would let a schedule three routines depend on
            // delete itself with no confirmation at all — the one case where
            // silence reads as "nothing uses this".
            if (!force) {
                const [watches, routines] = await Promise.all([
                    app.Watch.watchesReferencingMod('schedule_allow', params.schedule_allow_cid),
                    app.Routine.routinesReferencingMod('schedule_allow', params.schedule_allow_cid),
                ]);
                return {
                    confirm_required: watches.length + routines.length > 0,
                    watches, routines,
                };
            }

            await app.ScheduleAllow.delete(params.schedule_allow_cid);
            await app.Watch?.gateMayHaveOpened();   // its openings no longer come
            return { schedule_allow_cid: params.schedule_allow_cid };
        },

    };
}
