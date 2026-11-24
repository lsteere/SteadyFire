// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';
import ErrorBoundary from './parts/errorBoundary.jsx';
import { I18nProvider } from './context/I18nContext.jsx';
import { applyIconSizeVars } from './utils/Icons.jsx';
import { applyStoredOverrides as applySeverityColors } from './utils/severityColors.js';
import { installChunkRecovery } from './utils/chunkRecovery.js';
import { installCrashListeners } from './utils/crashReports.js';
import { applyServerTitle } from './utils/serverTitle.js';

// A chunk request that 404s because this tab outlived a rebuild is recoverable
// by reloading — see chunkRecovery.js. Installed first so it covers a preload
// failure during the very first render, not just later navigations.
installChunkRecovery();

// An error React never sees — an event handler, a promise nobody caught — is
// queued for the server's log like a crash. See crashReports.js.
installCrashListeners();

// Mirror the icon-size constants (Icons.jsx) into CSS custom properties before
// first paint, so CSS-sized icons and JS `size`-prop icons share one source of
// truth and can't drift.
applyIconSizeVars();

// Re-apply any severity-color trial from the developer picker. Here rather
// than in an effect so it lands before first paint (no flash of the shipped
// ramp) and applies app-wide 
applySeverityColors();

// The tab names the server, as the phone's icon label does. See serverTitle.js.
applyServerTitle();

// I18nProvider wraps everything (including the login screen, which renders
// before App's other providers) so useT() is available app-wide.
// ErrorBoundary sits INSIDE I18nProvider so the crash screen can be translated,
// and wraps App so a render error anywhere below shows a readable message
// instead of unmounting the tree to a black screen with a dead back button.
createRoot(document.getElementById('root')).render(
    <I18nProvider>
        <ErrorBoundary>
            <App />
        </ErrorBoundary>
    </I18nProvider>
);

// Register the app-shell service worker for offline support and faster loads.
// Only in a production build AND a secure context: `serviceWorker` is absent
// over plain HTTP (non-localhost), so LAN-HTTP users skip it silently and keep
// today's exact behaviour. Gating on PROD keeps the SW from caching dev assets
// when running Vite on localhost.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
}
