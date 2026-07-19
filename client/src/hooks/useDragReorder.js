// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useDragReorder.js
// ============================================================================
// Reusable drag-to-reorder hook using pointer capture and a floating clone.
// Drag activates only after a long press (LONG_PRESS_MS). If the pointer
// moves more than CANCEL_MOVE_PX before the timer fires, the press is treated
// as a scroll gesture and no drag starts.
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

import { useRef, useState, useEffect } from 'react';

const LONG_PRESS_MS  = 400;
const CANCEL_MOVE_PX = 10;

export function useDragReorder(dataAttr, onReorder) {
    const dragState = useRef({ active: false });
    const pending   = useRef(null);  // pre-activation state while waiting for long press
    const [dragFrom, setDragFrom] = useState(null);
    const [dragOver, setDragOver] = useState(null);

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

    // Called by the long-press timer — creates the clone and activates drag.
    function activateDrag() {
        const p = pending.current;
        if (!p) return;
        pending.current = null;

        const { handle, rowEl, rect, index, pointerId, currentY } = p;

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

        // Sort rows by index so we can find the next sibling reliably.
        const allRows   = [...document.querySelectorAll(`[data-${dataAttr}]`)]
            .sort((a, b) => Number(a.getAttribute(`data-${dataAttr}`)) - Number(b.getAttribute(`data-${dataAttr}`)));
        const totalRows = allRows.length;

        // Measure pitch (top-to-top distance) so the translate accounts for any
        // gap between cards, not just the element height.
        const nextRow  = allRows[index + 1];
        const rowPitch = nextRow ? nextRow.getBoundingClientRect().top - rect.top : rect.height;

        handle.setPointerCapture(pointerId);
        dragState.current = {
            active:     true,
            fromIndex:  index,
            toIndex:    index,
            startY:     currentY,   // delta calculated from activation point
            startTop:   rect.top,
            rowHeight:  rowPitch,   // pitch (height + gap) — used for translation and slot detection
            totalRows,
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
            pending.current.currentY = e.clientY;
        }

        const ds = dragState.current;
        if (!ds.active) return;

        const deltaY = e.clientY - ds.startY;
        ds.clone.style.top = (ds.startTop + deltaY) + 'px';

        const offset = Math.round(deltaY / ds.rowHeight);
        const target = Math.max(0, Math.min(ds.totalRows - 1, ds.fromIndex + offset));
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
        const rh = ds.rowHeight;
        if (i === dragFrom)                                        return { opacity: 0 };
        if (dragFrom < dragOver && i > dragFrom && i <= dragOver)  return { transform: `translateY(-${rh}px)` };
        if (dragFrom > dragOver && i >= dragOver && i < dragFrom)  return { transform: `translateY(${rh}px)` };
        return {};
    }

    return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, getRowStyle };
}
