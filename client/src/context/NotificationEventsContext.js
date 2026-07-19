// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// NotificationEventsContext.js
// ============================================================================
// Pub/sub channel for NOTIFICATION_POSTED / NOTIFICATION_ACKED events. App.jsx
// owns the WebSocket and fans every notification event to all subscribers; the
// home-page inbox card registers via useSubscribeNotificationEvents(refreshFn)
// so it reloads live as notifications arrive or are acked (on any device).
//
// Mirrors TimerEventsContext — see it for the rationale.
// ============================================================================

import { createContext, useContext, useEffect, useRef } from 'react';

export const NotificationEventsContext = createContext(() => () => {});

export function useNotificationEvents() {
    return useContext(NotificationEventsContext);
}

// Subscribe for the lifetime of the component; latest fn captured in a ref so
// the subscription stays stable across re-renders.
export function useSubscribeNotificationEvents(fn) {
    const subscribe = useNotificationEvents();
    const fnRef     = useRef(fn);
    fnRef.current   = fn;

    useEffect(() => {
        return subscribe(() => fnRef.current?.());
    }, [subscribe]);
}
