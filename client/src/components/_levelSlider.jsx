// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _levelSlider.jsx
// ============================================================================
// The brightness slider, on its own so more than one surface can have it.
//
// It was written inside pageServiceDetail.jsx and lived there while the detail
// page was the only place a level could be set. It is here because the control
// a service gets is decided by what the service can DO — pickLevelAttr already
// answers that, and already says yes to Matter.257, Matter.269 and YoLink.260 —
// so the component it chooses cannot belong to one page.
//
// ★ EXTRACTED, NOT REWRITTEN. Everything below is load-bearing and was learned
// the hard way: optimistic local state so the fill tracks the finger, a hold
// that survives until the server echoes a matching value so the pill does not
// snap back mid-gesture, a 250 ms debounce collapsing a drag into one command,
// a 3 s net in case the echo never comes, pointer capture, keyboard, and a
// clamp to 1 so it can never send 0 — "off" belongs to the power button, and a
// slider dragged to the floor means dimmest, not off.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { COMMANDS }      from '../../../shared/Shared.js';
import { percentToLevel } from '../utils/level.js';

// A vertical fill pill. Optimistic local state while the finger is down, live
// cluster-state events while it is not, and one MoveToLevel on release.

export function LevelSlider({ levelAttr, online, send }) {
    // Derive percentage from the attribute value.
    // display_value ending in '%' means the server has already resolved to percent;
    // otherwise treat value as the raw 0–254 Matter wire value.
    function toPct(attr) {
        if (!attr || attr.value == null) return 0;
        return Math.max(0, Math.min(100, Math.round(Number(attr.value ?? 0))));
    }

    const [pct,      setPct]      = useState(() => toPct(levelAttr));
    const [dragging, setDragging] = useState(false);
    const pctRef                  = useRef(pct);
    // The fill-pill element (for pointer→percent geometry) and a synchronous
    // drag flag the pointer handlers read without waiting for a re-render.
    const pillRef                 = useRef(null);
    const draggingRef             = useRef(false);

    // holdRef stays true from the moment we fire a command until the server
    // echoes back a value that matches — prevents the slider snapping back to
    // the old value in the gap between release and server confirmation.
    const holdRef        = useRef(false);

    // sendTimerRef: debounce handle — send fires 250 ms after the last release.
    // holdTimerRef: stale-hold safety net — if the server hasn't confirmed
    //   within 3 s of sending, release the hold and sync to server state.
    const sendTimerRef   = useRef(null);
    const holdTimerRef   = useRef(null);

    // Always-current ref to levelAttr so setTimeout callbacks are never stale.
    const levelAttrRef   = useRef(levelAttr);
    useEffect(() => { levelAttrRef.current = levelAttr; });

    // Cancel both timers and release hold — used on unmount and on error.
    function _clearTimers() {
        clearTimeout(sendTimerRef.current);
        clearTimeout(holdTimerRef.current);
        holdRef.current = false;
    }

    // Clean up on unmount so timers don't fire against a dead component.
    useEffect(() => () => _clearTimers(), []); // eslint-disable-line react-hooks/exhaustive-deps

    // Stay in sync with server-pushed updates when the user is not dragging.
    useEffect(() => {
        if (dragging) return;
        const next = toPct(levelAttr);
        if (holdRef.current) {
            // Waiting for server confirmation — only release the hold once the
            // echoed value is within 1% of what we sent (rounding tolerance).
            if (Math.abs(next - pctRef.current) <= 1) {
                clearTimeout(holdTimerRef.current);
                holdRef.current = false;
                setPct(next);
                pctRef.current = next;
            }
            return;
        }
        setPct(next);
        pctRef.current = next;
    }, [levelAttr?.value, dragging]); // eslint-disable-line react-hooks/exhaustive-deps

    // Map a pointer's Y position within the pill to a 1–100% level (bottom = 1,
    // top = 100). Clamped to 1 so the slider never sends 0 — "off" is a separate
    // control; dragging to the floor means "dimmest", not "off".
    function _pctFromEvent(e) {
        const rect = pillRef.current?.getBoundingClientRect();
        if (!rect || !rect.height) return pctRef.current;
        const raw = ((rect.bottom - e.clientY) / rect.height) * 100;
        return Math.max(1, Math.min(100, Math.round(raw)));
    }

    function _setLevel(val) {
        setPct(val);
        pctRef.current = val;
    }

    function onPointerDown(e) {
        if (!online) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        draggingRef.current = true;
        setDragging(true);
        _setLevel(_pctFromEvent(e));
    }

    function onPointerMove(e) {
        if (!draggingRef.current) return;
        _setLevel(_pctFromEvent(e));
    }

    function onPointerUp(e) {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        try { e.currentTarget.releasePointerCapture?.(e.pointerId); } catch { /* not captured */ }
        handleRelease();
    }

    // Keyboard: arrows nudge ±1%, then commit on key release (role="slider").
    function onKeyDown(e) {
        if (!online) return;
        const step = e.key === 'ArrowUp' || e.key === 'ArrowRight' ?  1
                   : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        if (!draggingRef.current) { draggingRef.current = true; setDragging(true); }
        _setLevel(Math.max(1, Math.min(100, pctRef.current + step)));
    }

    function onKeyUp() {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        handleRelease();
    }

    function handleRelease() {
        // Set hold immediately — prevents server pushes from snapping the slider
        // back during the 250 ms debounce window before the command is sent.
        holdRef.current = true;
        setDragging(false);

        // Debounce: cancel any pending send and schedule a fresh one 250 ms out.
        // Rapid sequential drags collapse into a single command for the final position.
        clearTimeout(sendTimerRef.current);
        sendTimerRef.current = setTimeout(() => {
            // Stale-hold safety net: if the server hasn't confirmed within 3 s,
            // release the hold and snap to current server state.
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = setTimeout(() => {
                holdRef.current = false;
                const current = toPct(levelAttrRef.current);
                setPct(current);
                pctRef.current = current;
            }, 3000);

            const rawValue = percentToLevel(pctRef.current);
            send(COMMANDS.CLUSTER_TOGGLE, {
                cluster_cid: levelAttr.cluster_cid,
                command:     'MoveToLevel',
                value:       { level: rawValue },
            }).catch(_clearTimers); // on error, unblock immediately
        }, 250);
    }

    // Fill pill: a tall rounded track that fills from the bottom with the
    // brightness (amber) accent. The whole pill is the touch target — press or
    // drag anywhere sets the level. Custom pointer handlers replace the native
    // range input, so there's no −90° rotation hack and full styling control.
    const PILL_W = 35, PILL_H = 100;
    return (
        <div className="col items-center gap-sm">
            <div
                ref={pillRef}
                role="slider"
                aria-valuemin={1}
                aria-valuemax={100}
                aria-valuenow={pct}
                aria-disabled={!online}
                tabIndex={online ? 0 : -1}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onKeyDown={onKeyDown}
                onKeyUp={onKeyUp}
                style={{
                    position:      'relative',
                    width:         PILL_W,
                    height:        PILL_H,
                    flexShrink:    0,
                    borderRadius:  'var(--radius-pill)',
                    overflow:      'hidden',
                    background:    'var(--surface2)',
                    border:        '1px solid var(--border)',
                    cursor:        online ? 'pointer' : 'default',
                    opacity:       online ? 1 : 0.4,
                    touchAction:   'none',
                }}
            >
                <div
                    style={{
                        position:   'absolute',
                        left:       0,
                        right:      0,
                        bottom:     0,
                        height:     `${pct}%`,
                        background: 'var(--primary-value)',
                        // Animate server-pushed changes smoothly, but track the
                        // finger instantly while dragging.
                        transition: dragging ? 'none' : 'height var(--t)',
                    }}
                />
            </div>
            <span className="font-md dim">
                {pct}%
            </span>
        </div>
    );
}
