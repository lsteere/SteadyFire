// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// userIdentity.js
// ============================================================================
// Email-based client-side user identity.
//
// The email is the only identifier stored on the client. The server returns
// the full user row (including user_id) after a USER_GET call with the email.

const EMAIL_KEY   = 'user_email';
const LEGACY_KEY  = 'user_id';

// One-time migration: clear the old UUID key if a user_email isn't present yet.
if (!localStorage.getItem(EMAIL_KEY) && localStorage.getItem(LEGACY_KEY)) {
    localStorage.removeItem(LEGACY_KEY);
}

/**
 * Return the stored email, or null if the user has never logged in on this device.
 *
 * @returns {string|null}
 */
export function getStoredEmail() {
    return localStorage.getItem(EMAIL_KEY);
}

/**
 * Persist the user's email to localStorage.
 *
 * @param {string} email
 */
export function storeEmail(email) {
    localStorage.setItem(EMAIL_KEY, email.trim().toLowerCase());
}

/**
 * Clear the stored email (sign out).
 */
export function clearEmail() {
    localStorage.removeItem(EMAIL_KEY);
}
