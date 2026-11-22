// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Manifest.js — the web app manifest, and the house name it carries
// ============================================================================
// ONE builder for the manifest, read by PwaServer (which serves it, per house)
// and by the Vite dev server (client/vite.config.js), and ONE rule for the
// house name, read by the settings card, Config.write's refusal and the
// builder. A phone writes the manifest's `short_name` under the home-screen
// icon and does not let anyone rename it, so two servers installed on one
// phone are told apart by this name or not at all.
//
// ★ The manifest is fetched WITHOUT a session, by design of the web (the
// browser asks for it before anyone signs in). The house name is therefore
// shown to anyone who can open the sign-in page — including, through the
// relay, anyone who reads a house's address in the Certificate Transparency
// logs. The card says so; a family name here would undo D16's random names.
// ============================================================================

import { NAME as BRAND } from './Brand.js';

export const THEME_COLOR      = '#1e1e1e';    // --surface (palette gray-900)
export const BACKGROUND_COLOR = '#121212';    // --bg (palette gray-950): the launch splash

// Long enough for "Lake House" or "Mom's"; a launcher shows about 12 characters
// under an icon and cuts the rest.
export const HOUSE_NAME_MAX = 24;

/**
 * The house name as stored and shown: trimmed, or null when there is none.
 * Anything that is not a string reads as none.
 *
 * @param {*} value
 * @returns {?string}
 */
export function houseName(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
}

/**
 * Whether `value` may be saved as the house name: none at all, or a string of
 * at most HOUSE_NAME_MAX characters with no control characters.
 *
 * @param {*} value
 * @returns {boolean}
 */
export function isValidHouseName(value) {
    if (value == null) return true;
    if (typeof value !== 'string') return false;
    const name = value.trim();
    // eslint-disable-next-line no-control-regex
    return [...name].length <= HOUSE_NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name);
}

/**
 * The web app manifest for a house. With no house name it is the brand alone,
 * as every server's was before houses had names.
 *
 * ★ The house comes FIRST in `name`: a tab title or an app switcher cuts the
 * end of a long name, and the house is the part that tells two apart.
 *
 * @param {?string} house_name
 * @returns {object}
 */
export function webManifest(house_name) {
    const house = houseName(house_name);
    return {
        id:               '/',
        name:             house ? `${house} · ${BRAND}` : BRAND,
        short_name:       house ?? BRAND,
        start_url:        '/',
        scope:            '/',
        display:          'standalone',
        theme_color:      THEME_COLOR,
        background_color: BACKGROUND_COLOR,
        // Made from public/icons/flame.svg by client/tools/makeIcons.js.
        icons: [
            { src: '/icons/icon-192.png',          sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/icons/icon-512.png',          sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
    };
}
