// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useDragReorder2D.js
// ============================================================================
// Drop-in replacement for useDragReorder for CSS grid layouts where items are
// arranged in 2D (multiple columns). Exposes the exact same API so callers
// only need to change the import and hook name.
//
// What's different from useDragReorder:
//   - At drag activation, snapshots bounding rects of all items. That snapshot
//     is the static layout map for the entire drag — no DOM queries in move.
//   - Clone tracks the pointer in both X and Y.
//   - Target detection uses Euclidean distance from pointer to each item's
//     center in the snapshot. Closest center = drop target.
//   - getRowStyle returns opacity:0 for the source; for all other items it
//     computes the pixel delta to their new logical slot and returns a
//     CSS transform + 150ms transition so they animate into place.
//
// What's identical to useDragReorder:
//   - 400ms long-press activation with CANCEL_MOVE_PX scroll-gesture guard.
//   - Pointer capture on the drag handle element.
//   - Floating clone created from cloneNode(true).
//   - touchmove and contextmenu blockers mounted at hook init.
//   - Cleanup logic (release capture, remove clone, restore opacity).
//   - onReorder(fromIndex, toIndex) called only when indices differ.

import { useRef, useState, useEffect } from 'react';
import { useBodyScrollLock } from './useBodyScrollLock.js';

const LONG_PRESS_MS  = 400;
const CANCEL_MOVE_PX = 10;

export function useDragReorder2D(dataAttr, onReorder) {
    const dragState = useRef({ active: false });
    const pending   = useRef(null);
    const [dragFrom, setDragFrom] = useState(null);
    const [dragOver, setDragOver] = useState(null);

    // Lock body scroll while a drag is active so the page can't scroll under
    // the finger. Activates only after the 400ms long-press, so normal scroll
    // gestures (which cancel pending within 10px of movement) are unaffected.
    useBodyScrollLock(dragFrom !== null);

    // Always-on blockers — must be registered before any touch starts.
    useEffect(() => {
        function preventScroll(e) {
            if (dragState.current.active) e.preventDefault();
        }
        function preventContextMenu(e) {
            if (pending.current || dragState.current.active) e.preventDefault();
        }
        window.addEventListener('touchmove',   preventScroll,      { passive: false, capture: true });
        window.addEventListener('contextmenu', preventContextMenu, { capture: true });
        return () => {
            window.removeEventListener('touchmove',   preventScroll,      { capture: true });
            window.removeEventListener('contextmenu', preventContextMenu, { capture: true });
        };
    }, []);

    function cleanup(handle, pointerId) {
        const ds = dragState.current;
        if (handle && pointerId != null) {
            try { handle.releasePointerCapture(pointerId); } catch (_) {}
        }
        if (ds.clone?.parentNode) document.body.removeChild(ds.clone);
        if (ds.originalEl) ds.originalEl.style.opacity = '';
        dragState.current = { active: false };
        setDragFrom(null);
        setDragOver(null);
    }

    function cancelPending() {
        if (!pending.current) return;
        clearTimeout(pending.current.timer);
        pending.current = null;
    }

    // Snapshot bounding rects of all grid items. Returns an array of
    // { index, cx, cy, left, top } — centre point and top-left position
    // in viewport coords. Used for both target detection and displacement math.
    function snapshotRects() {
        const nodes = [...document.querySelectorAll(`[data-${dataAttr}]`)]
            .sort((a, b) => Number(a.getAttribute(`data-${dataAttr}`)) - Number(b.getAttribute(`data-${dataAttr}`)));
        return nodes.map((el, i) => {
            const r = el.getBoundingClientRect();
            return { index: i, cx: r.left + r.width / 2, cy: r.top + r.height / 2, left: r.left, top: r.top };
        });
    }

    // Find the index of the item whose centre is closest to (px, py).
    function closestIndex(snapshots, px, py) {
        let best = 0;
        let bestDist = Infinity;
        for (const { index, cx, cy } of snapshots) {
            const dx = px - cx;
            const dy = py - cy;
            const dist = dx * dx + dy * dy;
            if (dist < bestDist) { bestDist = dist; best = index; }
        }
        return best;
    }

    function activateDrag() {
        const p = pending.current;
        if (!p) return;
        pending.current = null;

        const { handle, rowEl, rect, index, pointerId, currentX, currentY } = p;

        const clone = rowEl.cloneNode(true);
        clone.removeAttribute(`data-${dataAttr}`);
        clone.style.cssText = [
            `position:fixed`,
            `top:${rect.top}px`,
            `left:${rect.left}px`,
            `width:${rect.width}px`,
            `height:${rect.height}px`,
            `margin:0`,
            `z-index:9999`,
            `pointer-events:none`,
            `box-shadow:0 8px 24px rgba(0,0,0,0.45)`,
            `border-radius:8px`,
            `opacity:0.97`,
            `background:var(--surface2)`,
            `transition:none`,
        ].join(';');
        document.body.appendChild(clone);

        const snapshots = snapshotRects();

        handle.setPointerCapture(pointerId);
        rowEl.style.opacity = '0';

        dragState.current = {
            active:     true,
            fromIndex:  index,
            toIndex:    index,
            startX:     currentX,
            startY:     currentY,
            startLeft:  rect.left,
            startTop:   rect.top,
            snapshots,
            clone,
            originalEl: rowEl,
            handle,
            pointerId,
        };
        setDragFrom(index);
        setDragOver(index);
    }

    function onPointerDown(e, index) {
        const handle = e.currentTarget;
        const rowEl  = handle.closest(`[data-${dataAttr}]`);
        const rect   = rowEl.getBoundingClientRect();

        cancelPending();

        const timer = setTimeout(activateDrag, LONG_PRESS_MS);
        pending.current = {
            handle,
            rowEl,
            rect,
            index,
            startX:   e.clientX,
            startY:   e.clientY,
            currentX: e.clientX,
            currentY: e.clientY,
            pointerId: e.pointerId,
            timer,
        };
    }

    function onPointerMove(e) {
        if (pending.current) {
            const dx = Math.abs(e.clientX - pending.current.startX);
            const dy = Math.abs(e.clientY - pending.current.startY);
            if (dx > CANCEL_MOVE_PX || dy > CANCEL_MOVE_PX) {
                cancelPending();
                return;
            }
            pending.current.currentX = e.clientX;
            pending.current.currentY = e.clientY;
        }

        const ds = dragState.current;
        if (!ds.active) return;

        // Move clone in both axes.
        const deltaX = e.clientX - ds.startX;
        const deltaY = e.clientY - ds.startY;
        ds.clone.style.left = (ds.startLeft + deltaX) + 'px';
        ds.clone.style.top  = (ds.startTop  + deltaY) + 'px';

        // Find closest item centre to the current pointer position.
        const target = closestIndex(ds.snapshots, e.clientX, e.clientY);
        if (target !== ds.toIndex) {
            ds.toIndex = target;
            setDragOver(target);
        }
    }

    function onPointerUp(e) {
        cancelPending();
        const ds = dragState.current;
        if (!ds.active) return;

        const { fromIndex, toIndex } = ds;
        cleanup(e.currentTarget, e.pointerId);

        if (fromIndex !== toIndex) onReorder(fromIndex, toIndex);
    }

    function onPointerCancel() {
        cancelPending();
        const ds = dragState.current;
        if (!ds.active) return;
        cleanup(ds.handle, ds.pointerId);
    }

    function getRowStyle(i) {
        if (dragFrom === null || dragOver === null) return {};

        const F = dragFrom;
        const T = dragOver;

        if (i === F) return { opacity: 0 };

        // Compute the logical slot item i should animate to.
        let newSlot = i;
        if (F < T && i > F && i <= T) newSlot = i - 1;
        if (F > T && i >= T && i < F) newSlot = i + 1;

        if (newSlot === i) return {};

        const snapshots = dragState.current.snapshots;
        if (!snapshots) return {};

        const dx = snapshots[newSlot].left - snapshots[i].left;
        const dy = snapshots[newSlot].top  - snapshots[i].top;

        if (dx === 0 && dy === 0) return {};
        return { transform: `translate(${dx}px, ${dy}px)`, transition: 'transform 150ms ease' };
    }

    return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, getRowStyle };
}
