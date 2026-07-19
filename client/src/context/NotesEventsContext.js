// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// NotesEventsContext.js
// ============================================================================
// Pub/sub channel for CHAT_MESSAGE events (a new AI-conversation message).
// App.jsx owns the WebSocket and fans each event (with its data payload) to all
// subscribers; the NotesChat registers via useSubscribeNotesEvents(fn) to append
// messages live. fn receives the event data, e.g. { owner_user_id, message }.
//
// Mirrors TimerEventsContext — same pattern, separate channel.

import { createContext, useContext, useEffect, useRef } from 'react';

// Default no-op: returns an unsubscribe that also no-ops.
export const NotesEventsContext = createContext(() => () => {});

export function useNotesEvents() {
    return useContext(NotesEventsContext);
}

// High-level helper: subscribe for the lifetime of the component. Captures the
// latest fn in a ref so the subscription stays stable across re-renders. The fn
// receives whatever the fan-out passes (the event data payload).
export function useSubscribeNotesEvents(fn) {
    const subscribe = useNotesEvents();
    const fnRef     = useRef(fn);
    fnRef.current   = fn;

    useEffect(() => {
        return subscribe((...args) => fnRef.current?.(...args));
    }, [subscribe]);
}
