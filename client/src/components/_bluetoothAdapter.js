// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _bluetoothAdapter.js — which adapter is APPLIED, and is the draft different
// ============================================================================
// The pure half of the Bluetooth card in pageServerConfig.jsx. See the note at
// the bottom of _scheduleDoRow.js for why the rule lives in a .js sibling.
//
// ⚠ The bug this file exists for. `config.bluetooth_adapter` is absent from
// config.example.json, so it is UNDEFINED on a fresh install. The card used
// `configRef.bluetooth_adapter ?? 0` in two places, which made "never chosen"
// and "chose hci0" the same value. On a Pi — which has exactly one adapter, at
// index 0 — that had two consequences, and the second one is severe:
//
//   • hci0 rendered as the ACTIVE adapter before anything had been applied, and
//   • the Apply button rendered only when the draft DIFFERED from the applied
//     value, so 0 !== 0 was false and THE BUTTON NEVER APPEARED AT ALL.
//
// The save is the only thing that writes the env file and restarts the
// middleware, so on a single-adapter host Bluetooth could never be turned on
// through the UI. The card looked completely settled while nothing had happened.
//
// The fix is not a special case, it is refusing to coalesce: unset is `null`,
// and `null` is not adapter 0. Every reading of the applied value goes through
// appliedAdapter() so a future `?? 0` cannot quietly reintroduce this.
// ============================================================================

/**
 * The adapter index actually applied to the middleware, or null if none ever was.
 *
 * ⚠ NEVER default this to 0. That is the whole bug — see the file header.
 * A missing key, an explicit null, and a non-numeric value all mean "nothing has
 * been applied", which is a genuinely different state from "adapter 0 is applied".
 */
export function appliedAdapter(Config) {
    const raw = Config?.bluetooth_adapter;
    return Number.isInteger(raw) ? raw : null;
}

/**
 * Is the drafted selection something the user could apply?
 *
 * True when nothing has been applied yet (so a fresh install can always apply
 * its only adapter) or when the draft differs from what is applied.
 */
export function isAdapterDirty(selected, applied) {
    if (!Number.isInteger(selected)) return false;   // nothing selected yet
    if (applied === null)            return true;    // never applied → always offerable
    return selected !== applied;
}

/**
 * Should this row be marked as the one currently in force?
 *
 * Only ever true once something has actually been applied — an unapplied card
 * must not decorate any row as active, which is precisely the false reassurance
 * the old `?? 0` produced.
 */
export function isAdapterActive(index, applied) {
    return applied !== null && index === applied;
}
