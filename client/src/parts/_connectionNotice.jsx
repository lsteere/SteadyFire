// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _connectionNotice.jsx
// ============================================================================
// Status block shown under the header while the app is establishing (or has
// lost) its connection to the server. Renders nothing once online.
//
//   connecting         → "Connecting to server" + spinner
//   no-network         → no network connection (can't reach anything)
//   server-unreachable → network is up but the server isn't answering
//
// The status enum is produced by useWebSocket's onStatus callback.
//
// Mount this ONCE, at app level — .connection-notice pins itself above the page
// layer (see index.css), so the single instance shows over whatever page, modal
// or sheet is on top. Pages must not render their own: three config pages used
// to, back when the app-level banner was in flow and therefore buried under
// every pushed page, and a second copy now just double-draws the same message.

import { useT } from '../context/I18nContext.jsx';

export default function ConnectionNotice({ status }) {
    const { t } = useT();
    if (!status || status === 'online') return null;

    if (status === 'connecting') {
        return (
            <div className="connection-notice">
                <span>{t('conn.connecting')}</span>
                <div className="connection-spinner" />
            </div>
        );
    }

    // 'no-network' is only reported when the device has zero connectivity.
    // 'server-unreachable' means the device has a network but can't reach the
    // (LAN-only) server — which is indistinguishable from the server being
    // down, so the message names both likely causes.
    const message = status === 'no-network'
        ? t('conn.no_network')
        : t('conn.unreachable');

    return (
        <div className="connection-notice connection-notice--error">
            <span>{message}</span>
        </div>
    );
}
