// ============================================================================
// useSwipeToDismiss.js
// ============================================================================
// Returns pointer handlers + a transform style for a row that can be swiped
// horizontally. A left swipe past `threshold` fires onDismiss(); an optional
// right swipe past `threshold` fires onSwipeRight() (e.g. slide-left = delete,
// slide-right = archive). Each direction is only enabled when its handler is
// supplied — a falsy handler clamps that direction, so existing left-only
// callers are unaffected. Locks to the horizontal axis so vertical list
// scrolling is unaffected.
//
// Optional `onBlockedLeft`: when there's no real onDismiss but onBlockedLeft is
// set, the left drag still tracks and a completed left swipe fires
// onBlockedLeft() then snaps back — no dismiss, no undo. Lets a caller explain
// why the action is unavailable (e.g. a toast) instead of the swipe silently
// doing nothing.
//
// Optional `undoMs`: when > 0, a completed swipe does NOT fire immediately.
// Instead it enters a `pending` state ('left' | 'right') and arms a timer that
// fires the action after `undoMs`; callers can render an undo affordance and
// call cancel() to abort. Callers that omit `undoMs` keep firing instantly.

import { useRef, useState, useCallback, useEffect } from 'react';

export function useSwipeToDismiss(onDismiss, { threshold = 80, onSwipeRight = null, onBlockedLeft = null, undoMs = 0 } = {}) {
    const [dx, setDx]   = useState(0);
    const [pending, setPending] = useState(null); // null | 'left' | 'right' while awaiting undo
    const dxRef         = useRef(0);
    const startRef      = useRef(null);   // { x, y } or null while idle
    const axisRef       = useRef(null);   // 'x' | 'y' | null until locked
    const timerRef      = useRef(null);   // pending-undo timeout handle

    const allowLeft  = !!onDismiss || !!onBlockedLeft;
    const allowRight = !!onSwipeRight;

    const set = (v) => { dxRef.current = v; setDx(v); };

    const fire = useCallback((dir) => {
        if (dir === 'left')  onDismiss?.();
        else if (dir === 'right') onSwipeRight?.();
    }, [onDismiss, onSwipeRight]);

    // Abort a pending swipe (the undo affordance).
    const cancel = useCallback(() => {
        if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
        setPending(null);
    }, []);

    // Snap the row back to rest and forget any in-flight gesture. Used when the
    // row is taken out of the gesture (e.g. it becomes disabled mid-swipe) so a
    // leftover offset doesn't reappear when it returns.
    const reset = useCallback(() => {
        startRef.current = null;
        axisRef.current  = null;
        set(0);
    }, []);

    // Clear any armed timer if the row unmounts mid-undo.
    useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

    const onPointerDown = useCallback((e) => {
        startRef.current = { x: e.clientX, y: e.clientY };
        axisRef.current  = null;
        // No pointer capture here — let a plain tap focus the row's input.
    }, []);

    const onPointerMove = useCallback((e) => {
        if (!startRef.current) return;
        const ddx = e.clientX - startRef.current.x;
        const ddy = e.clientY - startRef.current.y;

        // Decide the gesture axis once movement is meaningful; if it's vertical,
        // bail out so the list keeps scrolling.
        if (!axisRef.current && Math.abs(ddx) + Math.abs(ddy) > 6) {
            axisRef.current = Math.abs(ddx) > Math.abs(ddy) ? 'x' : 'y';
            // Only once we know it's a horizontal swipe do we capture the pointer,
            // so the gesture keeps tracking even if it leaves the row.
            if (axisRef.current === 'x') e.currentTarget.setPointerCapture?.(e.pointerId);
        }
        if (axisRef.current !== 'x') return;

        // Clamp to whichever directions have a handler.
        let v = ddx;
        if (!allowLeft)  v = Math.max(0, v);
        if (!allowRight) v = Math.min(0, v);
        set(v);
    }, [allowLeft, allowRight]);

    const end = useCallback(() => {
        if (!startRef.current) return;
        startRef.current = null;
        const d = dxRef.current;
        set(0);
        const dir = (allowLeft  && d <= -threshold) ? 'left'
                  : (allowRight && d >=  threshold) ? 'right' : null;
        if (!dir) return;
        // A left swipe with no real dismiss handler is "blocked" — explain why
        // (onBlockedLeft) and snap back; nothing is dismissed, no undo window.
        if (dir === 'left' && !onDismiss) { onBlockedLeft?.(); return; }
        if (undoMs > 0) {
            // Defer the action and expose `pending` so the caller can offer undo.
            setPending(dir);
            timerRef.current = setTimeout(() => {
                timerRef.current = null;
                setPending(null);
                fire(dir);
            }, undoMs);
        } else {
            fire(dir);
        }
    }, [fire, onDismiss, onBlockedLeft, allowLeft, allowRight, threshold, undoMs]);

    const swiping = Math.abs(dx) > 4;
    const style = {
        // Only emit a transform while actually offset. A non-`none` transform at
        // rest creates a stacking context that would trap descendants' z-index
        // (e.g. a card's dropdown menu paints behind the next card).
        transform:  dx ? `translateX(${dx}px)` : 'none',
        transition: swiping ? 'none' : 'transform 0.18s ease',
        touchAction: 'pan-y',
    };

    return {
        style,
        swiping,
        dx,                       // raw offset; sign tells the direction (− left, + right)
        pending,                  // null | 'left' | 'right' while awaiting undo (undoMs only)
        undoMs,                   // the configured grace window (for rendering a countdown)
        cancel,                   // abort a pending swipe
        reset,                    // snap back to rest and drop any in-flight gesture
        onPointerDown,
        onPointerMove,
        onPointerUp:     end,
        onPointerCancel: end,
    };
}
