// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// COMMISSION READINESS — what a green Bluetooth or Matter pip is allowed to mean
// ============================================================================
// Two subsystems, split by OWNER — because the alternative was tried and it
// misnamed every failure it found:
//
//   bleReadiness()   — the HOST's Bluetooth radio. Does this Pi have a working,
//                      powered controller? BlueZ answers, and nothing else.
//   matterReadiness() — MATTER's ability to commission: its link, the network
//                      credentials it would hand a new device, and its own use
//                      of Bluetooth (capability, adapter, unit, middleware).
//
// ★★ The split is the correction. "Bluetooth" used to carry all of it, so four
// of its six facts were really about matterjs-server — its process, its unit,
// its env file — and a perfectly healthy radio reported red because a middleware
// deployment detail was wrong. The message said Bluetooth and meant Matter, and
// no amount of rewording fixes a status that names the wrong owner.
//
// They still share a module because they remain two halves of ONE question —
// could this server bring a new device onto the network right now — and both
// were green on a server where neither was true. Keeping them together is what
// stops the halves drifting apart again.
// ============================================================================
// ⚠ This exists because the System Monitor lied. The old probe asked BlueZ one
// question — `bluetoothctl show` → `Powered: yes` — and painted the pip green on
// the answer. A powered radio is necessary and nowhere near sufficient: on a
// fresh install the radio is powered, Bluetooth reads UP with a green tick, and
// commissioning cannot discover a single device. Three separate gaps all present
// exactly that way, and the monitor reported none of them.
//
// So the rule is deliberately end-state, not component-state:
//
//   ★ Matter reads clean only when a device could be commissioned over BLE right
//     now. Anything less is degraded, with the reason named.
//
// The facts that have to hold, and why each is its own question:
//
//   radio_powered   — the host controller exists and is on. BlueZ knows this.
//                     ★ THE ONLY ONE THE BLUETOOTH SUBSYSTEM REPORTS.
//   can_scan        — the node binary running the Matter middleware holds
//                     cap_net_raw. matter.js opens RAW HCI SOCKETS, and without
//                     the capability a non-root process scans and finds nothing.
//                     It does not error. This is the one that cost a day: BLE
//                     reported enabled and discovery returned empty forever.
//   adapter_present — the adapter that was CHOSEN is still on this host, and the
//                     number the middleware runs on is that radio's. A USB
//                     dongle selected and later unplugged leaves the config
//                     pointing at nothing, and the middleware does not notice.
//   middleware_ble  — the middleware accepted an adapter. This is the OBSERVED
//                     EFFECT of the configuration chain, which is why it is
//                     checked instead of the chain: if the unit never pulled in
//                     its env file, or no adapter was ever applied, this is
//                     false and it does not matter which link broke.
//                     ⚠ It is NOT proof BLE works. It says an id was ACCEPTED,
//                     and a host reported `true` for an adapter it did not have.
//                     That is what `adapter_present` is for.
//
// The chain links (`env_wired`, `adapter_chosen`) are still reported, but only
// as ADVICE — they explain a false `middleware_ble`, they don't decide the state.
// Keeping cause and effect apart is what stops the status from disagreeing with
// the thing it is describing.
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
    ADAPTER_MISSING: 'adapter_missing', // the chosen adapter is not on this host
    MIDDLEWARE_OFF: 'middleware_off',  // middleware reports BLE off for some other reason
    MIDDLEWARE_UNKNOWN: 'middleware_unknown',  // middleware never answered — BLE unprovable
};

// Ordered so the UI lists gaps the same way every time, regardless of the order
// the probes happened to answer in.
const _GAP_ORDER = [
    BLE_GAPS.NO_TOOLING, BLE_GAPS.NO_RADIO, BLE_GAPS.RADIO_OFF, BLE_GAPS.NO_CAPABILITY,
    BLE_GAPS.NOT_WIRED, BLE_GAPS.NO_ADAPTER, BLE_GAPS.ADAPTER_MISSING,
    BLE_GAPS.MIDDLEWARE_OFF, BLE_GAPS.MIDDLEWARE_UNKNOWN,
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
    // ⚠ `ble_in_use` is EVIDENCE, not a Matter gap sneaking back across the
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
 * Can MATTER use Bluetooth to commission? The middleware-deployment half.
 *
 * ★★ Split out of bleReadiness() because these facts have a different OWNER.
 * Every one is about matterjs-server — its process capabilities, its systemd
 * unit, its env file, what it reports — and not one is about the Pi's radio.
 * Sharing a heading produced this project's most confusing message: a perfectly
 * healthy controller reporting "Bluetooth" in trouble because a middleware
 * detail was wrong, under a word that named the wrong thing.
 *
 * Returns GAPS ONLY, no state: the caller folds these into Matter's own status,
 * because losing BLE means losing the ability to ADD devices while every
 * commissioned one keeps working. That is degraded, never down — see
 * matterReadiness().
 *
 * @param  {object} Facts
 *   can_scan        true | false | null   middleware process holds cap_net_raw
 *   middleware_ble  true | false | null   middleware reports BLE enabled
 *   env_wired       true | false | null   unit pulls in the env file   (advice)
 *   adapter_chosen  true | false | null   an adapter has been applied  (advice)
 *   adapter_present true | false | null   that adapter exists on this host
 * @returns {string[]} gaps in fix order
 */
export function matterBleGaps(Facts = {}) {
    const {
        can_scan        = null,
        middleware_ble  = null,
        env_wired       = null,
        adapter_chosen  = null,
        adapter_present = null,
    } = Facts;

    const gaps = new Set();

    if (can_scan === false) gaps.add(BLE_GAPS.NO_CAPABILITY);

    // ★ The chosen adapter is not on this host — a dongle selected and later
    // unplugged, or an id that never existed. THIS IS THE FALSE-GREEN CASE:
    // matterjs-server reports `bluetooth_enabled: true` for an adapter it cannot
    // possibly scan with, so without this the pip goes green and discovery
    // silently finds nothing. Observed on a real host: adapter 1 configured,
    // only hci0 present, middleware cheerfully reporting BLE enabled.
    //
    // It is also why `middleware_ble === true` is not proof BLE works, which the
    // old model treated it as. The flag means an id was ACCEPTED, nothing more.
    if (adapter_present === false) gaps.add(BLE_GAPS.ADAPTER_MISSING);

    // The chain links speak only when the end state is actually wrong. A middleware
    // that has BLE running does not need to be told its unit is unwired — that
    // combination means someone wired it by hand, which is a fix, not a fault.
    if (middleware_ble === false) {
        if (env_wired      === false) gaps.add(BLE_GAPS.NOT_WIRED);
        if (adapter_chosen === false) gaps.add(BLE_GAPS.NO_ADAPTER);
        // Nothing upstream explains it — say so rather than reporting no gap at
        // all, which would leave a warning with no reason attached.
        if (env_wired !== false && adapter_chosen !== false) gaps.add(BLE_GAPS.MIDDLEWARE_OFF);
    }

    // ★ A DEGRADED STATE MUST ALWAYS NAME A REASON. `middleware_ble` is the one
    // fact that has to be a hard true, so a null — we never got an answer out of
    // the middleware — would otherwise degrade with nothing to say. That shipped
    // once: Bluetooth showed a red X, the card showed no fault, and commissioning
    // worked. An unexplained warning is worse than none; it teaches people to
    // ignore the strip, which is how the original green tick did its damage.
    //
    // ⚠ This is NOT "null accuses" — the gap says the state is UNKNOWN, not that
    // BLE is off. We flag it because we cannot prove it works, and the reason we
    // give is exactly that.
    if (middleware_ble === null) gaps.add(BLE_GAPS.MIDDLEWARE_UNKNOWN);

    return orderGaps(gaps);
}

/**
 * Is this gap about Bluetooth (as opposed to the link or credentials)?
 *
 * Matter now carries BLE gaps alongside its own, and the Bluetooth setup card
 * wants the BLE ones back — reporting is split by owner, but REPAIRS live in
 * one place. Derived from BLE_GAPS so a gap added there is covered without a
 * second list to forget.
 */
const _BLE_GAP_SET = new Set(Object.values(BLE_GAPS));
export function isBleGap(gap) {
    return _BLE_GAP_SET.has(gap);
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
    // cannot even read what credentials it holds, so do not guess at them. The
    // BLE facts are equally unreadable, which is why they are not consulted here.
    if (link_up === false) return { state: 'down', gaps: [MATTER_GAPS.LINK_DOWN] };

    const gaps = new Set();

    // Unknown credentials are not absent credentials.
    const noWifi   = wifi_credentials   === false;
    const noThread = thread_credentials === false;
    if (noWifi && noThread) {
        gaps.add(MATTER_GAPS.NO_CREDENTIALS);
        gaps.add(MATTER_GAPS.NO_WIFI);
        gaps.add(MATTER_GAPS.NO_THREAD);
    }

    // Matter's own use of Bluetooth — its capability, its adapter, its unit.
    // ★ DEGRADED, never down, for exactly the reason credentials are: the link
    // is up and every commissioned device keeps working. What is lost is adding
    // new ones. Painting that red would cry wolf at a finished, healthy house,
    // and a monitor that cries wolf gets ignored.
    for (const gap of matterBleGaps(Facts)) gaps.add(gap);

    if (gaps.size === 0) return { state: 'up', gaps: [] };
    return { state: 'degraded', gaps: orderGaps(gaps) };
}
