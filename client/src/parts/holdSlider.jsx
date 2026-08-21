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
import { IncreaseIcon, DecreaseIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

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
    length:      'min(360px, 78vw)',
    thickness:   32,
};

/**
 * The transition every slider on this page asks a device for: none.
 *
 * A HoldSlider holds its position from the send until the device echoes a
 * matching value, so how fast the device gets there is not a decoration — a
 * lamp that fades over its own stored default leaves the control held for the
 * length of the fade, and a slow enough default lets the 3 s net expire and
 * snap the track back. 0 is the spec's "as fast as possible", which is also
 * what makes the echo arrive at once.
 *
 * transition_ms, not transitionTime: the duration crosses the wire in the unit
 * the system speaks, and Matter's tenths-of-a-second belong to Matter.js.
 * Ramping on PURPOSE — a curve waking a room slowly — is a different question
 * and names its own duration.
 */
export const AT_ONCE = { transition_ms: 0 };

/**
 * How far one press of the − / + buttons moves the value: 5% OF THE RANGE, not
 * 5% of the value.
 *
 * ★ A FRACTION OF THE RANGE IS THE ONLY RULE THAT FITS BOTH SLIDERS. Brightness
 * is 1–100, so five percent of the range IS five percentage points and reads
 * exactly as "5%" is meant. Kelvin is not a percentage of anything a person
 * thinks in — its range is whatever the lamp's two physical limits happen to be
 * — and 5% of the VALUE there would step 100 K at the warm end and 325 K at the
 * cool end, so the same button would mean different things depending on where
 * it was pressed. Off the range, one press is one twentieth of the track on
 * every slider, which is what the button is depicting.
 *
 * Not the `step` prop: that is the KEYBOARD's fine adjustment, deliberately
 * small (a Kelvin arrow-key nudge is 50 K), and a thumb on a phone is not doing
 * the same job as an arrow key on a desk.
 */
const NUDGE_FRACTION = 0.05;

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
/**
 * The white marker that rides a painted track — a renderFill both sliders pass
 * straight through.
 *
 * A track showing a gradient cannot also show a fill: the gradient IS the
 * information, and covering half of it hides the half the value is being read
 * against. So the value is a line across the track rather than a filled
 * portion of it, and since both the brightness ramp and the Kelvin scale are
 * read that way, there is one marker rather than two that drift.
 *
 * White with a dark hairline, because it has to stay visible at both ends of
 * both gradients — a marker tuned to one end disappears at the other.
 */
export function trackThumb({ pct, dragging, vertical }) {
    return (
        <div
            style={{
                position: 'absolute',
                ...(vertical
                    ? { left: 0, right: 0, bottom: `${pct}%`, height: 3,
                        transform: 'translateY(50%)',
                        transition: dragging ? 'none' : 'bottom var(--t)' }
                    : { top: 0, bottom: 0, left: `${pct}%`, width: 3,
                        transform: 'translateX(-50%)',
                        transition: dragging ? 'none' : 'left var(--t)' }),
                background:    '#fff',
                boxShadow:     '0 0 0 1px rgba(0,0,0,0.5)',
                pointerEvents: 'none',
            }}
        />
    );
}

export function HoldSlider({
    value, min, max, floor, step = 1, tolerance = () => 1,
    online, orientation = 'vertical', length = 100, thickness = 35,
    trackStyle, renderFill, label, format, onCommit, ariaLabel,
}) {
    const { t }         = useT();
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

    // One press of a nudge button. Deliberately the SAME release path as a drag
    // and a key: the 250 ms debounce that turns a drag into one command turns a
    // flurry of taps into one command too, and the hold that follows it is what
    // stops the track flicking back to the old value between the press and the
    // device's answer. A second way to send would be a second set of timers.
    function nudge(dir) {
        if (!online) return;
        _set(clampGesture(valRef.current + dir * Math.max(1, Math.round((max - min) * NUDGE_FRACTION))));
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

    // The − / + buttons. A render helper rather than a component, exactly like
    // trackThumb above: a nested component would be a new type on every render
    // and would drop focus mid-press.
    const nudgeButton = (dir) => (
        <button
            type="button"
            className="btn btn-icon"
            disabled={!online}
            aria-label={t(dir > 0 ? 'slider.increase' : 'slider.decrease', { label: label ?? '' }).trim()}
            onClick={() => nudge(dir)}
        >
            {dir > 0 ? <IncreaseIcon size={ICON_SIZE_SM} /> : <DecreaseIcon size={ICON_SIZE_SM} />}
        </button>
    );

    return (
        // gap-xs, not the default sm: the caption is the track's own value, and
        // a label that belongs to one thing sits closer to it than the stack of
        // controls sits to each other (that gap is space-md, one level up).
        <div className="col items-center gap-xs">
            {/* ★ THE ROW IS THE WIDTH, NOT THE TRACK. The buttons sit INSIDE the
                length the caller asked for and the track takes what is left, so
                a slider still measures what STACKED_SLIDER says it does — two
                stacked sliders line up, and neither grows past the edge of a
                phone by the width of two buttons.
                The increase button sits where the value is HIGHEST: the right
                end of a horizontal track, the top of a vertical one, which is
                the same end the gradient runs to. */}
            <div
                className={vertical ? 'col items-center gap-xs' : 'row items-center gap-xs'}
                style={vertical ? undefined : { width: length }}
            >
                {nudgeButton(vertical ? 1 : -1)}
                <div
                    ref={trackRef}
                    role="slider"
                    aria-label={ariaLabel ?? label}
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
                        // Along the axis the track FILLS what the buttons leave;
                        // across it, the caller's thickness.
                        ...(vertical
                            ? { width: thickness, height: length, flexShrink: 0 }
                            : { flex: '1 1 auto', minWidth: 0, height: thickness }),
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
                {nudgeButton(vertical ? -1 : 1)}
            </div>
            {/* The quantity's NAME, then its value — "Brightness 45%". A number
                on its own under a track says what it is only to someone who
                already knows which track they are looking at, and two stacked
                sliders are exactly the case where they might not. */}
            <span className="font-md dim">
                {label ? `${label} ${format(val)}` : format(val)}
            </span>
        </div>
    );
}

export default HoldSlider;
