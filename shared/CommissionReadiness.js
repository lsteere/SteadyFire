// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// COMMISSION READINESS — what a green Bluetooth or Matter pip is allowed to mean
// ============================================================================
// Two subsystems, one question asked twice: could this server actually bring a
// new device onto the network right now? Bluetooth answers for the TRANSPORT
// (can we reach an unconfigured device at all) and Matter for the DESTINATION
// (do we have a network to hand it once we do). Both were green on a server
// where neither was true, which is why they share a module: the two halves of
// one failure should not be able to drift apart.
// ============================================================================
// ⚠ This exists because the System Monitor lied. The old probe asked BlueZ one
// question — `bluetoothctl show` → `Powered: yes` — and painted the pip green on
// the answer. A powered radio is necessary and nowhere near sufficient: on a
// fresh install the radio is powered, Bluetooth reads UP with a green tick, and
// commissioning cannot discover a single device. Three separate gaps all present
// exactly that way, and the monitor reported none of them.
//
// So the rule here is deliberately end-state, not component-state:
//
//   ★ A green Bluetooth pip means "a device could be commissioned over BLE right
//     now." Anything less is not green.
//
// The three facts that have to hold, and why each is its own question:
//
//   radio_powered  — the host controller exists and is on. BlueZ knows this.
//   can_scan       — the node binary running the Matter middleware holds
//                    cap_net_raw. matter.js opens RAW HCI SOCKETS, and without
//                    the capability a non-root process scans and finds nothing.
//                    It does not error. This is the one that cost a day: BLE
//                    reported enabled and discovery returned empty forever.
//   middleware_ble — the middleware actually took an adapter. This is the
//                    OBSERVED EFFECT of the whole configuration chain, which is
//                    why it is checked instead of the chain: if the unit never
//                    pulled in its env file, or no adapter was ever applied, this
//                    is false and it does not matter which link broke.
//
// The chain links (`env_wired`, `adapter_chosen`) are still reported, but only
// as ADVICE — they explain a false `middleware_ble`, they don't decide the state.
// Keeping cause and effect apart is what stops the pip from disagreeing with the
// thing it is describing.
//
// Every fact is TRUE | FALSE | NULL, and null means "could not determine" — not
// "bad". A host with no `getcap` must not be accused of missing a capability.
// Only a definite `false` is a gap.
// ============================================================================

// The gaps, in the order a person would fix them: get a radio, turn it on, let
// the process use it, wire the setting through, then choose one.
export const BLE_GAPS = {
    NO_TOOLING:     'no_tooling',      // bluez absent — we cannot SEE the radio
    NO_RADIO:       'no_radio',        // no Bluetooth controller on this host
    RADIO_OFF:      'radio_off',       // controller present, powered off
    NO_CAPABILITY:  'no_capability',   // node lacks cap_net_raw — scans find nothing
    NOT_WIRED:      'not_wired',       // unit has no EnvironmentFile — adapter can't apply
    NO_ADAPTER:     'no_adapter',      // no adapter has been chosen yet
    MIDDLEWARE_OFF: 'middleware_off',  // middleware reports BLE off for some other reason
    MIDDLEWARE_UNKNOWN: 'middleware_unknown',  // middleware never answered — BLE unprovable
};

// Ordered so the UI lists gaps the same way every time, regardless of the order
// the probes happened to answer in.
const _GAP_ORDER = [
    BLE_GAPS.NO_TOOLING, BLE_GAPS.NO_RADIO, BLE_GAPS.RADIO_OFF, BLE_GAPS.NO_CAPABILITY,
    BLE_GAPS.NOT_WIRED, BLE_GAPS.NO_ADAPTER, BLE_GAPS.MIDDLEWARE_OFF,
    BLE_GAPS.MIDDLEWARE_UNKNOWN,
];

/**
 * Resolve BLE readiness from the observed facts.
 *
 * @param  {object} Facts
 *   radio_powered   true | false | null   host controller powered (BlueZ)
 *   can_scan        true | false | null   node binary holds cap_net_raw
 *   middleware_ble  true | false | null   middleware reports BLE enabled
 *   env_wired       true | false | null   unit pulls in the env file   (advice only)
 *   adapter_chosen  true | false | null   an adapter has been applied  (advice only)
 *   ble_consumer    boolean               is anything actually using BLE
 * @returns {{ state: 'up'|'down'|'not_configured', gaps: string[] }}
 */
export function bleReadiness(Facts = {}) {
    const {
        radio_powered  = null,
        radio_tooling  = true,
        can_scan       = null,
        middleware_ble = null,
        env_wired      = null,
        adapter_chosen = null,
        ble_consumer   = true,
    } = Facts;

    // ⚠ "I cannot see a radio" is not "there is no radio". Both `bluetoothctl`
    // and `hciconfig` come from bluez, which is not guaranteed to be installed —
    // and without it we reported NO_RADIO, blaming the hardware for a missing
    // package on a Pi that has a perfectly good controller. Name the real
    // problem, which is also the one the user can actually act on.
    //
    // Unless BLE is demonstrably running: the middleware having taken an adapter
    // proves both that a radio exists and that it works, so there is nothing to
    // report and no reason to nag about tooling we did not need.
    if (radio_tooling === false && middleware_ble !== true) {
        return { state: 'not_configured', gaps: [BLE_GAPS.NO_TOOLING] };
    }

    // No controller at all is not a fault — it is a host without the hardware,
    // and the same word the rest of the monitor uses for "does not apply here".
    if (radio_powered === null && middleware_ble !== true) {
        return { state: 'not_configured', gaps: [BLE_GAPS.NO_RADIO] };
    }

    // Nothing consumes BLE (Matter installed with --no-matter, say). The radio's
    // own state is still worth reporting, but a missing capability or an unwired
    // unit is not a problem anyone has — do not invent one.
    if (!ble_consumer) {
        return radio_powered
            ? { state: 'up',   gaps: [] }
            : { state: 'down', gaps: [BLE_GAPS.RADIO_OFF] };
    }

    const gaps = new Set();
    if (radio_powered  === false) gaps.add(BLE_GAPS.RADIO_OFF);
    if (can_scan       === false) gaps.add(BLE_GAPS.NO_CAPABILITY);

    // The chain links speak only when the end state is actually wrong. A middleware
    // that has BLE running does not need to be told its unit is unwired — that
    // combination means someone wired it by hand, which is a fix, not a fault.
    if (middleware_ble === false) {
        if (env_wired      === false) gaps.add(BLE_GAPS.NOT_WIRED);
        if (adapter_chosen === false) gaps.add(BLE_GAPS.NO_ADAPTER);
        // Nothing upstream explains it — say so rather than reporting no gap at
        // all, which would leave a red pip with no reason attached.
        if (env_wired !== false && adapter_chosen !== false) gaps.add(BLE_GAPS.MIDDLEWARE_OFF);
    }

    // ★ A RED PIP MUST ALWAYS NAME A REASON. `middleware_ble` is the one fact
    // that has to be a hard true for green, so a null — we never got an answer
    // out of the middleware — lands on `down` with nothing above having anything
    // to say. That shipped: Bluetooth showed a red X, the card showed no fault,
    // and commissioning worked. An unexplained red is worse than no red at all;
    // it teaches people to ignore the strip, which is how the original green
    // tick did its damage.
    //
    // ⚠ This is NOT "null accuses" — the gap says the state is UNKNOWN, not that
    // BLE is off. We are red because we cannot prove it works, and the reason we
    // give is exactly that.
    if (middleware_ble === null) gaps.add(BLE_GAPS.MIDDLEWARE_UNKNOWN);

    // `up` requires the middleware to demonstrably have BLE running, and nothing
    // to be definitively broken. Note the asymmetry: `middleware_ble` must be a
    // hard true (it is the proof BLE actually works), while the host facts need
    // only not be a hard false. An unreadable radio or an unreadable capability
    // set does not overrule a middleware that is visibly scanning — the evidence
    // beats the inference.
    const ready = radio_powered !== false && can_scan !== false && middleware_ble === true;

    return { state: ready ? 'up' : 'down', gaps: orderGaps(gaps) };
}

// Stable display order, independent of insertion order.
export function orderGaps(gaps) {
    const present = gaps instanceof Set ? gaps : new Set(gaps ?? []);
    return [..._GAP_ORDER, ..._MATTER_GAP_ORDER].filter(gap => present.has(gap));
}

// ============================================================================
// MATTER — the destination half
// ============================================================================
// ⚠ The link being up says nothing about being able to commission. The old
// probe was `isConnected()` on the WebSocket to matterjs-server, which is true
// on a server that cannot onboard a single device.
//
// Commissioning hands the new device a network to join. With NO credentials of
// either kind stored, BLE pairing succeeds and the device then has nowhere to
// go — it drops off and the pairing fails, which reads as a device fault.
//
// ★ Missing credentials are DEGRADED, never DOWN. The link is genuinely up and
// every device already commissioned keeps working; what is lost is the ability
// to add new ones. Painting that red would cry wolf at a finished, healthy
// system, and a monitor that cries wolf gets ignored — which is how the
// original green tick did its damage in the first place.
//
// ⚠ Only the total absence of credentials is a gap. WiFi-only and Thread-only
// are both complete, deliberate configurations — a home with no Thread devices
// is not missing anything. Naming WHICH kind is absent is advice for the case
// where nothing at all is set, not a demand for both.
export const MATTER_GAPS = {
    LINK_DOWN:       'link_down',        // middleware unreachable
    NO_CREDENTIALS:  'no_credentials',   // neither WiFi nor Thread — nothing can be onboarded
    NO_WIFI:         'no_wifi',          // names which kind is missing (advice)
    NO_THREAD:       'no_thread',
};

const _MATTER_GAP_ORDER = [
    MATTER_GAPS.LINK_DOWN, MATTER_GAPS.NO_CREDENTIALS,
    MATTER_GAPS.NO_WIFI, MATTER_GAPS.NO_THREAD,
];

/**
 * Resolve Matter commissioning readiness.
 *
 * @param  {object} Facts
 *   link_up            true | false | null   middleware reachable (null = Matter off)
 *   wifi_credentials   true | false | null   WiFi credentials stored
 *   thread_credentials true | false | null   Thread dataset stored
 * @returns {{ state: 'up'|'degraded'|'down'|'not_configured', gaps: string[] }}
 */
export function matterReadiness(Facts = {}) {
    const { link_up = null, wifi_credentials = null, thread_credentials = null } = Facts;

    // Matter not installed or disabled — nothing to report.
    if (link_up === null) return { state: 'not_configured', gaps: [] };

    // A dead link is the bigger fact and subsumes everything downstream: we
    // cannot even read what credentials it holds, so do not guess at them.
    if (link_up === false) return { state: 'down', gaps: [MATTER_GAPS.LINK_DOWN] };

    // Unknown credentials are not absent credentials.
    const noWifi   = wifi_credentials   === false;
    const noThread = thread_credentials === false;
    if (noWifi && noThread) {
        return {
            state: 'degraded',
            gaps:  orderGaps([MATTER_GAPS.NO_CREDENTIALS, MATTER_GAPS.NO_WIFI, MATTER_GAPS.NO_THREAD]),
        };
    }

    return { state: 'up', gaps: [] };
}
