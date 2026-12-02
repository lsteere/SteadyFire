// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams, actingUserId } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// FAVORITE HANDLERS — per-user favorites
// A person acts on their OWN, whatever user_id is sent (actingUserId).
// ============================================================================

export function favoriteHandlers(app) {
    return {

        [COMMANDS.FAVORITE_GET_ALL]: async (params, user) => {
            const cids = await app.Favorites.getAll(actingUserId(params, user));
            return { cids };
        },

        [COMMANDS.FAVORITE_ADD]: async (params, user) => {
            requireParams(params, ['cid']);
            await app.Favorites.add(actingUserId(params, user), params.cid);
            return { success: true };
        },

        [COMMANDS.FAVORITE_REMOVE]: async (params, user) => {
            requireParams(params, ['cid']);
            await app.Favorites.remove(actingUserId(params, user), params.cid);
            return { success: true };
        },

        [COMMANDS.FAVORITE_SAVE_ORDER]: async (params, user) => {
            requireParams(params, ['orders']);
            await app.Favorites.saveOrder(actingUserId(params, user), params.orders);
            return {};
        },

    };
}
