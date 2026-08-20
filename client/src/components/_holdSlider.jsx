// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _holdSlider.jsx
// ============================================================================
// The gesture and commit engine behind every slider that sets a value ON A
// DEVICE. Not a look — a set of behaviours that a slider talking to something
// across a network has to have, and that a slider talking to local state does
// not:
//
//   · optimistic local state, so the track follows the finger and not the round
//     trip
//   · a HOLD from the moment a command is sent until the device echoes a
//     matching value, so an in-flight change cannot be snapped backwards by a
//     report describing the world before it
//   · a 250 ms debounce, so a drag across the range is one command and not forty
//   · a 3 s net, so a device that never echoes releases the hold instead of
//     freezing the control
//   · pointer capture, so a finger that leaves the track keeps dragging it
//   · a keyboard path, because a slider that only answers to a pointer is not
//     an input
//
// ★ THIS EXISTS SO THERE IS ONE COPY. Every one of the above was learned on the
// brightness slider, and the colour-temperature slider needs all six for
// identical reasons. Two copies would be two sets of timers to keep in step,
// and the second copy is where the 3 s net quietly goes missing.
//
// What a caller brings is what actually differs: the units, the track's paint,
// the label, and the command. The engine never knows what it is setting.
// ============================================================================

import { useState, useEffect, useRef } from 'react';

/**
 * The geometry of a slider STACKED in the service hero, where two of them sit
 * one above the other and have to line up. Named once because "line up" is a
 * relationship between two components, and a relationship written down twice is
 * one that drifts the first time either number is tuned.
 *
 * The length is a CSS expression, not a pixel count: the track has to be long
 * enough to be worth dragging on a desktop and still fit inside a phone without
 * pushing the page sideways.
 */
export const STACKED_SLIDER = {
    orientation: 'horizontal',
    // The subtraction is the value label, which sits to the LEFT of the track
    // and so eats into the width the track may take. Without it a phone gets a
    // sideways scroll, which is the recurring way this page goes wrong.
    length:      'min(360px, calc(78vw - 3rem))',
    thickness:   32,
};

/**
 * @param {object}   props
 * @param {number}   props.value        - the device's current value, in the caller's units
 * @param {number}   props.min          - lowest value a GESTURE may produce
 * @param {number}   props.max          - highest value a gesture may produce
 * @param {number}   [props.floor]      - lowest value that may be DISPLAYED; defaults to min.
 *                                        ⚠ Not the same question as min. Brightness reads 0
 *                                        when the lamp is off and must show it, while dragging
 *                                        to the bottom means "dimmest" and never sends 0 —
 *                                        "off" belongs to the power button.
 * @param {number}   [props.step]       - keyboard nudge, in the caller's units
 * @param {Function} [props.tolerance]  - (sent) => how far an echo may land from what was sent
 *                                        and still count as confirmation. A unit that does not
 *                                        survive its own round trip needs this: Kelvin is stored
 *                                        on the wire as reciprocal mireds, so asking for 3000
 *                                        comes back as 3003 and an exact test would hold forever.
 * @param {boolean}  props.online
 * @param {string}   [props.orientation]- 'vertical' (default) or 'horizontal'
 * @param {number|string} [props.length] - size along the axis of travel: a px number,
 *                                        or any CSS length ('min(360px, 78vw)') for a
 *                                        track that has to fit a phone
 * @param {number}   [props.thickness]  - px across it
 * @param {object}   [props.trackStyle] - extra CSS for the track (a gradient, usually)
 * @param {Function} [props.renderFill] - ({ pct, dragging }) => JSX drawn inside the track
 * @param {Function} props.format       - (value) => the text under the track
 * @param {Function} props.onCommit     - (value) => Promise; the command itself
 * @param {string}   [props.ariaLabel]
 */
export function HoldSlider({
    value, min, max, floor, step = 1, tolerance = () => 1,
    online, orientation = 'vertical', length = 100, thickness = 35,
    trackStyle, renderFill, format, onCommit, ariaLabel,
}) {
    const display_floor = floor ?? min;
    const vertical      = orientation === 'vertical';

    const clampRead    = v => Math.max(display_floor, Math.min(max, Math.round(Number(v ?? display_floor))));
    const clampGesture = v => Math.max(min, Math.min(max, Math.round(v)));

    const [val,      setVal]      = useState(() => clampRead(value));
    const [dragging, setDragging] = useState(false);
    const valRef                  = useRef(val);

    // The track element (for pointer→value geometry) and a synchronous drag flag
    // the pointer handlers read without waiting for a re-render.
    const trackRef    = useRef(null);
    const draggingRef = useRef(false);

    // True from the moment a command is fired until the device echoes a matching
    // value — see the header.
    const holdRef      = useRef(false);
    const sendTimerRef = useRef(null);
    const holdTimerRef = useRef(null);

    // Always-current ref so setTimeout callbacks are never stale.
    const valueRef = useRef(value);
    useEffect(() => { valueRef.current = value; });

    function _clearTimers() {
        clearTimeout(sendTimerRef.current);
        clearTimeout(holdTimerRef.current);
        holdRef.current = false;
    }

    useEffect(() => () => _clearTimers(), []); // eslint-disable-line react-hooks/exhaustive-deps

    // Stay in sync with device-pushed updates when the user is not dragging.
    useEffect(() => {
        if (dragging) return;
        const next = clampRead(value);
        if (holdRef.current) {
            if (Math.abs(next - valRef.current) <= tolerance(valRef.current)) {
                clearTimeout(holdTimerRef.current);
                holdRef.current = false;
                setVal(next);
                valRef.current = next;
            }
            return;
        }
        setVal(next);
        valRef.current = next;
    }, [value, dragging]); // eslint-disable-line react-hooks/exhaustive-deps

    /** Pointer position within the track → a value. Bottom/left is min. */
    function _valueFromEvent(e) {
        const rect = trackRef.current?.getBoundingClientRect();
        if (!rect) return valRef.current;
        const span = vertical ? rect.height : rect.width;
        if (!span) return valRef.current;
        const f = vertical
            ? (rect.bottom - e.clientY) / span
            : (e.clientX - rect.left) / span;
        return clampGesture(min + f * (max - min));
    }

    function _set(v) {
        setVal(v);
        valRef.current = v;
    }

    function onPointerDown(e) {
        if (!online) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        draggingRef.current = true;
        setDragging(true);
        _set(_valueFromEvent(e));
    }

    function onPointerMove(e) {
        if (!draggingRef.current) return;
        _set(_valueFromEvent(e));
    }

    function onPointerUp(e) {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        try { e.currentTarget.releasePointerCapture?.(e.pointerId); } catch { /* not captured */ }
        handleRelease();
    }

    // Arrows nudge by one step, then commit on key release (role="slider").
    function onKeyDown(e) {
        if (!online) return;
        const dir = e.key === 'ArrowUp'   || e.key === 'ArrowRight' ?  1
                  : e.key === 'ArrowDown' || e.key === 'ArrowLeft'  ? -1 : 0;
        if (!dir) return;
        e.preventDefault();
        if (!draggingRef.current) { draggingRef.current = true; setDragging(true); }
        _set(clampGesture(valRef.current + dir * step));
    }

    function onKeyUp() {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        handleRelease();
    }

    function handleRelease() {
        // Set the hold immediately — a device report arriving during the 250 ms
        // debounce would otherwise snap the track back before the command that
        // supersedes it has even been sent.
        holdRef.current = true;
        setDragging(false);

        clearTimeout(sendTimerRef.current);
        sendTimerRef.current = setTimeout(() => {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = setTimeout(() => {
                holdRef.current = false;
                const current = clampRead(valueRef.current);
                setVal(current);
                valRef.current = current;
            }, 3000);

            onCommit(valRef.current)?.catch?.(_clearTimers); // on error, unblock immediately
        }, 250);
    }

    const pct = max === min ? 0 : ((val - min) / (max - min)) * 100;

    return (
        // The value sits to the LEFT of the track, turned to read bottom-to-top.
        // Below the track it cost a line of height per slider, which is what
        // made two of them stacked feel tall; beside it, it costs a little width
        // the track has already been told about.
        //
        // ⚠ vertical-rl PLUS a half turn, not sideways-lr. sideways-lr reads
        // bottom-to-top on its own and is the honest way to say this, but it is
        // still not in Chrome or Safari — the rotation is the portable spelling.
        <div className="row gap-sm">
            <span
                className="font-md dim"
                style={{
                    writingMode: 'vertical-rl',
                    transform:   'rotate(180deg)',
                    lineHeight:  1,
                    // In a vertical writing mode the span's WIDTH is one line
                    // box, so "54%" and "2959K" are equally wide however long
                    // they read — the two stacked tracks start at the same left
                    // edge without anything being pinned. flex-shrink guards the
                    // one case that would break it: a narrow viewport squeezing
                    // the label instead of the track it was sized around.
                    flexShrink:  0,
                    textAlign:   'center',
                }}
            >
                {format(val)}
            </span>
            <div
                ref={trackRef}
                role="slider"
                aria-label={ariaLabel}
                aria-valuemin={min}
                aria-valuemax={max}
                aria-valuenow={val}
                aria-disabled={!online}
                tabIndex={online ? 0 : -1}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onKeyDown={onKeyDown}
                onKeyUp={onKeyUp}
                style={{
                    position:     'relative',
                    width:        vertical ? thickness : length,
                    height:       vertical ? length    : thickness,
                    flexShrink:   0,
                    // Squared off, not pilled: the fill and the thumb are
                    // clipped by this radius (overflow: hidden below), so the
                    // track's corners are the only place either shape is set.
                    borderRadius: 'var(--radius-sm)',
                    overflow:     'hidden',
                    background:   'var(--surface2)',
                    border:       '1px solid var(--border)',
                    cursor:       online ? 'pointer' : 'default',
                    opacity:      online ? 1 : 0.4,
                    touchAction:  'none',
                    ...trackStyle,
                }}
            >
                {renderFill?.({ pct, dragging, vertical })}
            </div>
        </div>
    );
}

export default HoldSlider;
