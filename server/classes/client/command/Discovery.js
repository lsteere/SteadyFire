// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// DISCOVERY HANDLERS — commissionable devices "waiting to be added"
// ============================================================================
// Protocol-agnostic surface over App.Discovery (the scan itself lives in each
// adapter). NOT in command/Matter.js by design — YoLink and future protocols
// feed the same set.
//
// Both commands are gated at device.manage (see the 0008 migration): a pairable
// device in the house is not something to expose to every account tier.
// ============================================================================

export function discoveryHandlers(app) {
    return {

        // Current waiting set, newest first (already dismissed-filtered). Empty
        // array when discovery is disabled or no adapter can see unpaired
        // devices — never an error.
        //
        // protocol_ref is stripped here: it carries protocol-only fields (a
        // Matter long_discriminator, addresses) that must never reach the client
        // (CLAUDE.md invariant). It stays in App.Discovery for a future
        // add-by-id / commission_on_network path that hands it back to the
        // adapter server-side.
        [COMMANDS.DISCOVERY_LIST]: async (_params, _user) => {
            const devices = (app.Discovery?.getSeen() ?? [])
                .map(({ protocol_ref, ...rest }) => rest);
            return { devices };
        },

        // Hide one device until it disappears and returns. Idempotent; reports
        // whether the id was a currently-known device.
        [COMMANDS.DISCOVERY_DISMISS]: async (params, _user) => {
            const discovery_id = params?.discovery_id;
            if (!discovery_id) {
                return { dismissed: false };
            }
            return { dismissed: app.Discovery?.dismiss(discovery_id) ?? false };
        },

    };
}
