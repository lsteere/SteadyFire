// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS } from '../../../../shared/Shared.js';
import { requireParams } from './_shared.js';

// ============================================================================
// PAIRING HANDLERS — the pairings in progress (App.Pairing)
// ============================================================================
// Protocol-agnostic. Gated at device.manage, like discovery.commission
// (migration 5023): whoever may pair a device may see, stop and dismiss one.
// ============================================================================

export function pairingHandlers(app) {
    return {

        [COMMANDS.PAIRING_GET_ALL]: async (_params, _user, token) => {
            return app.Pairing.getAll(token);
        },

        [COMMANDS.PAIRING_STOP]: async (params) => {
            requireParams(params, ['pairing_id']);
            return app.Pairing.stop(params.pairing_id);
        },

        [COMMANDS.PAIRING_DISMISS]: async (params) => {
            requireParams(params, ['pairing_id']);
            return app.Pairing.dismiss(params.pairing_id);
        },

    };
}
