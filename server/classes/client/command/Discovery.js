// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS } from '../../../../shared/Shared.js';
import { requireParams, actingPerson } from './_shared.js';
import { openRelay } from './Bluetooth.js';

// ============================================================================
// DISCOVERY HANDLERS — commissionable devices "waiting to be added"
// ============================================================================
// Protocol-agnostic surface over App.Discovery (the scan itself lives in each
// adapter). YoLink and future protocols feed the same set.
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
        // box — discovery supplies the target, never the secret. Broadcasts DEVICE_ADDED exactly like PAIRING_WITH_CODE so the
        // client's device-list refresh + post-commission naming panel are reused.
        //
        // Runs through App.Pairing, labelled with the card's name, so Home lists
        // it while it runs and keeps a failure.
        //
        // `relay: { name }` is a phone lending its Bluetooth, as on
        // pairing.withCode — only for a device heard over Bluetooth.
        [COMMANDS.DISCOVERY_COMMISSION]: async (params, user, token, onProgress, connection) => {
            requireParams(params, ['discovery_id']);
            const { discovery_id, setup_code, setup_pin_code } = params;
            const Target_ = { discovery_id, setup_code, setup_pin_code };
            const Prepared_ = app.Pairing.prepare(Target_);
            const Relay = params.relay ? openRelay(app, connection, params.relay, Target_) : null;
            onProgress?.('Commissioning device...');
            try {
                return await app.Pairing.pair(Prepared_, { by: actingPerson(user), token }, Relay);
            } finally {
                Relay?.close();
            }
        },

    };
}
