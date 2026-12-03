// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS, ERRORS, HELPER_PROTOCOL_NEEDED, HELPER_WORDS } from '../../../../shared/Shared.js';
import { CommandError, requireParams, actingPerson } from './_shared.js';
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
 * Open the relay a pairing lends from ({ name } of the device the phone
 * picked, or { ops } of a helper app), after checking the device can be paired through a phone at all.
 *
 * @returns {object} the relay; the caller closes it when the request ends
 */
export function openRelay(app, connection, Lend_, Target_) {
    if (!bluetoothPickerFor(app, Target_)) {
        throw new CommandError(ERRORS.INVALID_REQUEST, "This device cannot be paired through the phone's Bluetooth");
    }
    return app.BluetoothRelay.open(connection, { name: Lend_?.name ?? null, ops: Lend_?.ops ?? null });
}

// A device in pairing mode announces itself several times a second; after this
// long with nothing, the person is told what the phone does hear.
const _QUIET_MS = 10_000;

/**
 * Say on the helper's screen how far the search has got: looking, then what the
 * phone hears, then pairing.
 *
 * @returns {Function} stops saying it
 */
function showSearch(Relay, Words_) {
    let quiet = false;
    let shown = null;
    const say = () => {
        const { wanted, other } = Relay.Heard_;
        const key = Relay.reached ? HELPER_WORDS.PAIRING
            : wanted ? HELPER_WORDS.FOUND
            : !quiet ? HELPER_WORDS.SEARCHING
            : other ? HELPER_WORDS.OTHER_HEARD : HELPER_WORDS.NONE_HEARD;
        // An app page older than this server sent no words for the newer keys.
        if (key === shown || !Words_[key].title) return;
        shown = key;
        Relay.show(Words_[key], { busy: true });
    };
    const timer = setTimeout(() => { quiet = true; say(); }, _QUIET_MS);
    Relay.onHeard(say);
    Relay.onReached(say);
    say();
    return () => {
        clearTimeout(timer);
        Relay.onHeard(null);
        Relay.onReached(null);
    };
}

/**
 * Run the pairing a helper app joined for, and say on its screen how it ended.
 * Not awaited by the join: the pairing outlives the request, on its socket.
 */
async function pairThroughHelper(app, Prepared_, Who_, Relay, Words_) {
    let ending = HELPER_WORDS.DONE;
    const endSearch = showSearch(Relay, Words_);
    try {
        await app.Pairing.pair(Prepared_, Who_, Relay);
    } catch (error) {
        // App.Pairing has logged it and Home lists it.
        ending = error?.code === ERRORS.PAIRING_STOPPED ? HELPER_WORDS.STOPPED : HELPER_WORDS.FAILED;
    } finally {
        endSearch();
        Relay.show(Words_[ending]);
        Relay.close();
    }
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

        // A pass for the helper app on this phone, for a code ({ setup_code })
        // or a waiting device ({ discovery_id, setup_code | setup_pin_code }).
        // The code stays here; the link that opens the helper carries the pass
        // alone. `words` is what it shows, in this person's language.
        [COMMANDS.BLUETOOTH_HELPER_PASS]: async (params, user, token) => {
            const { setup_code, discovery_id, setup_pin_code, words } = params;
            const Target_ = { setup_code, discovery_id, setup_pin_code };
            app.Pairing.prepare(Target_);
            if (!bluetoothPickerFor(app, Target_)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, "This device cannot be paired through the phone's Bluetooth");
            }
            return app.BluetoothRelay.mintPass({ user_id: user.user_id, token, Target_, Words_: words });
        },

        // The helper app, presenting its pass: opens a relay on this socket and
        // starts the pairing, as the person the pass names. Their session and
        // permission are asked again, since the pass was minted minutes ago.
        [COMMANDS.BLUETOOTH_HELPER_JOIN]: async (params, _user, _token, _onProgress, connection) => {
            requireParams(params, ['pass', 'protocol', 'ops']);
            if (!Array.isArray(params.ops)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'A helper lists what it can do');
            }
            const invalid = () => new CommandError(ERRORS.HELPER_PASS_INVALID, 'This pairing link has expired or was already used');
            const Pass_ = app.BluetoothRelay.redeemPass(params.pass);
            if (!Pass_) throw invalid();
            if (!(Number(params.protocol) >= HELPER_PROTOCOL_NEEDED)) {
                const { title, text } = Pass_.Words_[HELPER_WORDS.TOO_OLD];
                throw new CommandError(ERRORS.HELPER_TOO_OLD, [title, text].filter(Boolean).join('\n'));
            }
            const user = await app.Session.validateToken(Pass_.token).catch(() => { throw invalid(); });
            if (!user.caps.has(app.Authz.requiredCap(COMMANDS.BLUETOOTH_HELPER_PASS))) throw invalid();

            const Prepared_ = app.Pairing.prepare(Pass_.Target_);
            const Relay = openRelay(app, connection, { ops: params.ops }, Pass_.Target_);
            try {
                connection.holdPass({ user_id: Pass_.user_id, token: Pass_.token });
            } catch (error) {
                Relay.close();
                throw error;
            }
            log(app, 'INFO', 'Bluetooth.helperJoin', `A phone's helper app (version ${String(params.version ?? '?').slice(0, 20)}) joined a pairing`);
            pairThroughHelper(app, Prepared_, { by: actingPerson(user), token: Pass_.token }, Relay, Pass_.Words_)
                .finally(() => connection.end());
            return { relay_id: Relay.id };
        },

    };
}
