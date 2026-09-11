// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// userIdentity.js
// ============================================================================
// Residue of the email-based client identity, kept for the sign-out path.
//
// The client is identified by `auto_token` now, not by a stored email, so
// nothing in this build writes or reads `user_email` any more. What remains is
// CLEANUP, and it is not dead: an older build did write that key, so a browser
// carrying one from before the token migration still has it to clear. Sign-out
// must leave nothing behind that a later build could mistake for a session —
// same reason the LEGACY_KEY line below still drops the older UUID.
//
// getStoredEmail() and storeEmail() went with the migration and are gone; if
// email identity ever comes back it comes back with its own reader and writer.

import { loadString, removeKey } from './localPrefs.js';

const EMAIL_KEY   = 'user_email';
const LEGACY_KEY  = 'user_id';

// One-time migration: clear the old UUID key if a user_email isn't present yet.
// Runs at IMPORT time, so it must go through localPrefs' guarded reads: a throw
// here would stop the app before React mounts — a blank page, not a crash screen.
if (!loadString(EMAIL_KEY) && loadString(LEGACY_KEY)) {
    removeKey(LEGACY_KEY);
}

/**
 * Clear the stored email (sign out).
 */
export function clearEmail() {
    removeKey(EMAIL_KEY);
}
