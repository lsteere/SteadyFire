// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// config.js
// ============================================================================
// Edit this file to configure the UI without touching application code.
//
// wsPort is used ONLY in Vite dev (npm run dev), where the app is served from
// a different origin than the server. In a production build the client connects
// to the same origin it was served from, so the server's pwaPort is the single
// source of truth and changing it needs no rebuild.

const CONFIG = {
    wsPort: 8080,
};

export default CONFIG;
