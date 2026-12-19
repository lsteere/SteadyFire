// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useCardStatus.js
// ============================================================================
// What a card about one job on the server shows (Backup, Operating System
// Updates, Server Update): its status, asked for while the card is in use, and
// again every `poll_ms` while `poll(status)` says something is moving.
//
// ★ ASKED AGAIN EACH TIME THE SERVER COMES BACK. A card used to ask once when it
// opened; a request lost to a short restart left "Connection closed" on it for
// good, with nothing to ask again (prd, 2026-12-19).
//
// ★ A LOST CONNECTION IS NOT THE CARD'S ERROR. The app's own notice says that,
// and the reconnect asks again.
//
// Returns { status, loadStatus, loadError }: the last answer (null until the
// first), a function that asks now, and the server's refusal of the last ask.
// What an action on the card was refused is the card's own to keep, so an
// answered status does not wipe it.
// ============================================================================

import { useState, useEffect, useCallback } from 'react';
import { useConnection }  from '../context/ConnectionContext.js';
import { connectionLost } from './useWebSocket.js';

export function useCardStatus(send, command, { on, poll, poll_ms }) {
    const online = useConnection()?.status === 'online';
    const [status,    setStatus]    = useState(null);
    const [loadError, setLoadError] = useState(null);

    const loadStatus = useCallback(() =>
        send(command)
            .then(Status_ => { setStatus(Status_); setLoadError(null); })
            .catch(e => { if (!connectionLost(e)) setLoadError(e); }),
        [send, command]);

    useEffect(() => { if (on && online) loadStatus(); }, [on, online, loadStatus]);

    const polling = on && online && !!status && !!poll(status);
    useEffect(() => {
        if (!polling) return;
        const id = setInterval(loadStatus, poll_ms);
        return () => clearInterval(id);
    }, [polling, poll_ms, loadStatus]);

    return { status, loadStatus, loadError };
}
