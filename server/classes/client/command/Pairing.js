// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS } from '../../../../shared/Shared.js';
import { requireParams, actingPerson } from './_shared.js';
import { openRelay } from './Bluetooth.js';
import { HelperVisit } from '../HelperVisit.js';

// ============================================================================
// PAIRING HANDLERS — pairing from a setup code, and the pairings in progress
// (App.Pairing)
// ============================================================================
// Protocol-agnostic. Gated at device.manage, like discovery.commission
// (migration 5023): whoever may pair a device may see, stop and dismiss one.
// ============================================================================

export function pairingHandlers(app) {
    return {

        // Pair the device a setup code names — scanned from its label or typed.
        // Runs through App.Pairing, so Home lists it while it runs and keeps a
        // failure.
        //
        // `relay: { name }` is a phone lending its Bluetooth (design/
        // Phone_Bluetooth_Design.md): the device it picked in its own list, by
        // the name the list showed. The relay lives exactly as long as this
        // request, on this socket.
        [COMMANDS.PAIRING_WITH_CODE]: async (params, user, token, onProgress, connection) => {
            requireParams(params, ['setup_code']);
            const Target_ = { setup_code: params.setup_code };
            const Prepared_ = app.Pairing.prepare(Target_);
            const Relay = params.relay ? openRelay(app, connection, params.relay, Target_) : null;
            onProgress?.('Commissioning device...');
            try {
                return await app.Pairing.pair(Prepared_, { by: actingPerson(user), token }, Relay);
            } finally {
                Relay?.close();
            }
        },

        // With what this server can add, so the app offers only that: a device by
        // its code (Add Device), and through a phone's helper app.
        [COMMANDS.PAIRING_GET_ALL]: async (_params, _user, token) => {
            return {
                ...app.Pairing.getAll(token),
                helper:             app.BluetoothRelay?.helperState(token) ?? null,
                can_pair_with_code: (app.Adapters ?? []).some(Adapter => Adapter.can_pair_with_code),
                helper_possible:    HelperVisit.isPossible(app),
            };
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
