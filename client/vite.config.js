import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// import fs from 'fs';

export default defineConfig({
    plugins: [react()],
    build: {
        rollupOptions: {
            output: {
                // Keep the React runtime in its own chunk — it rarely changes,
                // so the browser (and offline service worker) caches it across
                // app updates. Route pages are code-split via React.lazy in
                // App.jsx and get their own chunks automatically.
                manualChunks: {
                    vendor: ['react', 'react-dom'],
                },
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