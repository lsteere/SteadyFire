// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// EntryAccess.js — who may see an Organizer entry
// ============================================================================
// ★★ A PRIVACY RULE, so it is written once. The server decides with it what it
// sends and what it lets a person change; the client asks it again of the
// entries it holds offline.
// ============================================================================

/**
 * Is this entry the person's own, or shared with them ('all', or a list of
 * user ids that names them)?
 */
export function canSeeEntry(entry, user_id) {
    if (entry.owner_user_id === user_id)   return true;
    if (entry.shared_with === 'all')       return true;
    if (Array.isArray(entry.shared_with))  return entry.shared_with.includes(user_id);
    return false;
}
