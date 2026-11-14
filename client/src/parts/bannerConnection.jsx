// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// bannerConnection.jsx
// ============================================================================
// How the app says it has lost (or is still finding) the server.
//
//   connecting         → "Connecting to server" + spinner
//   no-network         → no network connection (can't reach anything)
//   server-unreachable → network is up but the server isn't answering
//
// The status enum is produced by useWebSocket's onStatus callback.
//
// ★★ SAID ONCE PER OUTAGE, THEN A PILL. The full sentence shows when the
// outage is first known, for ANNOUNCE_MS or until tapped, and then shrinks to a
// pill in the header that stays until the socket reopens; tapping the pill
// shows the sentence again. It used to stay full-size for the whole outage —
// fixed over the top of the page, with no way to put it away — which on a page
// that works offline (the Organizer, Home's Coming Up) was an error message
// covering a page with nothing wrong on it. An outage ends only at 'online', so
// a reconnect attempt inside one ('connecting' after the app returns to the
// foreground) does not announce it again.
//
// ★★ AND WHAT IS ON SCREEN IS THEN THE LAST KNOWN STATE, SAID BY ITS LOOK.
// From the moment the outage is announced until the socket reopens, the hook
// marks the document `data-stale`: index.css dims the live-state surfaces —
// every service image and control (they all sit in .artwork, ServiceArtwork's
// wrapper), the card toggle, the tile bar — and the device page's controls.
// Surfaces that are nothing BUT live (Current Issues, Active Timers, the System
// Monitor, the Network map) show NeedsServer's sentence instead of old data,
// and a header Save is disabled. ⚠ It must never borrow a device's OFFLINE
// look (the cold image, "State Unknown"): a phone out of signal would then
// paint every device in the house as down at once.
//
// Mount ConnectionNotice ONCE, at app level — .connection-notice pins itself
// above the page layer (see index.css), so the single instance shows over
// whatever page, modal or sheet is on top. ConnectionPill lives in the header
// (parts/header.jsx), which every page draws.

import { useState, useEffect, useRef, useCallback } from 'react';
import { useT }          from '../context/I18nContext.jsx';
import { useConnection } from '../context/ConnectionContext.js';
import { UnsyncedIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';

const ANNOUNCE_MS = 6000;   // how long the full sentence shows before it becomes the pill

const _isFailure = (status) => status === 'no-network' || status === 'server-unreachable';

/**
 * The rule for which of the two shows. App calls it once and provides the
 * result through ConnectionContext.
 *
 * @param {string} status  useWebSocket's connection status
 * @returns {{ status, banner: boolean, pill: boolean, stale: boolean, expand: Function, collapse: Function }}
 */
export function useConnectionNotice(status) {
    // Whether this outage's failure has been announced. Reset only at 'online'.
    const [announced, setAnnounced] = useState(false);
    const [expanded,  setExpanded]  = useState(false);
    const _timerRef = useRef(null);

    const collapse = useCallback(() => {
        clearTimeout(_timerRef.current);
        _timerRef.current = null;
        setExpanded(false);
    }, []);

    const expand = useCallback(() => {
        clearTimeout(_timerRef.current);
        setExpanded(true);
        _timerRef.current = setTimeout(() => {
            _timerRef.current = null;
            setExpanded(false);
        }, ANNOUNCE_MS);
    }, []);

    useEffect(() => {
        if (status === 'online') { setAnnounced(false); collapse(); return; }
        if (_isFailure(status) && !announced) { setAnnounced(true); expand(); }
    }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => () => clearTimeout(_timerRef.current), []);

    const down   = !!status && status !== 'online';
    const stale  = down && announced;
    useEffect(() => {
        document.documentElement.toggleAttribute('data-stale', stale);
    }, [stale]);

    // Before the first verdict (a cold start, the first drop) "Connecting" is
    // the whole story and shows in full; inside an announced outage it is one
    // more retry, and the pill already says so.
    const banner = down && (expanded || (status === 'connecting' && !announced));
    return { status, banner, pill: down && !banner, stale, expand, collapse };
}

function _message(t, status) {
    if (status === 'connecting') return t('conn.connecting');
    // 'no-network' is only reported when the device has zero connectivity.
    // 'server-unreachable' means the device has a network but can't reach the
    // server — which is indistinguishable from the server being down.
    return status === 'no-network' ? t('conn.no_network') : t('conn.unreachable');
}

export default function ConnectionNotice() {
    const Connection_ = useConnection();
    const { t } = useT();
    if (!Connection_?.banner) return null;
    const { status, collapse } = Connection_;

    if (status === 'connecting') {
        return (
            <div className="connection-notice" role="status" onClick={collapse}>
                <span>{_message(t, status)}</span>
                <div className="connection-spinner" />
            </div>
        );
    }

    return (
        <div className="connection-notice connection-notice--error" role="status" onClick={collapse}>
            <span>{_message(t, status)}</span>
        </div>
    );
}

/** The header's half: the outage, kept small. Tap to read the full sentence. */
export function ConnectionPill() {
    const Connection_ = useConnection();
    const { t } = useT();
    if (!Connection_?.pill) return null;
    const message = _message(t, Connection_.status);
    return (
        <button type="button" className="badge-warning row gap-xs" onClick={Connection_.expand}
                title={message} aria-label={message}>
            <UnsyncedIcon size={ICON_SIZE_SM} />
            <span>{t('conn.offline')}</span>
        </button>
    );
}

/** In place of a live-only list while the server can't be reached: one card row. */
export function NeedsServer() {
    const { t } = useT();
    return <div className="drawer-item dim">{t('conn.needs_server')}</div>;
}
