// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// LOCATION HANDLERS — location hierarchy management
// ============================================================================

export function locationHandlers(app) {
    return {

        [COMMANDS.LOCATION_GET_ALL]: async (_params, _user) => {
            return { locations: app.Location ? await app.Location.getAll() : [] };
        },

        [COMMANDS.LOCATION_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const location = await app.Location.create(
                params.name.trim(),
                params.parent_id ?? null
            );
            return { location };
        },

        [COMMANDS.LOCATION_UPDATE]: async (params, user) => {
            requireParams(params, ['location_id', 'name']);
            const location = await app.Location.update(params.location_id, params.name.trim());
            return { location };
        },

        [COMMANDS.LOCATION_DELETE]: async (params, user) => {
            requireParams(params, ['location_id']);
            return await app.Location.delete(params.location_id, params.force ?? false);
        },

        [COMMANDS.LOCATION_MOVE]: async (params, user) => {
            requireParams(params, ['location_id']);
            return await app.Location.move(
                params.location_id,
                params.new_parent_id ?? null
            );
        },

    };
}
