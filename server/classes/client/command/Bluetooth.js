// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { CommandError, requireParams } from './_shared.js';
import { log } from '../../../../shared/Utils.js';

// ============================================================================
// BLUETOOTH HANDLERS — a phone lending its Bluetooth to a pairing
// ============================================================================
// design/Phone_Bluetooth_Design.md. Protocol-agnostic: the picker comes from
// the adapter that recognises the code, and the relay (App.BluetoothRelay)
// carries GATT steps without knowing what they mean. All three at
// device.manage, like the pairing they serve (migration 5028).
// ============================================================================

/**
 * What a phone's Bluetooth list asks for, for a code or a waiting device's
 * card; null when that device cannot be paired through a phone. Shared by the
 * picker and the two pairing commands, which refuse a relay it would refuse.
 *
 * @param {object} app
 * @param {{setup_code?: string, discovery_id?: string}} params
 * @returns {?object}
 */
export function bluetoothPickerFor(app, params) {
    if (typeof params?.discovery_id === 'string') {
        return app.Discovery?.bluetoothPickerFor(params.discovery_id) ?? null;
    }
    if (typeof params?.setup_code !== 'string') {
        throw new CommandError(ERRORS.MISSING_PARAMS, 'A setup code or a waiting device is required');
    }
    const Adapter = (app.Adapters ?? []).find(A => A.acceptsSetupCode(params.setup_code));
    return Adapter?.bluetoothPickerFor(params.setup_code) ?? null;
}

/**
 * Open the relay a pairing request carries ({ name } of the device the phone
 * picked), after checking the device can be paired through a phone at all.
 *
 * @returns {object} the relay; the caller closes it when the request ends
 */
export function openRelay(app, connection, Pick_, Target_) {
    if (!bluetoothPickerFor(app, Target_)) {
        throw new CommandError(ERRORS.INVALID_REQUEST, "This device cannot be paired through the phone's Bluetooth");
    }
    return app.BluetoothRelay.open(connection, { name: Pick_?.name ?? null });
}

export function bluetoothHandlers(app) {
    return {

        // What the phone's Bluetooth list asks for, for one code. Fetched when
        // the code is known, BEFORE the tap: the browser opens its list only
        // within a few seconds of a tap, and a round trip could spend them.
        // `picker: null` means this device cannot be paired through a phone.
        // For a code ({ setup_code }) or a waiting device's card ({ discovery_id }).
        [COMMANDS.BLUETOOTH_PICKER]: async (params) => {
            const picker = bluetoothPickerFor(app, params);
            // The code itself is never logged: it proves ownership of the device.
            log(app, 'DEBUG', 'Bluetooth.picker', `Phone Bluetooth ${picker ? 'offered' : 'not offered'} ` +
                `for ${params.discovery_id !== undefined ? 'a waiting device' : 'a setup code'}`);
            return { picker };
        },

        [COMMANDS.BLUETOOTH_RELAY_ANSWER]: async (params, _user, _token, _onProgress, connection) => {
            requireParams(params, ['id', 'seq']);
            app.BluetoothRelay.answer(connection, params);
            return {};
        },

        [COMMANDS.BLUETOOTH_RELAY_EVENT]: async (params, _user, _token, _onProgress, connection) => {
            requireParams(params, ['id', 'n', 'event']);
            if (typeof params.event !== 'string') {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'A relay event is named by a string');
            }
            app.BluetoothRelay.event(connection, params);
            return {};
        },

    };
}
