// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// UserContext.js
// ============================================================================
// Provides user account data and settings to any component in the tree.
//
// Value shape:
//   user             — full user row (user_id, display_name, settings, …)
//   settings         — convenience alias for user.settings (or {} before load)
//   updateSetting    — updateSetting(key, value) — sends USER_UPDATE, updates
//                      context optimistically on call, confirms on success
//
// Usage:
//   Provider — wrap App's render with <UserContext.Provider value={userValue}>
//   Consumer — call useUser() inside any component

import { createContext, useContext } from 'react';

export const UserContext = createContext(null);

export function useUser() {
    return useContext(UserContext);
}
