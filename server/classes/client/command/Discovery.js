// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS, EVENTS, ERRORS } from '../../../../shared/Shared.js';
import { CommandError, requireParams } from './_shared.js';

// ============================================================================
// DISCOVERY HANDLERS — commissionable devices "waiting to be added"
// ============================================================================
// Protocol-agnostic surface over App.Discovery (the scan itself lives in each
// adapter). NOT in command/MatterHandlers.js by design — YoLink and future protocols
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

        // Pair a waiting device by id (Phase 1b). Protocol-agnostic surface: the
        // manager routes to the adapter that surfaced it and applies the targeting
        // precision (e.g. Matter's long discriminator) from the stored
        // protocol_ref, which never crosses this boundary. setup_pin_code is the
        // user's 8-digit setup PIN, setup_code the longer code on the device or its
        // box — discovery supplies the target, never the secret. Broadcasts DEVICE_ADDED exactly like MATTER_COMMISSION so the
        // client's device-list refresh + post-commission naming panel are reused.
        [COMMANDS.DISCOVERY_COMMISSION]: async (params, _user, _token, onProgress) => {
            requireParams(params, ['discovery_id']);
            const { setup_pin_code, setup_code } = params;
            const has_code = typeof setup_code === 'string' && setup_code !== '';
            if (!has_code && !Number.isInteger(setup_pin_code)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'A setup code or PIN is required');
            }
            if (!app.Discovery) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Discovery is not available');
            }
            onProgress?.('Commissioning device...');
            const result  = await app.Discovery.commissionDiscovered(
                params.discovery_id, has_code ? { setup_code } : { passcode: setup_pin_code });
            const node_id = result.node_id;
            // matterjs-server fires node_added itself; broadcasting here mirrors
            // MATTER_COMMISSION and drives the immediate list refresh.
            app.broadcastEvent(EVENTS.DEVICE_ADDED, { node_id, result });
            return { node_id, result };
        },

    };
}
