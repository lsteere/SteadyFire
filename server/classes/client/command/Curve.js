// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';

// ============================================================================
// CURVE HANDLERS — the reusable time-lookup library
// ============================================================================
// A curve is time's third role: a lookup over the day that SUPPLIES a value to
// an action argument (brightness by time of day, and any other numeric arg).
// It neither fires nor gates, which is why it is not a schedule of either kind.

export function curveHandlers(app) {
    return {

        [COMMANDS.CURVE_GET_ALL]: async (_params, _user) => {
            const curves = app.Curve ? app.Curve.getAll() : [];
            // Which of them name a sun event with no home location to resolve
            // it against. Decided here rather than on the client because it is
            // a fact about a server setting, and a client-side copy of "are we
            // configured" is a copy that goes stale. Empty set when configured,
            // so this costs nothing on a set-up box.
            const needLocation = (await app.Sun?.curvesNeedingLocation()) ?? new Set();
            return {
                curves: curves.map(c => ({
                    ...c,
                    needs_home_location: needLocation.has(c.curve_cid) ? 1 : 0,
                })),
            };
        },

        [COMMANDS.CURVE_GET]: async (params, _user) => {
            requireParams(params, ['curve_cid']);
            return { curve: app.Curve.getById(params.curve_cid) };
        },

        [COMMANDS.CURVE_CREATE]: async (params, _user) => {
            requireParams(params, ['name']);
            const curve = await app.Curve.create(params.name, params.rows ?? [], params.value_type ?? 'level_percent', params.description ?? null);
            return { curve };
        },

        // Copy a curve, made where the curve lives. The card used to read the
        // record back and re-state the create payload field by field, which is
        // how a copied curve lost its description: the hand-written payload
        // listed name, rows and value_type, and nothing said the fourth field
        // was missing. Here the source IS the payload.
        [COMMANDS.CURVE_DUPLICATE]: async (params, _user) => {
            requireParams(params, ['curve_cid', 'name']);
            const source = app.Curve.getById(params.curve_cid);
            if (!source) throw new CommandError(ERRORS.NOT_FOUND, `Curve not found: ${params.curve_cid}`);
            const curve = await app.Curve.create(
                params.name,
                source.rows ?? [],
                source.value_type ?? 'level_percent',
                source.description ?? null
            );
            return { curve };
        },

        [COMMANDS.CURVE_UPDATE]: async (params, _user) => {
            requireParams(params, ['curve_cid', 'name']);
            const curve = await app.Curve.update(params.curve_cid, params.name, params.rows ?? [], params.value_type ?? 'level_percent', params.description ?? null);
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

    };
}
