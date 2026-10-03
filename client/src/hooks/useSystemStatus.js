// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useSystemStatus.js
// ============================================================================
// THE System Monitor ticker: SYSTEM_STATUS every 12s while `on`, the latest
// response returned whole (null until the first answer). Home and the System Monitor page
// each call it once and hand the pieces down, so one page never polls twice —
// the strip does NOT poll for itself. It used to, whenever its rows arrived
// null, which is how a Home restored under another page started a second loop.
//
// ★ A failed poll keeps the last answer: a transient failure is not a state.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';

const POLL_MS = 12000;

export function useSystemStatus(send, on) {
    const [status, setStatus] = useState(null);

    useEffect(() => {
        if (!on) return;
        let alive = true;
        const fetchStatus = () => {
            send(COMMANDS.SYSTEM_STATUS)
                .then(res => { if (alive) setStatus(res); })
                .catch(() => { /* keep last-known on a transient failure */ });
        };
        fetchStatus();
        const id = setInterval(fetchStatus, POLL_MS);
        return () => { alive = false; clearInterval(id); };
    }, [send, on]);

    return status;
}
