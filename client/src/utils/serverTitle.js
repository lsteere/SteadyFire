// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// serverTitle.js — the tab's title names the server, as the icon's label does
// ============================================================================
// index.html's <title> is the brand, fixed at build time. The server name lives
// on the server, and the server already puts it in the manifest
// (shared/Manifest.js), so the title is read from there: ONE source for what
// the phone writes under the icon and what the tab says, and it needs no
// session, so the sign-in page is named too.
//
// A rename reaches an open tab on its next load. A failed fetch leaves the
// brand, which is what every server was called before servers had names.
// ============================================================================

export function applyServerTitle() {
    const href = document.querySelector('link[rel="manifest"]')?.href;
    if (!href) return;
    fetch(href)
        .then(res => (res.ok ? res.json() : null))
        .then(Manifest_ => {
            if (typeof Manifest_?.name === 'string' && Manifest_.name) document.title = Manifest_.name;
        })
        .catch(() => {});
}
