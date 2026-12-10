// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Manifest.js — the web app manifest, and the server name it carries
// ============================================================================
// ONE builder for the manifest, read by PwaServer (which serves it, per
// server) and by the Vite dev server (client/vite.config.js), and ONE rule for
// the server name (config.server_name, the Server Name card), read by that
// card, Config.write's refusal and the builder. A phone writes the manifest's
// `short_name` under the home-screen icon and does not let anyone rename it,
// so two servers installed on one phone are told apart by this name or not at
// all.
//
// ★ "Server name", never "house name": remote access already says house_name
// for the relay's address label (RemoteAccess.js, the kdkca9xuys in an
// address) — a different thing, which one word for both would invite mixing
// up (user, 2026-11-23, when the name left the Home Location card).
//
// ★ The manifest is fetched WITHOUT a session, by design of the web (the
// browser asks for it before anyone signs in). The server name is therefore
// shown to anyone who can open the sign-in page — including, through the
// relay, anyone who reads a server's address in the Certificate Transparency
// logs. The card says so; a family name here would undo D16's random names.
//
// ★ Read back by ANOTHER server, too (manifestServerName): the Thread card
// names a border router by the server it runs on, asked of the address that
// announced it. The builder and that reader are kept side by side here so a
// change to one is seen beside the other.
// ============================================================================

import { NAME as BRAND } from './Brand.js';

// Where every server serves it.
export const MANIFEST_PATH = '/manifest.webmanifest';

export const THEME_COLOR      = '#1e1e1e';    // --surface (palette gray-900)
export const BACKGROUND_COLOR = '#121212';    // --bg (palette gray-950): the launch splash

// Long enough for "Lake House" or "Mom's"; a launcher shows about 12 characters
// under an icon and cuts the rest.
export const SERVER_NAME_MAX = 24;

/**
 * The server name as stored and shown: trimmed, or null when there is none.
 * Anything that is not a string reads as none.
 *
 * @param {*} value
 * @returns {?string}
 */
export function serverName(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
}

/**
 * Whether `value` may be saved as the server name: none at all, or a string of
 * at most SERVER_NAME_MAX characters with no control characters.
 *
 * @param {*} value
 * @returns {boolean}
 */
export function isValidServerName(value) {
    if (value == null) return true;
    if (typeof value !== 'string') return false;
    const name = value.trim();
    // eslint-disable-next-line no-control-regex
    return [...name].length <= SERVER_NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name);
}

/**
 * The web app manifest for a server. With no server name it is the brand
 * alone, as every server's was before servers had names.
 *
 * ★ The server's name comes FIRST in `name`: a tab title or an app switcher
 * cuts the end of a long name, and that is the part that tells two apart.
 *
 * @param {?string} server_name
 * @returns {object}
 */
export function webManifest(server_name) {
    const named = serverName(server_name);
    return {
        id:               '/',
        name:             named ? `${named} · ${BRAND}` : BRAND,
        short_name:       named ?? BRAND,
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

/**
 * The server name another server's manifest carries, or null: null for a
 * server with no name set (its manifest names only the brand), and for
 * anything that is not one of ours. Display only, and only what that server
 * says of itself.
 *
 * @param {*} Manifest_ - the parsed manifest
 * @returns {string|null}
 */
export function manifestServerName(Manifest_) {
    const named = serverName(Manifest_?.short_name);
    if (!named || named === BRAND || Manifest_.name !== `${named} · ${BRAND}`) return null;
    return isValidServerName(named) ? named : null;
}
