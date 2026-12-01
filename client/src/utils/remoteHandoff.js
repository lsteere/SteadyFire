// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// remoteHandoff.js — signed in at home → the server's remote address, signed in
// ============================================================================
// design/Remote_Access_Design.md §4.4. Both halves of the trip:
//   openRemote(send)    — on the home address: ask for a one-time link, go there
//   takeHandoffToken()  — on the remote address: read the token, then remove it
//   isRemoteOrigin(url) — is this page already the remote address?
//
// ★ The token travels in the URL FRAGMENT, which no request carries, and is
// removed from the address bar before anything else runs, so it never lands
// in history, a bookmark or a shared link.
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';

const _PREFIX = '#handoff=';

export async function openRemote(send) {
    const { url } = await send(COMMANDS.SESSION_HANDOFF);
    window.location.assign(url);
}

// The token this page was opened with, or null. Removes it from the URL.
export function takeHandoffToken() {
    const hash = window.location.hash ?? '';
    if (!hash.startsWith(_PREFIX)) return null;
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    try { return decodeURIComponent(hash.slice(_PREFIX.length)) || null; }
    catch { return null; }
}

export function isRemoteOrigin(remote_url) {
    if (!remote_url) return false;
    try { return new URL(remote_url).origin === window.location.origin; }
    catch { return false; }
}
