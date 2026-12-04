// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// helperApp.js — the Android helper app, as this app meets it
// ============================================================================
// design/Bluetooth_Helper_Design.md. The helper lends the phone's Bluetooth to
// one pairing, without signing in: this app asks the server for a pass
// (BLUETOOTH_HELPER_PASS) and opens the helper with it (parts/sheetHelper.jsx).
//
// ★ A PLAIN LINK, WITH NO FALLBACK ADDRESS (C7). Given one, Firefox opens the
// fallback even where the helper is installed. A browser cannot say whether
// anything opened, so the sheet always says what to do if nothing did.
//
// ★ WHETHER THIS PHONE HAS IT cannot be asked either. This browser remembers,
// for this person, that a visit once connected.
// ============================================================================

import { COMMANDS, HELPER_WORDS, canRun } from '../../../shared/Shared.js';
import { loadFlag, removeKey, saveFlag } from './localPrefs.js';

const _SCHEME = 'steadyfire-helper';

/** Only Android has a helper. */
export function isAndroid() {
    return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent ?? '');
}

/** Could this person use the helper on this phone? */
export function helperPossible(user) {
    return isAndroid() && canRun(user, COMMANDS.BLUETOOTH_HELPER_PASS);
}

const _rememberedKey = (user_id) => `helper_app_${user_id}`;

/** Has it connected from here before, for this person? Then it is used without asking. */
export function helperRemembered(user) {
    return helperPossible(user) && loadFlag(_rememberedKey(user.user_id));
}

export function rememberHelper(user_id) {
    saveFlag(_rememberedKey(user_id), true);
}

export function forgetHelper(user_id) {
    removeKey(_rememberedKey(user_id));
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
    return Object.fromEntries(Object.values(HELPER_WORDS).map(key => [key, t(`helper.${key}`)]));
}
