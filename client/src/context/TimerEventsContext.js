// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// TimerEventsContext.js
// ============================================================================
// Pub/sub channel for TIMER_UPDATED / TIMER_FIRED / TIMER_CANCELLED events.
// App.jsx owns the WebSocket and fans every timer event to all subscribers;
// any component that needs to react to timer activity registers via
// `useSubscribeTimerEvents(refreshFn)` and stops worrying about plumbing.
//
// Usage:
//   Provider — wrap App's render with <TimerEventsContext.Provider value={subscribe}>
//   Consumer — call useSubscribeTimerEvents(refreshFn) inside any component
//
// Centralised because the previous pattern (one named ref per consumer page)
// silently skipped any consumer that wasn't pre-registered in App.jsx.

import { createContext, useContext, useEffect, useRef } from 'react';

// Default no-op: returns an unsubscribe that also no-ops. Lets components
// mount without a provider during isolated tests/storybooks.
export const TimerEventsContext = createContext(() => () => {});

export function useTimerEvents() {
    return useContext(TimerEventsContext);
}

// High-level helper: subscribe for the lifetime of the component.
// Captures the latest fn in a ref so the subscription itself stays stable
// even if the caller passes a fresh closure each render.
export function useSubscribeTimerEvents(fn) {
    const subscribe = useTimerEvents();
    const fnRef     = useRef(fn);
    fnRef.current   = fn;

    useEffect(() => {
        return subscribe(() => fnRef.current?.());
    }, [subscribe]);
}
