// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CREDENTIAL — what makes an access code valid
// ============================================================================
// ONE definition of a valid code, shared by the editor and the handler, so the
// card can refuse a bad PIN before the round trip and the server can refuse the
// same one for the same stated reason. A second copy would drift, and the
// copy that drifted would be the one a person actually saw.
//
// The RULES are not stated here — they are read from the lock (MinPINCodeLength
// / MaxPINCodeLength) and passed in. Nothing in this file knows what a lock
// is, or that four to eight digits is usual.

// A PIN is digits only. Not a style choice: the credential travels as an octet
// string and a lock's keypad has no other keys to press, so anything else is a
// code that can be stored and never entered.
const _DIGITS = /^[0-9]+$/;

/**
 * Why this PIN cannot be used, or null when it can.
 *
 * @param {string} pin      - the code as typed
 * @param {object} limits   - { min_length, max_length } as the device declared them
 * @returns {string|null} a reason in plain words, or null
 */
export function invalidPinReason(pin, limits = {}) {
    const { min_length, max_length } = limits;

    if (typeof pin !== 'string' || pin.length === 0) return 'Enter a code.';
    if (!_DIGITS.test(pin))                          return 'A code can only contain digits.';

    // Absent limits are not assumed. A device that did not declare its bounds
    // gets length-checked by the device itself, which is the authority anyway —
    // inventing a range here would refuse codes the lock would have taken.
    if (min_length != null && pin.length < min_length) {
        return `A code must be at least ${min_length} digits.`;
    }
    if (max_length != null && pin.length > max_length) {
        return `A code can be at most ${max_length} digits.`;
    }
    return null;
}
