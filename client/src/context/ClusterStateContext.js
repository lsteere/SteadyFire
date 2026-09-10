// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ClusterStateContext.js
// ============================================================================
// Pub/sub channel for CLUSTER_STATE_CHANGE — the live attribute value behind
// every hero image, card reading and control on screen. App.jsx owns the
// WebSocket and fans each change to ALL subscribers; a page that keeps its own
// copy of a device registers via useSubscribeClusterState(patchFn).
//
// ★★ A SET, NOT A SLOT, BECAUSE EVERY PAGE STAYS MOUNTED. NavViewport keeps
// each nav-stack pane alive behind the active one, so two device pages (or a
// container page under a service page) are routinely mounted at once. These
// used to be three named refs in App.jsx that each page assigned DURING RENDER
// — one slot per ref, last writer wins — so a covered pane's 1-second timer
// tick re-rendered it and quietly stole the channel from the page the user was
// looking at. The visible page then sat on a stale value until it was reopened:
// a contact sensor's hero kept showing Open after the door closed. Nothing
// logged, because from the ref's point of view the patch was delivered.
//
// Mirrors TimerEventsContext — see it for the rationale it names, which is the
// same one: a single named ref silently skips every consumer but one.
// ============================================================================

import { createContext, useContext, useEffect, useRef } from 'react';

export const ClusterStateContext = createContext(() => () => {});

export function useClusterState() {
    return useContext(ClusterStateContext);
}

// Subscribe for the lifetime of the component. The fn receives the fan-out's
// arguments — (data, parsed) — and the latest closure is captured in a ref so
// the subscription itself stays stable across re-renders.
export function useSubscribeClusterState(fn) {
    const subscribe = useClusterState();
    const fnRef     = useRef(fn);
    fnRef.current   = fn;

    useEffect(() => {
        return subscribe((...args) => fnRef.current?.(...args));
    }, [subscribe]);
}
