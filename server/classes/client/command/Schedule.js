// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// ALLOW-SCHEDULE HANDLERS — reusable time predicates + calendar dates
// ============================================================================
// These serve the Allow kind of schedule only: the reusable predicate that GATES
// a watch. The Do kind is a watch whose sources fire on a clock moment, so it is
// created and read through the WATCH_* commands and never reaches this file.

export function scheduleHandlers(app) {
    return {

        [COMMANDS.SCHEDULE_ALLOW_GET_ALL]: async (_params, _user) => {
            return { schedule_allows: app.Schedule ? await app.Schedule.getAll() : [] };
        },

        [COMMANDS.SCHEDULE_ALLOW_GET]: async (params, _user) => {
            requireParams(params, ['schedule_allow_cid']);
            return { schedule_allow: await app.Schedule.getById(params.schedule_allow_cid) };
        },

        [COMMANDS.SCHEDULE_ALLOW_CREATE]: async (params, _user) => {
            requireParams(params, ['name']);
            const schedule_allow = await app.Schedule.create(
                params.name,
                params.description ?? null,
                params.segments ?? []
            );
            return { schedule_allow };
        },

        [COMMANDS.SCHEDULE_ALLOW_UPDATE]: async (params, _user) => {
            requireParams(params, ['schedule_allow_cid', 'name']);
            const schedule_allow = await app.Schedule.update(
                params.schedule_allow_cid,
                params.name,
                params.description ?? null,
                params.segments ?? []
            );
            return { schedule_allow };
        },

        [COMMANDS.SCHEDULE_ALLOW_DELETE]: async (params, _user) => {
            requireParams(params, ['schedule_allow_cid']);

            const force = params.force ?? true;

            // Probe: which watches reference this Allow schedule as a gating
            // modifier (watch_mod 'schedule_allow'). An Allow schedule can never
            // be a fire source — it only gates.
            if (!force) {
                const watches = await app.Watch.watchesReferencingMod(
                    'schedule_allow', params.schedule_allow_cid);
                return { confirm_required: watches.length > 0, watches };
            }

            await app.Schedule.delete(params.schedule_allow_cid);
            return { schedule_allow_cid: params.schedule_allow_cid };
        },

        [COMMANDS.SCHEDULE_ALLOW_STATUS]: async (params, _user) => {
            requireParams(params, ['schedule_allow_cid']);
            return await app.Schedule.status(params.schedule_allow_cid);
        },

        // ── Curves (reusable time-lookup library) ────────────────────────────

        [COMMANDS.CURVE_GET_ALL]: async (_params, _user) => {
            return { curves: app.Curve ? app.Curve.getAll() : [] };
        },

        [COMMANDS.CURVE_GET]: async (params, _user) => {
            requireParams(params, ['curve_cid']);
            return { curve: app.Curve.getById(params.curve_cid) };
        },

        [COMMANDS.CURVE_CREATE]: async (params, _user) => {
            requireParams(params, ['name']);
            const curve = await app.Curve.create(params.name, params.rows ?? [], params.value_type ?? 'level_percent');
            return { curve };
        },

        [COMMANDS.CURVE_UPDATE]: async (params, _user) => {
            requireParams(params, ['curve_cid', 'name']);
            const curve = await app.Curve.update(params.curve_cid, params.name, params.rows ?? [], params.value_type ?? 'level_percent');
            return { curve };
        },

        [COMMANDS.CURVE_DELETE]: async (params, _user) => {
            requireParams(params, ['curve_cid']);

            const force = params.force ?? true;

            // Probe: which services reference this curve. Deleting a curve that a
            // device still uses would silently strip its brightness-by-time-of-day,
            // so surface the dependents unless the caller forces it.
            if (!force) {
                const rows = await app.Database.all(
                    `SELECT endpoint_cid FROM service_settings WHERE level_curve_cid = ?`,
                    [params.curve_cid]
                );
                return { confirm_required: rows.length > 0, services: rows.map(r => r.endpoint_cid) };
            }

            // Curve.delete() clears every service's reference (DB + in-memory)
            // before removing the curve, so no dangling level_curve_cid is left.
            await app.Curve.delete(params.curve_cid);
            return { curve_cid: params.curve_cid };
        },

        // ---- Calendar: holiday sets (computed) + user special dates ----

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
