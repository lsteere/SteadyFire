// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams, requireMatter, actingPerson } from './_shared.js';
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
            // What the adapter now reports, so the page draws the saved state
            // without a reload (no event announces it; see EVENTS in Shared.js).
            const Info = app.Matter.getServerInfo();
            return { success: true, wifi_credentials_set: Info.wifi_credentials_set, wifi_ssid: Info.wifi_ssid };
        },

        // Runs through App.Pairing, so Home lists it while it runs and keeps a
        // failure. A setup code names no product, so it has no label.
        [COMMANDS.MATTER_COMMISSION]: async (params, user, token, onProgress) => {
            requireMatter(app);
            requireParams(params, ['setupCode']);
            onProgress?.('Commissioning device...');
            const result  = await app.Pairing.run(
                { protocol: app.Matter.protocol, label: null, by: actingPerson(user), token },
                Hooks_ => app.Matter.commissionWithCode(params.setupCode, Hooks_));
            const node_id = result.node_id;
            // syncNodeById is NOT called here — the adapter fires node_added
            // immediately after commissioning, which fires the sync via the event handler.
            // Calling it here in parallel with the event handler causes a duplicate key race.
            app.broadcastEvent(EVENTS.DEVICE_ADDED, { node_id, result });
            return { node_id, result };
        },

    };
}
