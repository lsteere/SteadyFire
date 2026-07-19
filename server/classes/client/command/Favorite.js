// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// FAVORITE HANDLERS — per-user favorites
// ============================================================================

export function favoriteHandlers(app) {
    return {

        [COMMANDS.FAVORITE_GET_ALL]: async (params, user) => {
            requireParams(params, ['user_id']);
            const cids = await app.Favorites.getAll(params.user_id);
            return { cids };
        },

        [COMMANDS.FAVORITE_ADD]: async (params, user) => {
            requireParams(params, ['user_id', 'cid']);
            await app.Favorites.add(params.user_id, params.cid);
            return { success: true };
        },

        [COMMANDS.FAVORITE_REMOVE]: async (params, user) => {
            requireParams(params, ['user_id', 'cid']);
            await app.Favorites.remove(params.user_id, params.cid);
            return { success: true };
        },

        [COMMANDS.FAVORITE_SAVE_ORDER]: async (params, user) => {
            requireParams(params, ['user_id', 'orders']);
            await app.Favorites.saveOrder(params.user_id, params.orders);
            return {};
        },

    };
}
