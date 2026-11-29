// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useDragReorder.js
// ============================================================================
// Reusable drag-to-reorder hook using pointer capture and a floating clone —
// the one every reorderable list in the app uses, whether a column of rows or
// a grid of tiles. Drag activates only after a long press (LONG_PRESS_MS). If
// the pointer moves more than CANCEL_MOVE_PX before the timer fires, the press
// is treated as a scroll gesture and no drag starts.
//
// Usage:
//   const { onPointerDown, onPointerMove, onPointerUp, getRowStyle } =
//       useDragReorder('mode-row', (from, to) => reorderFn(from, to));
//
//   // In JSX — put data attr + style on the row, events on the drag handle:
//   <div data-mode-row={index} style={getRowStyle(index)}>
//       <span onPointerDown={e => onPointerDown(e, index)}
//             onPointerMove={onPointerMove}
//             onPointerUp={onPointerUp}
//             onPointerCancel={onPointerCancel}>⠿</span>
//   </div>
//
// Parameters:
//   dataAttr  — the data attribute name, e.g. 'mode-row' → data-mode-row
//   onReorder — called with (fromIndex, toIndex) when a drag completes
//
// ★ The caller never says which layout it has. At activation the hook
// snapshots every item's rect, and that snapshot is the layout map for the
// whole drag — no DOM queries while moving. Two rules decide the rest:
//
//   Drop target — the item whose ORIGINAL centre is nearest the dragged
//     item's centre. Right for any mix of heights and any layout.
//
//   Rows moving aside — in a SINGLE COLUMN (every item at the same left) each
//     displaced row shifts by the dragged row's own height plus the gap, which
//     is exactly where it lands whatever the other heights. In a grid, each
//     moves to its neighbour's slot, which is exact for equal tiles.
//
// These were two hooks once (a column one and a grid one), and each had one
// half right: the column hook counted slots as distance ÷ the dragged row's
// height, so a short row dragged past a tall one ran ahead of the finger; the
// grid hook moved rows to their neighbours' tops, so a column of mixed heights
// overlapped mid-drag.
//
// A column also keeps the clone on its vertical line, so a list drags like a
// list; in a grid the clone follows the finger both ways.

import { useRef, useState, useEffect } from 'react';
import { useBodyScrollLock } from './useBodyScrollLock.js';

const LONG_PRESS_MS  = 400;
const CANCEL_MOVE_PX = 10;
const SAME_COLUMN_PX = 1;   // lefts this close are one column (sub-pixel layout)

export function useDragReorder(dataAttr, onReorder) {
    const dragState = useRef({ active: false });
    const pending   = useRef(null);  // pre-activation state while waiting for long press
    const [dragFrom, setDragFrom] = useState(null);
    const [dragOver, setDragOver] = useState(null);

    // Lock body scroll while a drag is active. A finger can't scroll the page
    // anyway (the touchmove blocker below, and .drag-handle's touch-action);
    // this holds it still under a desktop wheel too, which is what keeps the
    // rect snapshot true for the whole drag. It engages only after the long
    // press, so a scroll gesture — cancelled within CANCEL_MOVE_PX — never
    // sees it.
    useBodyScrollLock(dragFrom !== null);

    // Always-listening touchmove and contextmenu blockers — must be registered
    // before any touch starts so the browser can't commit to scrolling or
    // showing its long-press menu first.
    useEffect(() => {
        function preventScroll(e) {
            if (dragState.current.active) e.preventDefault();
        }
        function preventContextMenu(e) {
            if (pending.current || dragState.current.active) e.preventDefault();
        }
        window.addEventListener('touchmove',    preventScroll,       { passive: false, capture: true });
        window.addEventListener('contextmenu',  preventContextMenu,  { capture: true });
        return () => {
            window.removeEventListener('touchmove',   preventScroll,      { capture: true });
            window.removeEventListener('contextmenu', preventContextMenu, { capture: true });
        };
    }, []);

    function cleanup(handle, pointerId) {
        const ds = dragState.current;

        // Release pointer capture (may fail after pointercancel — that's OK)
        if (handle && pointerId != null) {
            try { handle.releasePointerCapture(pointerId); } catch (_) {}
        }

        // Remove the floating clone
        if (ds.clone?.parentNode) document.body.removeChild(ds.clone);

        // Restore the original row's opacity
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

    // Every item of this list in index order: centre, top-left and height in
    // viewport coords. Looked up within the dragged row's own page pane rather
    // than the document — a covered page stays mounted behind the active one,
    // and a list there wearing the same data attribute would otherwise be
    // counted as part of this one. (Not the row's parent: in the routine and
    // watch editors each row sits in its own wrapper beside its edit drawer.)
    function snapshotRects(rowEl) {
        const scope = rowEl.closest('.nav-pane') ?? document;
        return [...scope.querySelectorAll(`[data-${dataAttr}]`)]
            .sort((a, b) => Number(a.getAttribute(`data-${dataAttr}`)) - Number(b.getAttribute(`data-${dataAttr}`)))
            .map(el => {
                const r = el.getBoundingClientRect();
                return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, left: r.left, top: r.top, height: r.height };
            });
    }

    // How far a displaced row travels in a single column: the dragged row's own
    // height plus the gap between rows, measured below it (above it, when it is
    // the last row).
    function columnPitch(snapshots, index) {
        const s = snapshots[index];
        if (!s) return 0;
        const next = snapshots[index + 1];
        const prev = snapshots[index - 1];
        const gap  = next ? next.top - (s.top + s.height)
                   : prev ? s.top - (prev.top + prev.height)
                   : 0;
        return s.height + gap;
    }

    // The index whose original centre is nearest (x, y).
    function nearestIndex(snapshots, x, y) {
        let best = 0;
        let bestDist = Infinity;
        snapshots.forEach(({ cx, cy }, i) => {
            const dist = (x - cx) ** 2 + (y - cy) ** 2;
            if (dist < bestDist) { bestDist = dist; best = i; }
        });
        return best;
    }

    // Called by the long-press timer — creates the clone and activates drag.
    function activateDrag() {
        const p = pending.current;
        if (!p) return;
        pending.current = null;

        const { handle, rowEl, rect, index, pointerId, currentX, currentY } = p;

        const clone = rowEl.cloneNode(true);
        clone.removeAttribute(`data-${dataAttr}`);
        // Its contents dim while it is held (.drag-clone in index.css): the
        // sign that the hold took and the item is now moving.
        clone.classList.add('drag-clone');
        clone.style.cssText = [
            `position:fixed`,
            `top:${rect.top}px`,
            `left:${rect.left}px`,
            `width:${rect.width}px`,
            `height:${rect.height}px`,
            `margin:0`,
            `z-index:9999`,
            `pointer-events:none`,
            `box-shadow:var(--panel-shadow)`,
            `border-radius:var(--radius)`,   // a card's own corners, so a dragged card's background doesn't show past them
            `opacity:0.97`,
            `background:var(--surface2)`,
            `transition:none`,
        ].join(';');
        document.body.appendChild(clone);

        const snapshots = snapshotRects(rowEl);
        const column    = snapshots.every(s => Math.abs(s.left - snapshots[0].left) <= SAME_COLUMN_PX);

        handle.setPointerCapture(pointerId);
        rowEl.style.opacity = '0';

        dragState.current = {
            active:     true,
            fromIndex:  index,
            toIndex:    index,
            startX:     currentX,   // deltas are measured from the activation point
            startY:     currentY,
            startLeft:  rect.left,
            startTop:   rect.top,
            snapshots,
            column,
            pitch:      column ? columnPitch(snapshots, index) : 0,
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
            startX:    e.clientX,
            startY:    e.clientY,
            currentX:  e.clientX,
            currentY:  e.clientY,
            pointerId: e.pointerId,
            timer,
        };
    }

    function onPointerMove(e) {
        // During the long-press wait, cancel if the pointer moves too far.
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

        const deltaX = ds.column ? 0 : e.clientX - ds.startX;
        const deltaY = e.clientY - ds.startY;
        ds.clone.style.left = (ds.startLeft + deltaX) + 'px';
        ds.clone.style.top  = (ds.startTop  + deltaY) + 'px';

        // Target by the dragged item's own centre, not the pointer's: where the
        // finger grabbed the handle (a to-do's sits top-right) would otherwise
        // bias every decision toward one side.
        const from   = ds.snapshots[ds.fromIndex];
        const target = from ? nearestIndex(ds.snapshots, from.cx + deltaX, from.cy + deltaY) : ds.fromIndex;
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
        const ds = dragState.current;
        if (!ds.active || dragFrom === null || dragOver === null) return {};

        const F = dragFrom;
        const T = dragOver;
        if (i === F) return { opacity: 0 };

        // The slot item i shows in while F hovers at T: one toward F's old place.
        let newSlot = i;
        if (F < T && i > F && i <= T) newSlot = i - 1;
        if (F > T && i >= T && i < F) newSlot = i + 1;
        if (newSlot === i) return {};

        let dx = 0;
        let dy = 0;
        if (ds.column) {
            dy = newSlot < i ? -ds.pitch : ds.pitch;
        } else {
            const here  = ds.snapshots[i];
            const there = ds.snapshots[newSlot];
            if (!here || !there) return {};
            dx = there.left - here.left;
            dy = there.top  - here.top;
        }

        if (dx === 0 && dy === 0) return {};
        return { transform: `translate(${dx}px, ${dy}px)`, transition: 'transform 150ms ease' };
    }

    return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, getRowStyle };
}
