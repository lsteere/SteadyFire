// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useTouchScrollContain.js
// ============================================================================
// Keeps a touch drag inside an overlay (sheet, modal) from reaching the
// viewport underneath it.
//
// useBodyScrollLock pins the document with `position: fixed`, which stops the
// page from scrolling — but it does not stop the browser from READING the
// gesture. Samsung Internet and DuckDuckGo hide/show their address bar off the
// raw vertical drag rather than off scroll offset, so a drag on the sheet's
// backdrop, title bar or gaps still animates the browser chrome and visibly
// shifts the page behind the sheet.
//
// `overscroll-behavior` does not cover this: it governs scroll CHAINING between
// scroll containers, and on those parts of a sheet there is no scroller to
// chain from. The only thing that reliably stops it is preventDefault() on a
// non-passive touchmove — React registers onTouchMove as passive, so the
// listener has to be attached by hand (see useDragReorder.js for the same
// pattern).
//
// The gesture is let through untouched whenever a scroll container between the
// touch target and the overlay can still move in the direction being dragged
// (so the duration wheels, picklists and long sheet bodies scroll normally);
// otherwise it is swallowed. Horizontal drags and pinch-zoom are never touched.
//
// The desktop mouse wheel gets the same treatment from the same edge test —
// React registers onWheel passive too, so an onWheel handler cannot stop a
// wheel from chaining out of the overlay either.
//
// Usage — ref goes on the overlay's outermost element:
//   const overlayRef = useRef(null);
//   useTouchScrollContain(overlayRef, show);
//   ... <div ref={overlayRef} className="bottom-sheet-overlay">

import { useEffect } from 'react';

// Below this the drag is still tap jitter and its direction isn't known yet.
const _DEAD_ZONE_PX = 4;
// Sub-pixel slack: element heights are fractional, so an exact comparison can
// call a scroller "at the end" a fraction early (or late).
const _EDGE_SLACK_PX = 1;

// Can this element still be dragged in the direction the finger is moving?
// `dy` > 0 is a downward drag, which reveals content ABOVE — that needs
// scrollTop to have room to shrink.
function _canScroll(el, dy) {
    const overflow = getComputedStyle(el).overflowY;
    if (overflow !== 'auto' && overflow !== 'scroll') return false;
    const room = el.scrollHeight - el.clientHeight;
    if (room <= _EDGE_SLACK_PX) return false;
    return dy > 0
        ? el.scrollTop > _EDGE_SLACK_PX
        : el.scrollTop < room - _EDGE_SLACK_PX;
}

// Does any scroller between `target` and `root` still have room to move in `dy`?
// If so it owns the gesture and we keep our hands off it.
function _isOwned(target, root, dy) {
    for (let el = target; el && el !== root; el = el.parentElement) {
        if (_canScroll(el, dy)) return true;
    }
    return false;
}

export function useTouchScrollContain(ref, active) {
    useEffect(() => {
        const root = ref.current;
        if (!active || !root) return;

        let startY  = 0;
        // null = direction not established yet, true = swallow this gesture,
        // false = a scroller owns it, stay out of the way. Latched for the whole
        // gesture so a flick that starts inside a wheel keeps its momentum.
        let swallow = null;

        function onTouchStart(e) {
            startY  = e.touches[0].clientY;
            swallow = e.touches.length > 1 ? false : null;
        }

        function onTouchMove(e) {
            if (swallow === false) return;
            if (e.touches.length > 1) { swallow = false; return; }

            const dy = e.touches[0].clientY - startY;

            if (swallow === null) {
                if (Math.abs(dy) < _DEAD_ZONE_PX) return;
                swallow = !_isOwned(e.target, root, dy);
            }

            // Chromium stops honouring preventDefault once it has handed the
            // gesture to the compositor; there is nothing to do but bail.
            if (swallow && e.cancelable) e.preventDefault();
        }

        // A wheel notch is its own complete gesture — nothing to latch. Note the
        // sign flip: deltaY > 0 scrolls content down, the same way a finger
        // moving UP does.
        function onWheel(e) {
            if (!e.deltaY) return;   // horizontal wheel — not ours to contain
            if (!_isOwned(e.target, root, -e.deltaY) && e.cancelable) e.preventDefault();
        }

        root.addEventListener('touchstart', onTouchStart, { passive: true });
        root.addEventListener('touchmove',  onTouchMove,  { passive: false });
        root.addEventListener('wheel',      onWheel,      { passive: false });
        return () => {
            root.removeEventListener('touchstart', onTouchStart);
            root.removeEventListener('touchmove',  onTouchMove);
            root.removeEventListener('wheel',      onWheel);
        };
    }, [ref, active]);
}
