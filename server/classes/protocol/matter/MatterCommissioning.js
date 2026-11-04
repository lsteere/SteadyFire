// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER COMMISSIONING — what a pairing asks of @matter/main
// ============================================================================
// Pure rules, no state: what a setup code decodes to, the options a pairing runs
// with, and when a device's attestation refuses it. Takes the library's names as
// an argument, because the library is loaded late (see MatterFabric).
// ============================================================================

const _REGULATORY_COUNTRY_ANY = 'XX';
const _ATTESTATION_ERROR      = 'error';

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
    if (code.startsWith('MT:')) {
        const [Payload] = Lib_.QrPairingCodeCodec.decode(code);
        return { passcode: Payload.passcode, longDiscriminator: Payload.discriminator };
    }
    const Payload = Lib_.ManualPairingCodeCodec.decode(code);
    return { passcode: Payload.passcode, shortDiscriminator: Payload.shortDiscriminator };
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
 * What a failed pairing says to the person. One that dropped reaches us as the
 * library's bare "Operation aborted", which tells them nothing they can act on.
 *
 * @param {object} Lib_  - the library's AbortedError
 * @param {Error}  error
 * @returns {Error}
 */
export function pairingFailure(Lib_, error) {
    if (!Lib_.AbortedError?.is(error)) return error;
    return new Error('The connection to the device dropped. Keep it close to this server and try again.',
        { cause: error });
}

/**
 * The options one pairing runs with.
 *
 * @param {object} Lib_
 * @param {object} Find_     - from decodeSetupCode, or a passcode + long discriminator
 * @param {object} Settings_ - { node_id, use_ble, wifi_ssid, wifi_password, thread_dataset, timeout_ms, onRefusal }
 * @returns {object}
 */
export function pairingOptions(Lib_, Find_, Settings_) {
    const { node_id, use_ble, wifi_ssid, wifi_password, thread_dataset, timeout_ms, onRefusal } = Settings_;
    return {
        ...Find_,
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
