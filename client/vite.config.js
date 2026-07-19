// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// import fs from 'fs';

export default defineConfig({
    plugins: [react()],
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