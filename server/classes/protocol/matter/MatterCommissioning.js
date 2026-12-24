// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER COMMISSIONING — what a pairing asks of @matter/main
// ============================================================================
// Pure rules, no state: what a setup code decodes to, the options a pairing runs
// with, and when a device's attestation refuses it. Takes the library's names as
// an argument, because the library is loaded late (see MatterFabric).
// ============================================================================

import { ERRORS } from '../../../../shared/Shared.js';
import { stagedFlow } from './MatterPairingStages.js';

const _REGULATORY_COUNTRY_ANY = 'XX';
const _ATTESTATION_ERROR      = 'error';
// A short discriminator is the top 4 bits of the 12-bit long one.
const _SHORT_DISCRIMINATOR_SHIFT = 8;
const _SHORT_DISCRIMINATOR_MASK  = 0x0f;
// What the SDK names a device waiting to pair: this, then its long discriminator
// in decimal, ZERO-PADDED to four digits ("MATTER-0592" for 592). A default, not
// the spec: a maker can rename it or send none.
const _BLE_NAME_PREFIX = 'MATTER-';
const _BLE_NAME_DIGITS = 4;
const _BLE_NAME_PATTERN = /^MATTER-(\d+)$/;
const _NAME_MAX = 40;
const _PIN_DIGITS = 8;
const _CODE_DIGITS = [11, 21];

/**
 * The short discriminator a long one contains.
 *
 * @param {number} long_discriminator - 12 bits
 * @returns {number} 4 bits
 */
export function shortDiscriminatorOf(long_discriminator) {
    return (long_discriminator >> _SHORT_DISCRIMINATOR_SHIFT) & _SHORT_DISCRIMINATOR_MASK;
}

/**
 * Could a device announcing this discriminator be the one wanted? A typed code
 * carries only its top 4 bits, so "yes" can be more than one device. Wanted by
 * PIN alone, any could be.
 *
 * @param {{longDiscriminator?: number, shortDiscriminator?: number}} Find_
 * @param {number} long_discriminator
 */
export function isWantedDevice(Find_, long_discriminator) {
    if (Find_.longDiscriminator !== undefined) return long_discriminator === Find_.longDiscriminator;
    return Find_.shortDiscriminator === undefined
        || shortDiscriminatorOf(long_discriminator) === Find_.shortDiscriminator;
}

/**
 * What identifies the device a pairing is for, whichever way it was asked: its
 * PIN and its short discriminator. A device's card and a QR code give the long
 * discriminator, a manual code only the short one, so the short one is all
 * every route shares. Two units would also need the same PIN to be confused,
 * and a PIN is per unit.
 *
 * @param {{passcode: number, longDiscriminator?: number, shortDiscriminator?: number}} Find_
 * @returns {string}
 */
export function pairingKey(Find_) {
    const short = Find_.longDiscriminator !== undefined
        ? shortDiscriminatorOf(Find_.longDiscriminator)
        : Find_.shortDiscriminator;
    return `${short ?? '?'}:${Find_.passcode}`;
}

/**
 * A typed code can arrive with the dashes printed on the label.
 *
 * @param {string} setup_code
 * @returns {string}
 */
function _bareCode(setup_code) {
    const code = String(setup_code).trim();
    return code.startsWith('MT:') ? code : code.replace(/[\s-]/g, '');
}

/**
 * Is this, by its form, a Matter setup code — the QR payload (MT:…) or the
 * 11- or 21-digit manual code? Only the form: the library that decodes it is
 * loaded on connect, and the question is asked before that. A code of the right
 * form that does not decode is still Matter's to refuse, in Matter's words.
 *
 * @param {string} setup_code
 * @returns {boolean}
 */
export function isSetupCode(setup_code) {
    if (typeof setup_code !== 'string') return false;
    const code = _bareCode(setup_code);
    return code.startsWith('MT:') || /^(\d{11}|\d{21})$/.test(code);
}

/**
 * Decode a setup code into what finds and proves a device.
 *
 * A QR code carries the full 12-bit discriminator; a typed manual code carries
 * only its top 4 bits, so it can match several devices of the same model.
 *
 * @param {object} Lib_ - the library's ManualPairingCodeCodec and QrPairingCodeCodec
 * @param {string} setup_code
 * @returns {{passcode: number, longDiscriminator?: number, shortDiscriminator?: number}}
 */
export function decodeSetupCode(Lib_, setup_code) {
    const code = _bareCode(setup_code);
    try {
        if (code.startsWith('MT:')) {
            const [Payload] = Lib_.QrPairingCodeCodec.decode(code);
            return { passcode: Payload.passcode, longDiscriminator: Payload.discriminator };
        }
        const Payload = Lib_.ManualPairingCodeCodec.decode(code);
        return { passcode: Payload.passcode, shortDiscriminator: Payload.shortDiscriminator };
    } catch (error) {
        // A mistyped code: its check digit does not add up ("Invalid checksum").
        throw new Error('That is not a valid setup code. Check it against the one on the device, then try again.', { cause: error });
    }
}

/**
 * What a person has typed so far for one device: its 8-digit PIN, or the longer
 * code, which has a check digit and 4 bits of the device's discriminator. A PIN
 * has neither, so one that looks right proves nothing.
 *
 * @param {object} Lib_ - the library's ManualPairingCodeCodec, isValidPasscode
 * @param {string} text
 * @param {number} long_discriminator - the device's
 * @returns {{state: 'partial'|'invalid'|'other_device'|'valid', Secret_: ?object}}
 */
export function readTypedCode(Lib_, text, long_discriminator) {
    const code = _bareCode(text);
    const no = state => ({ state, Secret_: null });
    if (!/^\d*$/.test(code)) return no('invalid');
    if (code.length === _PIN_DIGITS) {
        return Lib_.isValidPasscode(Number(code)) ? { state: 'valid', Secret_: { setup_pin_code: Number(code) } } : no('invalid');
    }
    if (!_CODE_DIGITS.includes(code.length)) return no(code.length > Math.max(..._CODE_DIGITS) ? 'invalid' : 'partial');
    try {
        const Find_ = decodeSetupCode(Lib_, code);
        if (Number.isInteger(long_discriminator) && !isWantedDevice(Find_, long_discriminator)) return no('other_device');
        return { state: 'valid', Secret_: { setup_code: code } };
    } catch {
        return no('invalid');
    }
}

/** A setup code as its label prints it for typing; null when it is not one. */
export function typedCode(Lib_, setup_code) {
    try {
        const code = _bareCode(setup_code);
        if (!code.startsWith('MT:')) { decodeSetupCode(Lib_, code); return code; }
        const { passcode, longDiscriminator } = decodeSetupCode(Lib_, code);
        return Lib_.ManualPairingCodeCodec.encode({ discriminator: longDiscriminator, passcode });
    } catch {
        return null;
    }
}

/** The digits the SDK's default name ends with, which tell two units apart. */
export function discriminatorLabel(long_discriminator) {
    return String(long_discriminator).padStart(_BLE_NAME_DIGITS, '0');
}

/**
 * Why device attestation refuses a device, or null when nothing stops it.
 *
 * A warning does not refuse: a certificate service that could not be reached
 * today is not evidence against the device. An error does, and so does a test
 * certificate, which a shipping product never has.
 *
 * @param {object}   Lib_      - the library's DeviceAttestationCheck
 * @param {object[]} Findings_ - { level, type, message }
 * @returns {string|null}
 */
export function attestationRefusal(Lib_, Findings_) {
    if (Findings_.some(Finding => Finding.type === Lib_.DeviceAttestationCheck?.TrustedAsTestCertificate)) {
        return 'This device uses a test certificate, not one issued for a real product';
    }
    const Errors_ = Findings_.filter(Finding => Finding.level === _ATTESTATION_ERROR);
    return Errors_.length === 0 ? null
        : `Device attestation refused: ${Errors_.map(Finding => `${Finding.type}: ${Finding.message}`).join('; ')}`;
}

/**
 * What a failed pairing says to the person. The library's own text ("Operation
 * aborted", "discovery of node with discriminator 3840 failed: …") tells them
 * nothing they can act on, so each outcome they CAN act on gets a sentence. The
 * library's error stays as the cause, and the adapter logs its text. Anything
 * not listed passes through unchanged.
 *
 * ★ The discovery outcomes, as the library reports them:
 *   DeviceNotDiscoveredError   — nothing answered the search at all
 *   DiscoveryIncompleteError   — found, but every attempt was cancelled or timed out
 *   DiscoveryAggregateError    — every attempt failed, or every scanner did
 *   NoDiscoveryTransportError  — no scanner for any transport we asked for
 * A device that was found but could not be used is reported as ITS OWN error,
 * not a discovery one, so it is left alone here. One that refused the code
 * (PasscodeMismatchError) is among the causes, and is said first.
 *
 * @param {object}  Lib_ - the library (its error classes)
 * @param {Error}   error
 * @param {object}  [Phone_]
 * @param {boolean} [Phone_.through_phone]
 * @param {?object} [Phone_.Heard_] - { wanted, other } a listening phone heard; null for one that cannot
 * @returns {Error}
 */
export function pairingFailure(Lib_, error, { through_phone = false, Heard_ = null } = {}) {
    // Whoever's Bluetooth it was. The library reports it among the search's causes.
    const refused = _hasCause(error, Lib_.PasscodeMismatchError);
    const message = refused
        ? 'A device was found, but it did not accept this code. Check the code, and that the right device is in pairing mode, then try again.'
        : _pairingFailureMessage(Lib_, error, through_phone, Heard_);
    if (message === null) return error;
    const Failure = new Error(message, { cause: error });
    if (refused) Failure.code = ERRORS.SETUP_CODE_REFUSED;
    return Failure;
}

/**
 * The same, for a pairing through the phone's Bluetooth: the phone is what has
 * to stay close and open. A browser always "finds" the device it picked, so a
 * failure to reach it is a failure to connect; a helper app says what it heard.
 */
function _phoneFailureMessage(Lib_, error, isA, Heard_) {
    if (Lib_.AbortedError?.is(error) || _hasCause(error, Lib_.BleDisconnectedError)) {
        return 'The phone lost the connection to the device. Keep this app open and the phone close to the device, and try again.';
    }
    if (isA(Lib_.DeviceNotDiscoveredError) || isA(Lib_.DiscoveryIncompleteError) || isA(Lib_.DiscoveryAggregateError)
        || _hasCause(error, Lib_.BleError)) {
        if (Heard_ && !Heard_.wanted) {
            return Heard_.other
                ? 'The phone found a device waiting to be paired, but not the one this code is for. Check the code, and that the device is in pairing mode, then try again.'
                : 'The phone found no device waiting to be paired. Check that the device is in pairing mode and close to the phone, then try again.';
        }
        return 'The phone could not connect to the device. Check that it is in pairing mode and close to the phone, then try again.';
    }
    return null;
}

/** Is `error`, or anything it was caused by, one of Type? */
function _hasCause(error, Type) {
    if (typeof Type !== 'function') return false;
    for (let Cause = error, depth = 0; Cause && depth < 8; Cause = Cause.cause, depth++) {
        if (Cause instanceof Type) return true;
        if (Array.isArray(Cause.errors) && Cause.errors.some(Inner => _hasCause(Inner, Type))) return true;
    }
    return false;
}

/**
 * What the phone's Bluetooth list asks for: EVERY device, with the name to look
 * for. ★★ The list is never narrowed by name (user, 2026-11-30): a maker may name
 * the device after the product — IKEA's ALPSTUGA advertised as "ALPSTUGA", not
 * "MATTER-…" — and a narrowed list then shows nothing. Nothing else can narrow
 * it: Matter's mark is service DATA, which no browser filters on. In Web
 * Bluetooth's own requestDevice terms; the phone passes them on.
 *
 * @param {object} Lib_ - the library's MatterBle
 * @param {{longDiscriminator?: number}} Find_ - from decodeSetupCode, or a card's
 * @returns {{request: object, look_for: string}} look_for: the SDK's default
 *          name for this device (MATTER-0592), or its prefix (MATTER-…) when the
 *          code carries only part of the discriminator
 */
export function bluetoothPicker(Lib_, Find_) {
    const look_for = Find_.longDiscriminator !== undefined
        ? `${_BLE_NAME_PREFIX}${discriminatorLabel(Find_.longDiscriminator)}`
        : `${_BLE_NAME_PREFIX}…`;
    return {
        request:  { acceptAllDevices: true, optionalServices: [Lib_.MatterBle.SERVICE_UUID.toLowerCase()] },
        look_for,
    };
}

/**
 * Why the device picked on the phone is not the one the code is for, or null.
 * Asked before anything connects, so a wrong pick never sees the code (D6). A
 * name that is not the SDK's default proves nothing, and is tried: a wrong
 * device then fails at the code, as a wrong code does.
 *
 * @param {object}  Find_ - from decodeSetupCode
 * @param {?string} name  - the name the phone's list showed
 * @returns {?string}
 */
export function pickedDeviceRefusal(Find_, name) {
    const Match = _BLE_NAME_PATTERN.exec(String(name ?? ''));
    if (!Match) return null;
    return isWantedDevice(Find_, Number(Match[1])) ? null : 'That is a different device. Pick the one this code is for.';
}

/**
 * What the phone announces for the device it picked, since the browser cannot
 * read the device's own announcement: the discriminator the code gives. A typed
 * code gives only its top 4 bits, which is all a search by that code compares.
 *
 * @param {object} Find_ - from decodeSetupCode
 * @returns {{discriminator: number, vendor_id: number, product_id: number}}
 */
export function phoneAdvert(Find_) {
    const discriminator = Find_.longDiscriminator
        ?? (Find_.shortDiscriminator ?? 0) << _SHORT_DISCRIMINATOR_SHIFT;
    return { discriminator, vendor_id: 0, product_id: 0 };
}

function _pairingFailureMessage(Lib_, error, through_phone, Heard_) {
    const isA = Type => typeof Type === 'function' && error instanceof Type;
    // Whoever's Bluetooth it was: by these, the device was reached and answered.
    if (_hasCause(error, UnreachableThreadNetworkError)) {
        return 'This device is already on a Thread network that this server cannot reach, so it is probably still set up in another app. Remove it from that app, or reset it to its factory settings, then try again.';
    }
    if (_hasCause(error, Lib_.OperativeConnectionFailedError)) {
        return 'The device was given its network but could not be reached on it, so it was not added. If it is a Thread device, keep it near a border router. Then put it in pairing mode and try again.';
    }
    if (through_phone) return _phoneFailureMessage(Lib_, error, isA, Heard_);
    if (Lib_.AbortedError?.is(error)) {
        return 'The connection to the device dropped. Keep it close to this server and try again.';
    }
    if (isA(Lib_.DeviceNotDiscoveredError)) {
        return 'The device was not found. Check that it is in pairing mode and close to this server, then try again.';
    }
    if (isA(Lib_.DiscoveryIncompleteError)) {
        return 'The device was found but did not answer. Keep it close to this server and try again.';
    }
    // Every attempt failed, or every scanner did: which one, only the cause says.
    if (isA(Lib_.DiscoveryAggregateError)) {
        return 'The device could not be reached. Keep it close to this server and try again.';
    }
    if (isA(Lib_.NoDiscoveryTransportError)) {
        return 'This server has no way to search for the device: neither Bluetooth nor the network could be used.';
    }
    return null;
}

/**
 * A device reached over Bluetooth that is already on a Thread network no
 * border router here serves. The library would skip giving it ours, because it
 * is "connected", then look for it for minutes on a network it cannot reach.
 */
export class UnreachableThreadNetworkError extends Error {
    constructor(network_ids) {
        super(`The device is already on Thread network ${network_ids.join(', ')}, and no border router for it is heard`);
        this.network_ids = network_ids;
    }
}

/**
 * The Thread networks a device says it is connected to, by network id (the
 * extended PAN ID, in hex: what a border router announces as `xp`).
 *
 * @param {object} Collected_ - the library's collectedCommissioningData
 * @returns {string[]}
 */
export function connectedThreadNetworks(Collected_) {
    const threaded = new Set((Collected_?.networkFeatures ?? [])
        .filter(({ value }) => value?.threadNetworkInterface === true)
        .map(({ endpointId }) => Number(endpointId)));
    return (Collected_?.networkStatus ?? [])
        .filter(({ endpointId }) => threaded.has(Number(endpointId)))
        .flatMap(({ value }) => value ?? [])
        .filter(Network => Network?.connected === true && Network.networkId)
        .map(Network => Buffer.from(Network.networkId).toString('hex'));
}

/**
 * The options one pairing runs with.
 *
 * @param {object} Lib_
 * @param {object} Find_     - from decodeSetupCode, or a passcode + long discriminator
 * ★ `abort` stops a pairing until it starts to say it is complete (matter.js
 * 0.18); from there it finishes.
 *
 * @param {object} Settings_ - { node_id, use_ble, wifi_ssid, wifi_password, thread_dataset, timeout_ms, abort, onStage, beforeNetwork, onRefusal }
 * @returns {object}
 */
export function pairingOptions(Lib_, Find_, Settings_) {
    const { node_id, use_ble, wifi_ssid, wifi_password, thread_dataset, timeout_ms, abort, onStage, beforeNetwork, onRefusal } = Settings_;
    return {
        ...Find_,
        ...(abort ? { abort } : {}),
        ...(onStage || beforeNetwork ? { commissioningFlowImpl: stagedFlow(Lib_, { onStage, beforeNetwork }) } : {}),
        discoveryCapabilities: { ble: use_ble, onIpNetwork: true },
        nodeId:       Lib_.NodeId(BigInt(node_id)),
        autoSubscribe: true,
        timeout:      Lib_.Millis(timeout_ms),
        regulatoryLocation:    Lib_.GeneralCommissioning.RegulatoryLocationType.IndoorOutdoor,
        regulatoryCountryCode: _REGULATORY_COUNTRY_ANY,
        ...(wifi_ssid && wifi_password ? { wifiNetwork: { wifiSsid: wifi_ssid, wifiCredentials: wifi_password } } : {}),
        ...(thread_dataset ? { threadNetwork: { operationalDataset: thread_dataset } } : {}),
        onAttestationFailure: Findings_ => {
            const refusal = attestationRefusal(Lib_, Findings_);
            if (refusal === null) return true;
            onRefusal?.(refusal);
            return refusal;
        },
    };
}

/**
 * A Bluetooth name worth showing a person, or ''. The SDK's default names no
 * product, and the rest is whatever a radio nearby chose to say.
 *
 * @param {?string} name
 */
export function productName(name) {
    const text = String(name ?? '').replace(/[\p{C}\p{Z}]+/gu, ' ').trim();
    return _BLE_NAME_PATTERN.test(text) ? '' : [...text].slice(0, _NAME_MAX).join('');
}

/**
 * A commissionable advertisement, in the fields discoverCommissionable reads.
 *
 * @param {object} Descriptor_ - the advertisement as the library received it
 * @param {object} Lib_        - the library's ServerAddress
 * @returns {object}
 */
export function advertFields(Descriptor_, Lib_) {
    const { deviceIdentifier = '', addresses = [], DT, DN, PH, PI, VP } = Descriptor_;
    const [vendor_id = -1, product_id = -1] = VP === undefined ? [] : VP.split('+').map(Number);
    const Ips_ = addresses.filter(Lib_.ServerAddress.isIp);
    // ★ Over Bluetooth deviceIdentifier is the radio address, and one device can
    // announce from several within seconds. What it announces says who it is.
    const has_identity = VP !== undefined && Descriptor_.D !== undefined;
    return {
        instance_name:       has_identity ? `${VP}+${Descriptor_.D}` : deviceIdentifier,
        over_bluetooth:      Ips_.length === 0 && addresses.some(Address => Address.type === 'ble'),
        vendor_id,
        product_id,
        commissioning_mode:  Descriptor_.CM ?? 0,
        device_type:         DT ?? 0,
        device_name:         DN ?? '',
        long_discriminator:  Descriptor_.D ?? 0,
        pairing_hint:        PH ?? -1,
        pairing_instruction: PI ?? '',
        addresses:           Ips_.map(Address => Address.ip),
        port:                Ips_[0]?.port ?? 0,
    };
}

const _WAITING_SUFFIX = '._matterc._udp.local';

/**
 * The devices on the network whose pairing window is open now, as descriptors
 * for advertFields.
 *
 * ★★ READ FROM THE LIVE RECORDS, never from the library's scanner: that copies a
 * device's announcement once and keeps the copy for as long as the device is
 * heard. A device may go on announcing itself after its window closes, saying so
 * (CM=0) under the same name; the scanner still reported it open, and a shared
 * hub's card stayed on Home all night (2026-12-24, matter.js 0.18.2).
 *
 * @param {object} Names  the library's DnssdNames
 * @param {object} Lib_   the library's DiscoveryData, IpService and Diagnostic
 * @returns {Promise<object[]>}
 */
export async function waitingOnNetwork(Names, Lib_) {
    const Waiting = [];
    for (const Name of [...Names.discoveredNames]) {
        const qname = Name.qname.toLowerCase();
        // `_CM._sub._matterc…` and the like are lists of devices, not a device.
        if (!qname.endsWith(_WAITING_SUFFIX) || qname.startsWith('_')) continue;

        const commissioning_mode = Number(Name.parameters.get('CM'));
        const discriminator      = Number(Name.parameters.get('D') ?? NaN);
        if (![1, 2].includes(commissioning_mode) || !Number.isInteger(discriminator)) continue;

        const Service = new Lib_.IpService(Name.qname, Lib_.Diagnostic.via('waiting-devices'), Names);
        const addresses = [...Service.addresses].map(Address => ({ ...Address, type: 'udp' }));
        await Service.close();
        // No address left: it has gone quiet, and only its longest record remains.
        if (addresses.length === 0) continue;

        Waiting.push({
            ...Lib_.DiscoveryData(Name.parameters),
            deviceIdentifier: Name.qname.split('.')[0],
            D:  discriminator,
            CM: commissioning_mode,
            addresses,
        });
    }
    return Waiting;
}
