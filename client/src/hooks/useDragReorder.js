// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useDragReorder.js
// ============================================================================
// Reusable drag-to-reorder hook using pointer capture and a floating clone —
// the one every reorderable list in the app uses, whether a column of rows or
// a grid of tiles. There is no drag handle anywhere: the item itself is held,
// then dragged.
//
// Usage:
//   const drag = useDragReorder('mode-row', (from, to) => reorderFn(from, to));
//
//   // A row or a card: SwipeRow owns the hold — up or down then moves it and
//   // sideways slides it — and hands the press over already held (`reorder` in
//   // useSwipeRow.js). A row that has nothing to slide is still a SwipeRow.
//   <div data-mode-row={index} style={drag.getRowStyle(index)}>
//       <SwipeRow reorder={drag.reorderFor(index, rows.length)} …>
//
//   // A Home tile (barTile.jsx), which never slides and scrolls sideways: the
//   // tile takes the pointer handlers itself, and the hold is this hook's own
//   // (LONG_PRESS_MS; travel past CANCEL_MOVE_PX first is a scroll).
//   <div data-mode-row={index} style={drag.getRowStyle(index)}
//        onPointerDown={e => drag.onPointerDown(e, index)}
//        onPointerMove={drag.onPointerMove}
//        onPointerUp={drag.onPointerUp}
//        onPointerCancel={drag.onPointerCancel}>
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
//
// ★ AN EDGE SCROLLS THE LIST UNDER THE ITEM (user, 2026-12-06). A finger held
// within EDGE_PX of the top or bottom of what scrolls the list — a sheet's own
// body, else the page — scrolls it, slowly at the zone's inner edge and up to
// EDGE_SCROLL_PX_S at the screen's edge, for as long as it stays there. The
// item stays under the finger while the list moves beneath it, so an item can
// travel past the screen. The snapshot is still taken once: the scroll since
// activation is added back when choosing the drop target, which is all that
// changes — the rows moving aside are offset from their own places, and those
// scroll with them.

import { useRef, useState, useEffect } from 'react';
import { useBodyScrollLock, documentScrollY, scrollDocumentTo } from './useBodyScrollLock.js';

const LONG_PRESS_MS    = 400;
const CANCEL_MOVE_PX   = 10;
const SAME_COLUMN_PX   = 1;     // lefts this close are one column (sub-pixel layout)
const EDGE_PX          = 64;    // how near the edge a finger starts the scroll
const EDGE_SCROLL_PX_S = 400;   // the scroll's top speed, at the very edge

// What scrolls the list vertically: the nearest ancestor that can, else the
// page. The page is held by useBodyScrollLock during a drag, so it is read
// and moved through that lock's own pair — the lock stays on, so neither a
// stray wheel nor the finger can scroll it; only the edge does.
function scrollerOf(el) {
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
        const oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) {
            return {
                getY:   () => n.scrollTop,
                setY:   y => { n.scrollTop = y; },
                maxY:   () => n.scrollHeight - n.clientHeight,
                bounds: () => {
                    const r = n.getBoundingClientRect();
                    return { top: Math.max(r.top, 0), bottom: Math.min(r.bottom, window.innerHeight) };
                },
            };
        }
    }
    // Measured now, before the lock pins the body (it engages on the render
    // that follows activation); a drag moves rows by transform, so the page's
    // height cannot change under it.
    const max = document.documentElement.scrollHeight - window.innerHeight;
    return {
        getY:   documentScrollY,
        setY:   scrollDocumentTo,
        maxY:   () => max,
        bounds: () => ({ top: 0, bottom: window.innerHeight }),
    };
}

// Pixels per second to scroll for a finger at y: negative up, positive down,
// 0 outside both edge zones. Ramps from nothing at the zone's inner edge to
// the top speed at the scroller's edge (or past it, over a header).
function edgeSpeed(y, { top, bottom }) {
    const zone = Math.min(EDGE_PX, (bottom - top) / 4);    // a short sheet keeps a middle
    if (y < top + zone)    return -EDGE_SCROLL_PX_S * Math.min(1, (top + zone - y) / zone);
    if (y > bottom - zone) return  EDGE_SCROLL_PX_S * Math.min(1, (y - (bottom - zone)) / zone);
    return 0;
}

export function useDragReorder(dataAttr, onReorder) {
    const dragState = useRef({ active: false });
    const pending   = useRef(null);  // pre-activation state while waiting for long press
    const claimed   = useRef(false); // a held row may be lifted next (reorderFor)
    const [dragFrom, setDragFrom] = useState(null);
    const [dragOver, setDragOver] = useState(null);

    // Lock body scroll while a drag is active. A finger can't scroll the page
    // anyway (the touchmove blocker below);
    // this holds it still under a desktop wheel too, so the only scroll during
    // a drag is the edge's, which the drop target accounts for. It engages
    // only after the long press, so a scroll gesture — cancelled within
    // CANCEL_MOVE_PX — never sees it.
    useBodyScrollLock(dragFrom !== null);

    // Always-listening touchmove and contextmenu blockers — must be registered
    // before any touch starts so the browser can't commit to scrolling or
    // showing its long-press menu first.
    useEffect(() => {
        function preventScroll(e) {
            if ((claimed.current || dragState.current.active) && e.cancelable) e.preventDefault();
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

        if (ds.frame) cancelAnimationFrame(ds.frame);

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

    // A tile's long press landed.
    function activatePending() {
        const p = pending.current;
        if (!p) return;
        pending.current = null;
        activateDrag(p);
    }

    // Creates the clone and activates the drag.
    function activateDrag(p) {
        const { handle, rowEl, rect, index, pointerId, currentX, currentY } = p;

        const clone = rowEl.cloneNode(true);
        clone.removeAttribute(`data-${dataAttr}`);
        // Its contents dim while it is held (.drag-clone in index.css): the
        // sign that the hold took and the item is now moving.
        clone.classList.add('drag-clone');
        // A row lifted out of its own hold is still ringed as armed; the ring is
        // the slide's, and the copy is what is seen.
        clone.querySelectorAll('.swipe-armed').forEach(el => el.classList.remove('swipe-armed'));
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
        const scroller = scrollerOf(rowEl);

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
            scroller,
            scrollStart: scroller.getY(),
            x:          currentX,       // the finger's latest place, for the edge loop
            y:          currentY,
            frame:      0,
            lastTime:   0,
        };
        setDragFrom(index);
        setDragOver(index);
        dragState.current.frame = requestAnimationFrame(edgeScroll);
    }

    // Each frame of a drag: scroll while the finger sits in an edge zone, then
    // re-aim, since the list moved under a finger that did not. Runs for the
    // whole drag (cheap when idle) because a held finger sends no events.
    function edgeScroll(time) {
        const ds = dragState.current;
        if (!ds.active) return;
        const dt = ds.lastTime ? Math.min(time - ds.lastTime, 50) / 1000 : 0;
        ds.lastTime = time;

        const speed = edgeSpeed(ds.y, ds.scroller.bounds());
        if (speed && dt) {
            const from = ds.scroller.getY();
            const to   = Math.max(0, Math.min(ds.scroller.maxY(), from + speed * dt));
            if (to !== from) {
                ds.scroller.setY(to);
                retarget(ds);
            }
        }
        ds.frame = requestAnimationFrame(edgeScroll);
    }

    // Choose the drop target from the clone's place. Target by the dragged
    // item's own centre, not the pointer's: where the finger took hold (a card's
    // header) would otherwise bias every decision toward one side. The scroll since activation is added back: the snapshot is
    // where the items WERE, and the list has moved up by that much since.
    function retarget(ds) {
        const deltaX   = ds.column ? 0 : ds.x - ds.startX;
        const deltaY   = ds.y - ds.startY;
        const scrolled = ds.scroller.getY() - ds.scrollStart;
        const from     = ds.snapshots[ds.fromIndex];
        const target   = from ? nearestIndex(ds.snapshots, from.cx + deltaX, from.cy + deltaY + scrolled) : ds.fromIndex;
        if (target !== ds.toIndex) {
            ds.toIndex = target;
            setDragOver(target);
        }
    }

    function onPointerDown(e, index) {
        const handle = e.currentTarget;
        const rowEl  = handle.closest(`[data-${dataAttr}]`);
        const rect   = rowEl.getBoundingClientRect();

        cancelPending();

        const timer = setTimeout(activatePending, LONG_PRESS_MS);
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

    // Lift a row whose press was held elsewhere (SwipeRow). `from` is where the
    // finger sat when the hold landed, so the item starts under the finger and
    // not behind it by the travel that chose the direction.
    function lift(e, index, from) {
        cancelPending();
        const handle = e.currentTarget;
        const rowEl  = handle.closest(`[data-${dataAttr}]`);
        activateDrag({
            handle, rowEl, index,
            rect:      rowEl.getBoundingClientRect(),
            pointerId: e.pointerId,
            currentX:  from.x,
            currentY:  from.y,
        });
        onPointerMove(e);
    }

    // Row `index` as SwipeRow's `reorder`: the row is its own handle. `claim`
    // keeps the browser from scrolling with a press that is held but has not yet
    // chosen a direction. `up` / `down` say which ways the row has to go, for its
    // edge triangles: the first has no up, the last no down.
    function reorderFor(index, count) {
        return {
            up:     index > 0,
            down:   index < count - 1,
            claim:  on => { claimed.current = on; },
            lift:   (e, from) => lift(e, index, from),
            move:   onPointerMove,
            drop:   onPointerUp,
            cancel: onPointerCancel,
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

        ds.x = e.clientX;
        ds.y = e.clientY;
        const deltaX = ds.column ? 0 : ds.x - ds.startX;
        const deltaY = ds.y - ds.startY;
        ds.clone.style.left = (ds.startLeft + deltaX) + 'px';
        ds.clone.style.top  = (ds.startTop  + deltaY) + 'px';
        retarget(ds);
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

    return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, getRowStyle, reorderFor };
}
