// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import fs   from 'fs';
import path from 'path';
import { COMMANDS, ERRORS, EVENTS, HELPER_PROTOCOL_NEEDED, HELPER_UPDATE, HELPER_WORDS }
                                                    from '../../../../shared/Shared.js';
import { CommandError, requireParams, actingPerson } from './_shared.js';
import { isNewerVersion } from '../../../../shared/Version.js';
import { HelperVisit } from '../HelperVisit.js';
import { log } from '../../../../shared/Utils.js';

// ============================================================================
// BLUETOOTH HANDLERS — a phone lending its Bluetooth to a pairing
// ============================================================================
// design/Phone_Bluetooth_Design.md. Protocol-agnostic: the picker comes from
// the adapter that recognises the code, and the relay (App.BluetoothRelay)
// carries GATT steps without knowing what they mean. At device.manage, like
// the pairing they serve (migrations 5028, 5030) — all but the helper app's
// join, whose pass is its credential (design/Bluetooth_Helper_Design.md H2).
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
 * Open the relay a browser's pairing lends from ({ name } of the device the phone
 * picked), after checking the device can be paired through a phone at all.
 *
 * @returns {object} the relay; the caller closes it when the request ends
 */
export function openRelay(app, connection, Lend_, Target_) {
    if (!bluetoothPickerFor(app, Target_)) {
        throw new CommandError(ERRORS.INVALID_REQUEST, "This device cannot be paired through the phone's Bluetooth");
    }
    return app.BluetoothRelay.open(connection, { name: Lend_?.name ?? null });
}

const _VERSION_MAX = 20;

/** The helper app this server carries (make-release.sh, helper-apk.sh); null when it has none. */
function carriedHelperVersion(app) {
    try {
        return JSON.parse(fs.readFileSync(path.join(app.Pwa.pwaDir, 'helper', 'version.json'), 'utf8')).version ?? null;
    } catch {
        return null;
    }
}

/** Note the helper that connected, and tell the asking person's app, which reads it with the pairings. */
function noteJoin(app, Pass_, version, refused) {
    const available = carriedHelperVersion(app);
    const is_older  = available !== null && /^\d+\.\d+\.\d+$/.test(version) && isNewerVersion(version, available);
    app.BluetoothRelay.noteHelper(Pass_.token, {
        version, available,
        update: refused ? HELPER_UPDATE.REQUIRED : is_older ? HELPER_UPDATE.AVAILABLE : null,
    });
    app.broadcastEvent(EVENTS.PAIRING_CHANGED, {}, { user_id: Pass_.user_id });
}

/** The person a pass names, as App.Pairing wants one; null when their session may no longer add devices. */
async function whoHolds(app, { token }) {
    const user = await app.Session.validateToken(token).catch(() => null);
    return user?.caps.has(app.Authz.requiredCap(COMMANDS.BLUETOOTH_HELPER_PASS)) ? { by: actingPerson(user), token } : null;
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

        // A pass for one visit of the helper app on this phone: for a code
        // ({ setup_code }), a waiting device's card ({ discovery_id }), or
        // whatever is near the phone ({}). The code stays here; the link that
        // opens the helper carries the pass alone. `words` is what it shows, in
        // this person's language (HELPER_WORDS).
        [COMMANDS.BLUETOOTH_HELPER_PASS]: async (params, user, token) => {
            const { setup_code, discovery_id, words } = params;
            // The app does not offer it then (pairing.getAll's helper_possible):
            // this is a protocol switched off since it asked.
            if (!HelperVisit.isPossible(app)) {
                throw new CommandError(ERRORS.HELPER_UNAVAILABLE, 'Nothing on this server can be added through a phone right now');
            }
            if (setup_code !== undefined) app.Pairing.prepare({ setup_code });
            else if (discovery_id !== undefined && !app.Discovery?.getSeen().some(d => d.discovery_id === discovery_id)) {
                throw new CommandError(ERRORS.NOT_FOUND, 'This device is no longer waiting to be added.');
            }
            return app.BluetoothRelay.mintPass({
                user_id: user.user_id, token, Target_: { setup_code, discovery_id }, Words_: words,
            });
        },

        // The helper app, presenting its pass: opens a relay on this socket and
        // begins the visit (HelperVisit), as the person the pass names. Their
        // session and permission are asked again here, and before each pairing.
        [COMMANDS.BLUETOOTH_HELPER_JOIN]: async (params, _user, _token, _onProgress, connection) => {
            requireParams(params, ['pass', 'protocol', 'ops']);
            if (!Array.isArray(params.ops)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'A helper lists what it can do');
            }
            const invalid = () => new CommandError(ERRORS.HELPER_PASS_INVALID, 'This pairing link has expired or was already used');
            const Pass_ = app.BluetoothRelay.redeemPass(params.pass);
            if (!Pass_) throw invalid();
            const version = String(params.version ?? '?').slice(0, _VERSION_MAX);
            const too_old = !(Number(params.protocol) >= HELPER_PROTOCOL_NEEDED);
            noteJoin(app, Pass_, version, too_old);
            if (too_old) {
                throw new CommandError(ERRORS.HELPER_TOO_OLD, Pass_.Words_[HELPER_WORDS.TOO_OLD]);
            }
            if (!await whoHolds(app, Pass_)) throw invalid();

            const Relay = app.BluetoothRelay.open(connection, { ops: params.ops });
            try {
                connection.holdPass({ user_id: Pass_.user_id, token: Pass_.token });
            } catch (error) {
                Relay.close();
                throw error;
            }
            log(app, 'INFO', 'Bluetooth.helperJoin', `A phone's helper app (version ${version}) joined`);
            // Not awaited: the visit outlives the request, on its socket.
            new HelperVisit(app, Relay, Pass_, () => whoHolds(app, Pass_)).run()
                .catch(error => log(app, 'ERROR', 'Bluetooth.helperJoin', 'A visit of the helper app failed', error))
                .finally(() => { Relay.close(); connection.end(); });
            return { relay_id: Relay.id };
        },

    };
}
