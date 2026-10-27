// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _monitorVisibility.js
// ============================================================================
// Which System Monitor cards belong on Home, given the user's setting.
//
// The setting is three-way — Always / Never / Only When Needed — and the third
// one is the only one that needs a rule: it shows whichever of the monitor's
// three cards is currently surfacing something, and nothing when the house is
// clean. A pure module because that rule is read from two directions (the card
// that renders and the test that pins it), and because "what counts as needing
// attention" is a product decision that has already been answered differently
// by different screens once — see the Ignore-device drift recorded in
// Inventory.js.
//
// ⚠ THE RULE IS NOT "the pip isn't green". Two states are deliberately NOT
// attention:
//
//   • NOT CONFIGURED (the gray "–") is not a fault. Email with no SMTP set is
//     the normal state of most installs, and counting it would leave Subsystem
//     Status permanently on — which quietly turns "Only When Needed" into
//     "Always" and makes the setting a lie.
//
// …and one state that is NOT a fault IS attention:
//
//   • DISABLED counts, even though nothing is wrong. Something the user
//     switched off is exactly what a monitor exists to keep reminding them
//     about — a routine silenced three months ago is indistinguishable from a
//     routine that never worked, and the difference is a sentence on a card
//     nobody sees if the card hides itself. This is why the inventory rule is
//     "any non-zero count" rather than "anything broken".
//
// ★ GAPS COUNT REGARDLESS OF STATE. A subsystem can report `up` and still carry
// gaps — that is the exact shape of the bug the reason lines were built for
// (Bluetooth and Matter both green on a server that could not commission a
// single device). Keying off the pip alone would rebuild it: the card would hide
// itself while holding the sentence that explains the failure.

// The stored value of the `system_monitor_on_home` user setting.
//
// Persisted, so these strings are a data contract — migration 2029 wrote them
// over the old 1/0 boolean and nothing may write another.
//
// ★ 'always' IS RETIRED (migration 3029 moved every account on it to
// 'when_needed'). The Monitor grew to more cards than a Home screen can carry
// at all times — and a map that never "needs attention" — so Home shows the
// cards that are surfacing something, or none (user decision). The Monitor's
// own page still shows every card; that is the strip's default, not a setting.
export const MONITOR_ON_HOME = {
    NEVER:       'never',
    WHEN_NEEDED: 'when_needed',
};

// Fallback for a row written before the setting existed. Never inline this:
// the server's defaultSettings() answers for NEW accounts and this answers for
// old ones, and the two disagreeing is how a user ends up with a Home that
// contradicts their own settings page.
export const MONITOR_ON_HOME_DEFAULT = MONITOR_ON_HOME.NEVER;

/**
 * Does ONE subsystem pip have something to say?
 *
 * Asked per icon, not per card: on a when-needed Home the Subsystem Status card
 * draws only the icons this answers yes for, so one red Thread pip does not
 * bring the eleven healthy ones with it. The card shows when any icon does.
 *
 * @param {{state?: string, detail?: {gaps?: string[]}}} Row_
 * @returns {boolean}
 */
export function subsystemNeedsAttention(Row_) {
    return Row_?.state === 'down' ||
        Row_?.state === 'degraded' ||
        (Row_?.detail?.gaps?.length ?? 0) > 0;
}

/**
 * Does the Service Status card have something to say? Any non-zero count —
 * offline, broken OR disabled (see the header for why switched-off things are
 * worth surfacing).
 *
 * @param {{offline?: {count?: number}, broken?: {count?: number}, disabled?: {count?: number}}} inventory
 * @returns {boolean}
 */
/**
 * Does the Firmware card have something to say? Only a device actually waiting
 * on an update counts.
 *
 * ⚠ NOT "have we checked yet". A server that has not run its first sweep says
 * nothing rather than announcing its own ignorance — the card explains that
 * state when it is open, but it is not a reason to open it. The opposite rule
 * would put a firmware card on every Home for the first five minutes after
 * every restart, which trains people to close it.
 *
 * @param {{count?: number}} firmware
 * @returns {boolean}
 */
export function firmwareNeedsAttention(firmware) {
    return (firmware?.count ?? 0) > 0;
}

export function inventoryNeedsAttention(inventory) {
    if (!inventory) return false;
    return (inventory.offline?.count  ?? 0) > 0
        || (inventory.broken?.count   ?? 0) > 0
        || (inventory.disabled?.count ?? 0) > 0;
}
