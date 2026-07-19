// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams, requireMatter } from './_shared.js';
import { COMMANDS, EVENTS } from '../../../../shared/Shared.js';

// ============================================================================
// MATTER HANDLERS — commissioning only (everything else is protocol-agnostic)
// ============================================================================

export function matterHandlers(app) {
    return {

        [COMMANDS.MATTER_SET_WIFI]: async (params, user) => {
            requireMatter(app);
            requireParams(params, ['ssid', 'password']);
            await app.Matter.setWifiCredentials(params.ssid, params.password);
            return { success: true };
        },

        [COMMANDS.MATTER_SET_THREAD]: async (params, user) => {
            requireMatter(app);
            requireParams(params, ['dataset']);
            await app.Matter.setThreadDataset(params.dataset);
            return { success: true };
        },

        [COMMANDS.MATTER_COMMISSION]: async (params, user, token, onProgress) => {
            requireMatter(app);
            requireParams(params, ['setupCode']);
            onProgress?.('Commissioning device...');
            const result  = await app.Matter.commissionWithCode(params.setupCode);
            const node_id = result.node_id;
            // syncNodeById is NOT called here — matterjs-server fires node_added
            // immediately after commissioning, which fires the sync via the event handler.
            // Calling it here in parallel with the event handler causes a duplicate key race.
            app.broadcastEvent(EVENTS.DEVICE_ADDED, { node_id, result });
            return { node_id, result };
        },

    };
}
