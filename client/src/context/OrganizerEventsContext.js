// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// OrganizerEventsContext.js
// ============================================================================
// Pub/sub channel for ORGANIZER_CHANGED events (a card changed server-side, e.g.
// the AI created one). App.jsx owns the WebSocket and fans each event (with its
// data payload) to all subscribers; the Organizer page registers via
// useSubscribeOrganizerEvents(fn) to re-sync live. fn receives { owner_user_id }.
//
// Mirrors TimerEventsContext — same pattern, separate channel.

import { createContext, useContext, useEffect, useRef } from 'react';

// Default no-op: returns an unsubscribe that also no-ops.
export const OrganizerEventsContext = createContext(() => () => {});

export function useOrganizerEvents() {
    return useContext(OrganizerEventsContext);
}

// High-level helper: subscribe for the lifetime of the component. Captures the
// latest fn in a ref so the subscription stays stable across re-renders. The fn
// receives whatever the fan-out passes (the event data payload).
export function useSubscribeOrganizerEvents(fn) {
    const subscribe = useOrganizerEvents();
    const fnRef     = useRef(fn);
    fnRef.current   = fn;

    useEffect(() => {
        return subscribe((...args) => fnRef.current?.(...args));
    }, [subscribe]);
}
