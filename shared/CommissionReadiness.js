// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// COMMISSION READINESS — what a green Bluetooth pip is allowed to mean
// ============================================================================
// The HOST's half of "could this server bring a new device onto the network
// right now": does this Pi have a working, powered Bluetooth controller? BlueZ
// answers, and nothing else (bleReadiness).
//
// The other half — a protocol's OWN ability to commission over that radio: its
// link, the credentials it would hand a device, its capability to scan — is
// that protocol's, and lives in its adapter (MatterAdapter.health, through
// protocol/matter/MatterReadiness.js). What is shared is the VOCABULARY: a
// protocol's Bluetooth problems are reported in BLE_GAPS, so isBleGap() can hand
// every one of them back to the Bluetooth setup card — reporting is split by
// owner, but REPAIRS live in one place.
//
// ★★ The split is the correction. "Bluetooth" used to carry all of it, so facts
// about the protocol reported as the radio, and a perfectly healthy radio went
// red. The message said Bluetooth and meant Matter, and no amount of rewording
// fixes a status that names the wrong owner.
// ============================================================================
// ⚠ This exists because the System Monitor lied. The old probe asked BlueZ one
// question — `bluetoothctl show` → `Powered: yes` — and painted the pip green on
// the answer. A powered radio is necessary and nowhere near sufficient: on a
// fresh install the radio is powered, Bluetooth reads UP with a green tick, and
// commissioning cannot discover a single device.
//
// Every fact is TRUE | FALSE | NULL, and null means "could not determine" — not
// "bad". Only a definite `false` is a gap.
// ============================================================================

// The gaps, in the order a person would fix them: get a radio, turn it on, let
// the process use it, wire the setting through, then choose one.
export const BLE_GAPS = {
    NO_TOOLING:     'no_tooling',      // bluez absent — we cannot SEE the radio
    NO_RADIO:       'no_radio',        // no Bluetooth controller on this host
    RADIO_OFF:      'radio_off',       // controller present, powered off
    NO_CAPABILITY:  'no_capability',   // node lacks cap_net_raw — scans find nothing
    NO_ADAPTER:     'no_adapter',      // no adapter has been chosen yet
    ADAPTER_MISSING: 'adapter_missing', // the chosen adapter is not on this host
    MIDDLEWARE_OFF: 'middleware_off',  // the protocol reports BLE off for some other reason
    MIDDLEWARE_UNKNOWN: 'middleware_unknown',  // the protocol never answered — BLE unprovable
};

// Ordered so the UI lists gaps the same way every time, regardless of the order
// the probes happened to answer in. Exported for a protocol that orders its own
// gaps after these (MatterReadiness).
export const BLE_GAP_ORDER = [
    BLE_GAPS.NO_TOOLING, BLE_GAPS.NO_RADIO, BLE_GAPS.RADIO_OFF, BLE_GAPS.NO_CAPABILITY,
    BLE_GAPS.NO_ADAPTER, BLE_GAPS.ADAPTER_MISSING,
    BLE_GAPS.MIDDLEWARE_OFF, BLE_GAPS.MIDDLEWARE_UNKNOWN,
];

/**
 * Resolve BLE readiness from the observed facts.
 *
 * @param  {object} Facts
 *   radio_powered   true | false | null   host controller powered (BlueZ)
 *   radio_tooling   boolean               bluez is installed, so BlueZ can be asked
 *   ble_in_use      boolean               a protocol holds a Bluetooth adapter now
 * @returns {{ state: 'up'|'down'|'not_configured', gaps: string[] }}
 */
export function bleReadiness(Facts = {}) {
    const {
        radio_powered = null,
        radio_tooling = true,
        ble_in_use    = false,
    } = Facts;

    // ⚠ "I cannot see a radio" is not "there is no radio". Both `bluetoothctl`
    // and `hciconfig` come from bluez, which is not guaranteed to be installed —
    // and without it we reported NO_RADIO, blaming the hardware for a missing
    // package on a Pi that has a perfectly good controller. Name the real
    // problem, which is also the one the user can actually act on.
    //
    // Unless BLE is demonstrably running: a consumer having taken an adapter
    // proves both that a radio exists and that it works, so there is nothing to
    // report and no reason to nag about tooling we did not need.
    if (radio_tooling === false && !ble_in_use) {
        return { state: 'not_configured', gaps: [BLE_GAPS.NO_TOOLING] };
    }

    // No controller at all is not a fault — it is a host without the hardware,
    // and the same word the rest of the monitor uses for "does not apply here".
    //
    // ⚠ `ble_in_use` is EVIDENCE, not a protocol gap sneaking back across the
    // split. A radio a consumer is visibly transmitting on exists whatever BlueZ
    // will admit to — and `bluetoothctl show` genuinely reports no default
    // controller while another process holds the adapter. Announcing "no
    // Bluetooth adapter" in the middle of a working commission would be the
    // monitor's oldest mistake in a new costume.
    if (radio_powered === null && !ble_in_use) {
        return { state: 'not_configured', gaps: [BLE_GAPS.NO_RADIO] };
    }

    // A radio positively seen OFF beats that evidence: it is also evidence, and
    // it is fresher.
    if (radio_powered === false) {
        return { state: 'down', gaps: [BLE_GAPS.RADIO_OFF] };
    }

    return { state: 'up', gaps: [] };
}

/**
 * Is this gap about Bluetooth (as opposed to the link or credentials)?
 *
 * A protocol carries BLE gaps alongside its own, and the Bluetooth setup card
 * wants the BLE ones back — reporting is split by owner, but REPAIRS live in
 * one place. Derived from BLE_GAPS so a gap added there is covered without a
 * second list to forget.
 */
const _BLE_GAP_SET = new Set(Object.values(BLE_GAPS));
export function isBleGap(gap) {
    return _BLE_GAP_SET.has(gap);
}

// Stable display order, independent of insertion order. Bluetooth gaps only.
export function orderGaps(gaps) {
    const present = gaps instanceof Set ? gaps : new Set(gaps ?? []);
    return BLE_GAP_ORDER.filter(gap => present.has(gap));
}
