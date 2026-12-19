// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// bluetoothAdapter.js — which adapter is APPLIED, and is the draft different
// ============================================================================
// The pure half of the Bluetooth card in pageServerConfig.jsx. See the note at
// the bottom of scheduleDoRow.js for why the rule lives in a .js sibling.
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
// Matter, so on a single-adapter host Bluetooth could never be turned on
// through the UI. The card looked completely settled while nothing had happened.
//
// The fix is not a special case, it is refusing to coalesce: unset is `null`,
// and `null` is not adapter 0. Every reading of the applied value goes through
// appliedAdapter() so a future `?? 0` cannot quietly reintroduce this.
//
// ★ The choice is now the radio's ADDRESS, not its hci number — the numbers
// move between boots (server/classes/host/Bluetooth.js, findAdapter). A number left
// in config.json from before is rewritten as the address by the server's first
// health check; until then it reads here as nothing applied.
// ============================================================================

/**
 * The address of the adapter actually applied, or null if none ever was.
 *
 * ⚠ NEVER default this to the first adapter. That is the whole bug — see the
 * file header. A missing key, an explicit null, and anything that is not an
 * address all mean "nothing has been applied".
 */
export function appliedAdapter(Config) {
    const raw = Config?.bluetooth_adapter;
    return typeof raw === 'string' && raw ? raw.toUpperCase() : null;
}

/**
 * Is the drafted selection something the user could apply?
 *
 * True when nothing has been applied yet (so a fresh install can always apply
 * its only adapter) or when the draft differs from what is applied.
 */
export function isAdapterDirty(selected, applied) {
    if (!selected)                   return false;   // nothing selected yet
    if (applied === null)            return true;    // never applied → always offerable
    return selected !== applied;
}

/**
 * Has the choice been CHANGED — the card's "Restart required" badge?
 *
 * ⚠ Not isAdapterDirty: before anything is applied the page preselects a radio
 * so that Apply can be pressed, and a new server then said a restart was owed
 * for a choice nobody had made.
 */
export function isAdapterChanged(selected, applied) {
    return applied !== null && isAdapterDirty(selected, applied);
}

/**
 * Should this row be marked as the one currently in force?
 *
 * Only ever true once something has actually been applied — an unapplied card
 * must not decorate any row as active, which is precisely the false reassurance
 * the old `?? 0` produced.
 */
export function isAdapterActive(address, applied) {
    return applied !== null && address === applied;
}
