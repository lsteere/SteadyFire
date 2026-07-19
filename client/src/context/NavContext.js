// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// NavContext.js
// ============================================================================
// Provides navigation and theme actions to any component in the tree,
// eliminating prop-drilling through every screen just to reach MenuHamburger.
//
// Usage:
//   Provider — wrap App's render with <NavProvider value={...}>
//   Consumer — call useNav() inside any component (e.g. MenuHamburger)

import { createContext, useContext } from 'react';

export const NavContext = createContext(null);

export function useNav() {
    return useContext(NavContext);
}
