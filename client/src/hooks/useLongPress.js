// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useLongPress.js
// ============================================================================
// Returns pointer/touch event props that fire a callback only after the user
// holds down for DURATION ms.  Adds/removes a CSS 'pressing' class on the
// target element so CSS can animate a progress indicator, and on firing swaps
// it for 'held' for HOLD_DONE_MS, so the indicator can show it finished.
//
// Because start() calls preventDefault() on touchstart (to suppress the mobile
// context-menu / text-selection), the browser no longer synthesises a click on
// touch.  Callers that also need a normal tap on the same element can pass an
// optional `onTap` callback, fired on a short release that wasn't a long-press
// or a swipe.

import { useRef, useCallback } from 'react';

const DURATION  = 600; // ms

// px — movement beyond this (straight-line, from the touch-down point) cancels a
// hold. Generous enough to tolerate natural finger wobble over several hundred
// ms; a real scroll/swipe still travels well past it.
//
// Exported because useSwipeRow's arm is the SAME question asked by a different
// gesture — "is this finger holding still, or already travelling?" — and it used
// to answer it with its own tighter number in a different metric (10px
// Manhattan). A 6,5px tremor forfeited the arm there while sailing under the
// limit here, which is most of why the slide felt like it ignored you.
export const MOVE_SLOP = 24;
const GHOST_MS  = 700; // ms — window after a touch during which synthesised mouse events
                       // (the browser's "ghost" mousedown/up) are ignored.

// ms — how long the element wears 'held' once the hold fires: how long the
// bar stays full, in --hold-bar-done, before it goes.
const HOLD_DONE_MS = 450;

/**
 * @param {Function} callback
 * @param {object}   [opts]
 * @param {Function} [opts.onTap]    - a short release that was not a hold
 * @param {number}   [opts.duration] - ms to hold; the server's hold delay for a
 *                                     toggle (useHoldToFire), else 600
 */
export function useLongPress(callback, { onTap, duration = DURATION } = {}) {
    const timerRef    = useRef(null);
    const elementRef  = useRef(null);
    const heldRef    = useRef(null);   // { el, timer } while an element wears 'held'
    const startPosRef = useRef(null);
    const lastTouchRef = useRef(0);
    const callbackRef = useRef(callback);
    callbackRef.current = callback; // always capture latest value
    const onTapRef    = useRef(onTap);
    onTapRef.current  = onTap;
    const durationRef = useRef(duration);
    durationRef.current = duration;

    const endHeld = useCallback(() => {
        if (!heldRef.current) return;
        clearTimeout(heldRef.current.timer);
        heldRef.current.el.classList.remove('held');
        heldRef.current = null;
    }, []);

    const start = useCallback((e) => {
        if (e.type === 'touchstart') {
            // Prevent context-menu / text-selection on mobile long-press
            e.preventDefault();
            lastTouchRef.current = Date.now();
        } else if (Date.now() - lastTouchRef.current < GHOST_MS) {
            // Synthesised mouse event echoing a real touch — ignore it, or the
            // tap (onTap) and long-press would fire twice and cancel out.
            return;
        }

        const p = e.touches?.[0] ?? e;
        startPosRef.current = { x: p.clientX, y: p.clientY };

        // A new press ends the last one's 'held', or its container would keep
        // drawing the finished bar in place of this press's fill.
        endHeld();

        elementRef.current = e.currentTarget;
        elementRef.current.classList.add('pressing');

        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            const el = elementRef.current;
            elementRef.current = null;
            if (el) {
                el.classList.remove('pressing');
                el.classList.add('held');
                heldRef.current = { el, timer: setTimeout(endHeld, HOLD_DONE_MS) };
            }
            callbackRef.current();
        }, durationRef.current);
    }, [endHeld]);

    const cancel = useCallback(() => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        if (elementRef.current) {
            elementRef.current.classList.remove('pressing');
            elementRef.current = null;
        }
        startPosRef.current = null;
    }, []);

    // Release: a still-pending timer means the press was short and didn't move —
    // i.e. a tap, not a long-press or swipe.  Fire onTap (if provided) since the
    // suppressed touchstart default means no native click will arrive.
    const end = useCallback((e) => {
        // Keep the ghost-suppression window alive from release, so the
        // synthesised mousedown/up that arrives ~300ms later is still ignored.
        if (e?.type === 'touchend') lastTouchRef.current = Date.now();
        const wasTap = timerRef.current != null;
        cancel();
        if (wasTap && onTapRef.current) onTapRef.current(e);
    }, [cancel]);

    // Movement past a small slop means the user is swiping/scrolling, not
    // pressing — cancel so the long-press editor doesn't fire mid-gesture.
    const move = useCallback((e) => {
        if (!timerRef.current || !startPosRef.current) return;
        const p  = e.touches?.[0] ?? e;
        const dx = p.clientX - startPosRef.current.x;
        const dy = p.clientY - startPosRef.current.y;
        if (Math.hypot(dx, dy) > MOVE_SLOP) cancel();
    }, [cancel]);

    return {
        onMouseDown:   start,
        onMouseMove:   move,
        onMouseUp:     end,
        onMouseLeave:  cancel,
        onTouchStart:  start,
        onTouchMove:   move,
        onTouchEnd:    end,
        onTouchCancel: cancel,
        onContextMenu: (e) => e.preventDefault(),
    };
}
