// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// EventChannels.js — server events, to every component that follows them
// ============================================================================
// App.jsx owns the WebSocket. Each channel fans its events to ALL subscribers,
// so a component that wants them calls the channel's hook and stops worrying
// about plumbing:
//
//   useSubscribeClusterState(patchFn)      — CLUSTER_STATE_CHANGE, the live
//                                            value behind every image, reading
//                                            and control: (data, parsed)
//   useSubscribeTimerEvents(refreshFn)     — any timer, reminder or hold event
//   useSubscribeOrganizerEvents(fn)        — ORGANIZER_CHANGED: ({ owner_user_id, choices })
//   useSubscribeNotificationEvents(fn)     — a notification posted or acked
//
// ★★ A SET, NOT A SLOT, BECAUSE EVERY PAGE STAYS MOUNTED. NavViewport keeps
// each nav-stack pane alive behind the active one, so two device pages (or a
// container page under a service page) are routinely mounted at once. These
// used to be named refs in App.jsx that each page assigned DURING RENDER — one
// slot per ref, last writer wins — so a covered pane's 1-second timer tick
// re-rendered it and quietly stole the channel from the page the user was
// looking at. The visible page then sat on a stale value until it was reopened:
// a contact sensor's hero kept showing Open after the door closed. Nothing
// logged, because from the ref's point of view the patch was delivered.
// ============================================================================

import { createContext, useContext, useEffect, useRef, useState } from 'react';

function _channel() {
    // Without a provider, subscribing does nothing.
    const Context = createContext(() => () => {});

    // Subscribes for the lifetime of the component. The latest fn is kept in a
    // ref, so the subscription stays put when a render passes a new closure.
    function useSubscribe(fn) {
        const subscribe = useContext(Context);
        const fnRef     = useRef(fn);
        fnRef.current   = fn;

        useEffect(() => subscribe((...args) => fnRef.current?.(...args)), [subscribe]);
    }

    return { Context, useSubscribe };
}

const _ClusterState = _channel();
export const ClusterStateContext = _ClusterState.Context;
export const useSubscribeClusterState = _ClusterState.useSubscribe;

const _TimerEvents = _channel();
export const TimerEventsContext = _TimerEvents.Context;
export const useSubscribeTimerEvents = _TimerEvents.useSubscribe;

const _OrganizerEvents = _channel();
export const OrganizerEventsContext = _OrganizerEvents.Context;
export const useSubscribeOrganizerEvents = _OrganizerEvents.useSubscribe;

const _NotificationEvents = _channel();
export const NotificationEventsContext = _NotificationEvents.Context;
export const useSubscribeNotificationEvents = _NotificationEvents.useSubscribe;

/**
 * App's end of a channel: `subscribe` is the provider's value, `emit(...args)`
 * calls every subscriber. Both stay the same for the life of the component.
 */
export function useEmitter() {
    const [Emitter] = useState(() => {
        const Listeners_ = new Set();
        return {
            subscribe(fn) {
                Listeners_.add(fn);
                return () => { Listeners_.delete(fn); };
            },
            emit(...args) {
                Listeners_.forEach(fn => {
                    try { fn(...args); } catch { /* listener errors must not abort fan-out */ }
                });
            },
        };
    });
    return Emitter;
}
