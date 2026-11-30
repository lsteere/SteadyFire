// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER READINESS — what a green Matter pip is allowed to mean
// ============================================================================
// Matter's half of "could this server bring a new device onto the network right
// now". The host radio's half — is there a working, powered Bluetooth
// controller — is bleReadiness() in shared/CommissionReadiness.js, which also
// holds the Bluetooth gap vocabulary both halves report in.
//
// ★★ Split by OWNER. "Bluetooth" used to carry all of it, so facts about Matter
// reported as the radio, and a perfectly healthy radio went red. Every fact
// here is about MATTER: its link, the network credentials it would hand a new
// device, and its own use of Bluetooth (capability, adapter). Its Bluetooth
// gaps are still Bluetooth gaps (isBleGap), so the Bluetooth setup card can
// take the repairs back — reporting is split by owner, repairs live in one
// place.
//
// The rule is end-state, not component-state:
//
//   ★ Matter reads clean only when a device could be commissioned over BLE right
//     now. Anything less is degraded, with the reason named.
//
// Every fact is TRUE | FALSE | NULL, and null means "could not determine" — not
// "bad". A host with no `getcap` must not be accused of missing a capability.
// Only a definite `false` is a gap.
//
// Called by MatterAdapter.health(), the protocol's row on the System Monitor.
// ============================================================================

import { BLE_GAPS, BLE_GAP_ORDER } from '../../../../shared/CommissionReadiness.js';

// ⚠ Matter being open says nothing about being able to commission. `isConnected()`
// is true on a server that cannot onboard a single device.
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
    LINK_DOWN:       'link_down',        // Matter is not open
    NO_CREDENTIALS:  'no_credentials',   // neither WiFi nor Thread — nothing can be onboarded
    NO_WIFI:         'no_wifi',          // names which kind is missing (advice)
    NO_THREAD:       'no_thread',
};

// Stable display order, independent of insertion order: the Bluetooth gaps in
// the order a person fixes them, then Matter's own.
const _ORDER = [
    ...BLE_GAP_ORDER,
    MATTER_GAPS.LINK_DOWN, MATTER_GAPS.NO_CREDENTIALS,
    MATTER_GAPS.NO_WIFI, MATTER_GAPS.NO_THREAD,
];

function _ordered(gaps) {
    return _ORDER.filter(gap => gaps.has(gap));
}

/**
 * Can MATTER use Bluetooth to commission? These facts have a different OWNER
 * from the radio's: every one is about Matter's use of the radio, and not one
 * about the radio. Sharing a heading produced this project's most confusing
 * message — a perfectly healthy controller reporting "Bluetooth" in trouble
 * because a Matter detail was wrong.
 *
 * Gaps only, no state: losing BLE means losing the ability to ADD devices while
 * every commissioned one keeps working. That is degraded, never down.
 *
 * The facts:
 *   can_scan        the node binary running Matter holds cap_net_raw.
 *                   @matter/main opens RAW HCI SOCKETS, and without the
 *                   capability a non-root process scans and finds nothing. It
 *                   does not error. This is the one that cost a day: BLE
 *                   reported enabled and discovery returned empty forever.
 *   adapter_present the adapter that was CHOSEN is still on this host. A USB
 *                   dongle selected and later unplugged leaves the config
 *                   pointing at nothing, and Matter does not notice.
 *   ble_enabled     Matter accepted an adapter — the OBSERVED EFFECT of the
 *                   configuration chain, which is why it is checked instead of
 *                   the chain. ⚠ NOT proof BLE works: it says an id was
 *                   ACCEPTED, and a host reported `true` for an adapter it did
 *                   not have. That is what `adapter_present` is for.
 *   adapter_chosen  an adapter has been applied — ADVICE only: it explains a
 *                   false `ble_enabled`, it does not decide the state.
 *
 * @param  {object} Facts
 * @returns {Set<string>} gaps
 */
function _bleGaps(Facts) {
    const {
        can_scan        = null,
        ble_enabled     = null,
        adapter_chosen  = null,
        adapter_present = null,
    } = Facts;

    const gaps = new Set();

    if (can_scan === false) gaps.add(BLE_GAPS.NO_CAPABILITY);

    // ★ THE FALSE-GREEN CASE: Matter reports Bluetooth on for an adapter it
    // cannot possibly scan with, so without this the pip goes green and
    // discovery silently finds nothing. Observed on a real host: adapter 1
    // configured, only hci0 present, BLE cheerfully reported as enabled.
    if (adapter_present === false) gaps.add(BLE_GAPS.ADAPTER_MISSING);

    // The chain links speak only when the end state is actually wrong. Matter
    // that has BLE running does not need to be told its unit is unwired — that
    // combination means someone wired it by hand, which is a fix, not a fault.
    if (ble_enabled === false) {
        if (adapter_chosen === false) gaps.add(BLE_GAPS.NO_ADAPTER);
        // Nothing upstream explains it — say so rather than reporting no gap at
        // all, which would leave a warning with no reason attached.
        if (adapter_chosen !== false) gaps.add(BLE_GAPS.MIDDLEWARE_OFF);
    }

    // ★ A DEGRADED STATE MUST ALWAYS NAME A REASON. `ble_enabled` is the one
    // fact that has to be a hard true, so a null — we never got an answer out of
    // Matter — would otherwise degrade with nothing to say. That shipped once:
    // Bluetooth showed a red X, the card showed no fault, and commissioning
    // worked. ⚠ This is NOT "null accuses" — the gap says the state is UNKNOWN,
    // not that BLE is off.
    if (ble_enabled === null) gaps.add(BLE_GAPS.MIDDLEWARE_UNKNOWN);

    return gaps;
}

/**
 * Matter's Bluetooth gaps alone, in report order: for a caller with no link or
 * credentials to read — deploy/Verify.js, at the end of an install or update.
 *
 * @returns {string[]}
 */
export function matterBleGaps(Facts = {}) {
    return _ordered(_bleGaps(Facts));
}

/**
 * Resolve Matter commissioning readiness.
 *
 * @param  {object} Facts
 *   link_up            true | false | null   Matter reachable (null = Matter off)
 *   wifi_credentials   true | false | null   WiFi credentials stored
 *   thread_credentials true | false | null   Thread dataset stored
 *   …and the Bluetooth facts _bleGaps reads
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

    const gaps = _bleGaps(Facts);

    // Unknown credentials are not absent credentials.
    if (wifi_credentials === false && thread_credentials === false) {
        gaps.add(MATTER_GAPS.NO_CREDENTIALS);
        gaps.add(MATTER_GAPS.NO_WIFI);
        gaps.add(MATTER_GAPS.NO_THREAD);
    }

    if (gaps.size === 0) return { state: 'up', gaps: [] };
    return { state: 'degraded', gaps: _ordered(gaps) };
}
