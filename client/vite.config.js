// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { NAME as BRAND } from '../shared/Brand.js';
import { webManifest, THEME_COLOR } from '../shared/Manifest.js';

// index.html is static — it cannot import shared/Brand.js the way a component
// can, and the <title> is the first branded thing a user sees (tab, bookmark,
// PWA install name). Substituting a token at build time keeps it on the same
// single source as the rest of the UI instead of drifting on the next rename.
//
// The web app manifest is NOT built here: it carries the server's name, which
// only the running server knows, so PwaServer builds it per request from
// shared/Manifest.js. The Vite dev server, which has no name, answers the
// same path with the brand alone. THEME_COLOR feeds both the manifest and
// index.html's theme-color meta, so the browser bar and the installed app's
// title bar cannot disagree.
const MANIFEST_FILE = 'manifest.webmanifest';

// The version this bundle was built as, so a page left open across an update
// can tell it is running another version's code and reload
// (src/utils/chunkRecovery.js reloadIfServerUpdated). client/package.json is
// bumped with the server's at every release (docs/release-process.md).
const APP_VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

const brandHtml = {
    name: 'brand-html',
    transformIndexHtml: (html) => html
        .replaceAll('%BRAND%', BRAND)
        .replaceAll('%THEME_COLOR%', THEME_COLOR),
    configureServer(server) {
        server.middlewares.use(`/${MANIFEST_FILE}`, (req, res) => {
            res.setHeader('Content-Type', 'application/manifest+json');
            res.end(JSON.stringify(webManifest(null)));
        });
    },
};

export default defineConfig({
    plugins: [react(), brandHtml],
    define: {
        __APP_VERSION__: JSON.stringify(APP_VERSION),
    },
    build: {
        rolldownOptions: {
            output: {
                // Route pages stay code-split via React.lazy in App.jsx (each
                // gets its own chunk).
                codeSplitting: {
                    groups: [
                        // Keep the React runtime in its own long-lived vendor
                        // chunk; jsqr (~140 KB) is deliberately left out of vendor
                        // so it stays bundled inside the lazy commissioning modal
                        // — its only consumer — rather than loading at startup.
                        {
                            name: id => (id.includes('/node_modules/') && !id.includes('/jsqr/')) ? 'vendor' : null,
                            priority: 2,
                        },

                        // Left alone, the bundler hoists every module shared by 2+
                        // lazy pages into its own chunk: ~90 files under 10 KB,
                        // and a first visit to one page fetched a waterfall of up
                        // to 36 of them, which read as choppy. All app code used
                        // by two or more pages goes into ONE chunk instead, so a
                        // page's first visit is one file (measured 2026-11-29:
                        // startup 4 files, ~290 KB gzip). The pages themselves
                        // stay their own lazy chunks.
                        // ★★ ONE chunk, never grouped by which pages use it
                        // (entriesAware). Split that way, two shared chunks
                        // imported each other, one read the other's exports before
                        // they existed, and the app was a BLANK PAGE — from a
                        // green build. A single group cannot cycle: whatever a
                        // shared module imports is at least as shared, so it lands
                        // in the same chunk.
                        // ⚠ Rollup's experimentalMinChunkSize did this before
                        // Vite 8; Rolldown rejects that key with only a warning.
                        {
                            name: 'shared',
                            test: id => !id.includes('/node_modules/'),
                            minShareCount: 2,
                            priority: 1,
                        },
                    ],
                },
            },
        },
    },
    server: {
        host: true,
    },
});