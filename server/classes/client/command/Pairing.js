// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS, EVENTS, ERRORS } from '../../../../shared/Shared.js';
import { CommandError, requireParams, actingPerson } from './_shared.js';
import { openRelay } from './Bluetooth.js';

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
        // The code is handed to the protocol that recognises its form
        // (ProtocolAdapter.acceptsSetupCode), so the client never names one.
        // Runs through App.Pairing, so Home lists it while it runs and keeps a
        // failure; a code names no product, so it has no label.
        //
        // `relay: { name }` is a phone lending its Bluetooth (design/
        // Phone_Bluetooth_Design.md): the device it picked in its own list, by
        // the name the list showed. The relay lives exactly as long as this
        // request, on this socket.
        [COMMANDS.PAIRING_WITH_CODE]: async (params, user, token, onProgress, connection) => {
            requireParams(params, ['setup_code']);
            const Adapter = (app.Adapters ?? []).find(A => A.acceptsSetupCode(params.setup_code));
            if (!Adapter) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    'That is not a setup code any protocol on this server can pair with');
            }
            const Relay = params.relay
                ? openRelay(app, connection, params.relay, { setup_code: params.setup_code })
                : null;
            onProgress?.('Commissioning device...');
            let result;
            try {
                result = await app.Pairing.run(
                    { protocol: Adapter.protocol, label: null, by: actingPerson(user), token },
                    Hooks_ => Adapter.commissionWithCode(params.setup_code, Relay ? { ...Hooks_, relay: Relay } : Hooks_));
            } finally {
                Relay?.close();
            }
            const node_id = result.node_id;
            // The sync is NOT run here — the adapter fires node_added right after
            // pairing, which syncs through the event handler. Calling it here
            // too races that handler into a duplicate key.
            app.broadcastEvent(EVENTS.DEVICE_ADDED, { node_id, result });
            return { node_id, result };
        },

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
