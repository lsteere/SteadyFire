// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ConnectionContext.js
// ============================================================================
// How the app is telling the person about its connection to the server: the
// full banner or the header pill. The value is useConnectionNotice's (see
// parts/bannerConnection.jsx), which owns the rule; this only carries it to the
// header every page draws.
//
// Usage:
//   Provider — wrap App's render with <ConnectionContext.Provider value={...}>
//   Consumer — call useConnection() inside any component

import { createContext, useContext } from 'react';

export const ConnectionContext = createContext(null);

export function useConnection() {
    return useContext(ConnectionContext);
}
