// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// helperApp.js — the Android helper app, as this app meets it
// ============================================================================
// design/Bluetooth_Helper_Design.md. The helper lends the phone's Bluetooth to
// one pairing, without signing in: this app asks the server for a pass
// (BLUETOOTH_HELPER_PASS) and opens the helper with it.
//
// ★ A PLAIN LINK, WITH NO FALLBACK ADDRESS (C7). Given one, Firefox opens the
// fallback even where the helper is installed. A browser cannot say whether
// anything opened, so the pairing sheet always says what to do if nothing did.
//
// ★ Whether a person uses it is their own setting (`helper_app`), off until they
// say they have installed it: a page cannot ask the phone.
// ============================================================================

import { HELPER_WORDS } from '../../../shared/Shared.js';

const _SCHEME = 'steadyfire-helper';

/** Only Android has a helper. */
export function isAndroid() {
    return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent ?? '');
}

/** The link that opens the helper. It carries no code: the pass stands for it. */
export function helperLink(pass, server_name) {
    const Query_ = new URLSearchParams({ server: window.location.origin, name: server_name ?? '', pass });
    return `${_SCHEME}://pair?${Query_}`;
}

/** Open the helper. Best straight from a tap: a browser may ignore one that is not. */
export function openHelperLink(link) {
    window.location.href = link;
}

/** How to install it, from this server, in the person's language. */
export function openHelperInstall(lang) {
    window.open(`/helper/${lang === 'es' ? 'es' : 'en'}.html`, '_blank', 'noopener');
}

/** What the helper shows, in the person's language: the server has none of its own (C3). */
export function helperWords(t) {
    return Object.fromEntries(Object.values(HELPER_WORDS).map(key =>
        [key, { title: t(`helper.${key}_title`), text: t(`helper.${key}_text`) }]));
}
