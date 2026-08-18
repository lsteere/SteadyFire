// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { NAME as BRAND } from '../shared/Brand.js';
// import fs from 'fs';

// index.html is static — it cannot import shared/Brand.js the way a component
// can, and the <title> is the first branded thing a user sees (tab, bookmark,
// PWA install name). Substituting a token at build time keeps it on the same
// single source as the rest of the UI instead of drifting on the next rename.
const brandHtml = {
    name: 'brand-html',
    transformIndexHtml: (html) => html.replaceAll('%BRAND%', BRAND),
};

export default defineConfig({
    plugins: [react(), brandHtml],
    build: {
        rollupOptions: {
            output: {
                // Route pages stay code-split via React.lazy in App.jsx (each
                // gets its own chunk). Keep the React runtime in its own
                // long-lived vendor chunk; jsqr (~140 KB) is deliberately left
                // out of vendor so it stays bundled inside the lazy commissioning
                // modal — its only consumer — rather than loading at startup.
                manualChunks(id) {
                    if (id.includes('/node_modules/')) {
                        if (id.includes('/jsqr/')) return;
                        return 'vendor';
                    }
                },

                // Rollup auto-hoists every module shared by 2+ lazy pages into its
                // own chunk, which left ~25 sub-1 KB files. A single navigation
                // then fetched a waterfall of them, which read as choppy. This
                // merges any generated chunk below the threshold into the chunk(s)
                // that import it, collapsing the fragments without pulling
                // single-use page code into one giant eager bundle. Lazy entry
                // chunks (the pages) are never merged, so code-splitting stands.
                experimentalMinChunkSize: 30000,
            },
        },
    },
    server: {
        host: true,
        // https: {
        //     key:  fs.readFileSync('../certs/key.pem'),
        //     cert: fs.readFileSync('../certs/cert.pem'),
        // },
    },
});