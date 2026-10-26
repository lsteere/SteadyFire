// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// config.js
// ============================================================================
// Edit this file to configure the UI without touching application code.
//
// wsPort is used ONLY in Vite dev (npm run dev), where the app is served from
// a different origin than the server: it must match the server's pwaPort, the
// one socket there is. In a production build the client connects to the same
// origin it was served from, so pwaPort is the single source of truth and
// changing it needs no rebuild.

const CONFIG = {
    wsPort: 8443,
};

export default CONFIG;
