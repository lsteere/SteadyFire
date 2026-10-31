// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useDoubleTap.js
// ============================================================================
// Pointer props that recognise a double tap, for text that is read until it is
// asked to be edited (the Organizer page's to-do items and note bodies). A single
// tap does nothing.
//
// Our own detection, not `dblclick`: mobile browsers do not send that reliably
// for touch. A TAP is a press that lifts close to where it landed — the same
// MOVE_SLOP the hold and the swipe use, so a slide is never mistaken for one. Two
// taps inside _WINDOW_MS and MOVE_SLOP of each other are a double tap, which
// fires on the second release with that event, so the caller can still focus
// inside the user's gesture (iOS raises a keyboard for nothing else).
//
//   const tap = useDoubleTap(e => beginEdit(e), { enabled: !editing });
//   <div {...tap} />

import { useRef, useEffect, useCallback } from 'react';
import { MOVE_SLOP } from './useLongPress.js';

const _WINDOW_MS = 300;   // ms between the two releases

export function useDoubleTap(onDoubleTap, { enabled = true } = {}) {
    const downRef   = useRef(null);   // { x, y } of the press in progress
    const lastRef   = useRef(null);   // { x, y, at } of the previous tap
    const doubleRef = useRef(onDoubleTap);
    doubleRef.current = onDoubleTap;

    // Switched off (the text went into editing): a tap before it pairs with nothing.
    useEffect(() => { if (!enabled) lastRef.current = null; }, [enabled]);

    const onPointerDown = useCallback((e) => {
        if (!enabled || e.isPrimary === false) return;
        downRef.current = { x: e.clientX, y: e.clientY };
        // ★ A press that may be the SECOND tap gives up its mouse events. The
        // browser follows a tap with a compatibility mousedown, and this one
        // carries detail 2 — a double-click, which selects the word under it and
        // raises the Copy / Search menu. It lands after the release has already
        // made the text editable, so the caller's own mousedown guard is off by
        // then. Cancelling the pointerdown is what suppresses compatibility
        // mouse events (Pointer Events spec; Chrome and Firefox both honour it).
        const last = lastRef.current;
        if (last && Date.now() - last.at <= _WINDOW_MS
                 && Math.hypot(e.clientX - last.x, e.clientY - last.y) <= MOVE_SLOP) {
            e.preventDefault();
        }
    }, [enabled]);

    const onPointerUp = useCallback((e) => {
        const down = downRef.current;
        downRef.current = null;
        if (!enabled || !down) return;
        if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > MOVE_SLOP) return;   // a slide

        const now  = Date.now();
        const last = lastRef.current;
        if (last && now - last.at <= _WINDOW_MS
                 && Math.hypot(e.clientX - last.x, e.clientY - last.y) <= MOVE_SLOP) {
            lastRef.current = null;
            doubleRef.current?.(e);
            return;
        }
        lastRef.current = { x: e.clientX, y: e.clientY, at: now };
    }, [enabled]);

    const onPointerCancel = useCallback(() => { downRef.current = null; }, []);

    return { onPointerDown, onPointerUp, onPointerCancel };
}
