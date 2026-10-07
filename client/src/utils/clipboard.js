// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// clipboard.js — copy text, including over plain HTTP
// ============================================================================
// ★ THE ONE WAY THIS APP COPIES. navigator.clipboard exists only in a secure
// context (HTTPS or localhost), and a home server is routinely opened by its
// LAN address over plain HTTP — where `navigator.clipboard` is undefined and a
// Copy button that calls it does nothing at all, silently. That shipped in
// three places (the setup-command box, the crash screen, the severity colours)
// and was found on a remote Pi where the command being copied was the fix.
//
// So: the Clipboard API where the browser offers it, else the older
// select-and-copy, which every browser still honours from a click. Returns
// whether the text reached the clipboard, so a caller can tell the person to
// select it by hand instead of claiming success.
// ============================================================================

export async function copyText(text) {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch { /* refused — try the older way */ }
    }
    const Area = document.createElement('textarea');
    Area.value = text;
    Area.setAttribute('readonly', '');
    Area.style.position = 'fixed';
    Area.style.opacity  = '0';
    document.body.appendChild(Area);
    Area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(Area);
    return ok;
}
