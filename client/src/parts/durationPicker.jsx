// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _durationPicker.jsx
// ============================================================================
// HH:MM:SS duration picker — three scroll wheels instead of typed fields. Used
// by the adhoc Timer card (pageDeviceDetail.jsx) and the Watch editor
// (pageWatchEdit.jsx) so both editors look and behave identically.
//
// Each wheel is an ordinary scroll container with CSS scroll-snap, so touch
// momentum, the desktop mouse wheel and the landing animation are all native —
// no drag maths, no gesture library. The value is simply whichever cell sits in
// the centre band once scrolling settles.
//
// Props:
//   value     — total seconds (number)
//   onChange  — fn(total_seconds)
//   maxHours  — upper bound for the hours wheel (default 23)
// ============================================================================

import { useEffect, useMemo, useRef } from 'react';
import { useT }                       from '../context/I18nContext.jsx';
import styles                         from './durationPicker.module.css';

// Quiet time after the last scroll event before the centre cell is committed.
// Long enough to sit out the gaps in a slowing momentum flick, short enough
// that a deliberate nudge feels immediate.
const SETTLE_MS = 150;

function pad2(n) {
    return n < 10 ? '0' + n : String(n);
}

// One wheel over the values min..max. Internally it is cell-indexed — the module
// CSS is laid out so that cell n sits at scroll offset n * cellSize — so the
// value is mapped to an index (value - min) at the two edges and everything
// between stays the simple arithmetic it always was.
//
// Generalized because a wheel is a wheel: the timer picker spins hours, minutes
// and seconds; the routine value input spins a thermostat setpoint over the
// range the device reports. `format` is what tells them apart (two-digit clock
// parts vs a plain number).
//
// Every wheel spins SIDEWAYS, and that is not decoration: these land in forms
// and sheets that scroll, where an up/down wheel and the page want the same
// flick — and the page usually wins, leaving a control that feels broken. A
// duration is three of them stacked, each captioned to its left, rather than
// three columns under three captions.
//
// Stays private — the geometry it depends on (--wheel-cell and friends) is
// declared on .picker, so a bare Wheel mounted anywhere else collapses. Callers
// outside this file use ValueWheel below, which brings the wrapper with it.
function Wheel({ value, min = 0, max, label, ariaLabel, onCommit, format = pad2 }) {
    const scrollRef = useRef(null);
    const settleRef = useRef(null);

    const count = Math.max(0, max - min);
    const idx   = Math.min(count, Math.max(0, value - min));

    const options = useMemo(
        () => Array.from({ length: count + 1 }, (_, i) => min + i),
        [count, min],
    );

    // Measured rather than assumed: the cell size is a rem value in the module
    // CSS, so it follows the user's font size.
    function cellSize(el) {
        const first = el.firstElementChild;
        return first ? first.getBoundingClientRect().width : 0;
    }

    function scrollTo(idx, behavior) {
        const el = scrollRef.current;
        const w  = el ? cellSize(el) : 0;
        if (w) el.scrollTo({ left: idx * w, behavior });
    }

    // Park the centre band on `value` whenever it changes from the outside
    // (initial mount, a preset button, the parent clearing the field).
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const w = cellSize(el);
        // Already within half a cell of the target — leave it alone rather than
        // yanking the wheel out from under a settling flick.
        if (!w || Math.abs(el.scrollLeft - idx * w) < w / 2) return;
        scrollTo(idx, 'auto');
    }, [idx]);

    // Commit only once the wheel has stopped. A programmatic scroll lands exactly
    // on value * cellSize, so it resolves to the value we already hold and no
    // spurious onCommit escapes — no "is this my own scroll?" flag needed.
    function handleScroll() {
        clearTimeout(settleRef.current);
        settleRef.current = setTimeout(() => {
            const el = scrollRef.current;
            if (!el) return;
            const w = cellSize(el);
            if (!w) return;
            const landed = Math.min(count, Math.max(0, Math.round(el.scrollLeft / w)));
            if (min + landed !== value) onCommit(min + landed);
        }, SETTLE_MS);
    }

    useEffect(() => () => clearTimeout(settleRef.current), []);

    function select(next_value) {
        const next = Math.min(max, Math.max(min, next_value));
        scrollTo(next - min, 'smooth');
        if (next !== value) onCommit(next);
    }

    // The wheel is the single focus stop (a spinbutton), not its cells — 60 tab
    // stops per wheel would be unusable. Both arrow pairs step it: left/right
    // points along the wheel and is the obvious one to press, and up/down costs
    // nothing to honour.
    function handleKeyDown(e) {
        let next;
        if      (e.key === 'ArrowUp'   || e.key === 'ArrowLeft')  next = value - 1;
        else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = value + 1;
        else if (e.key === 'PageUp')    next = value - 10;
        else if (e.key === 'PageDown')  next = value + 10;
        else if (e.key === 'Home')      next = min;
        else if (e.key === 'End')       next = max;
        else return;
        e.preventDefault();
        select(next);
    }

    return (
        <div className={styles.column}>
            {label && <span className={`${styles.label} font-sm dim`}>{label}</span>}
            {/* The band belongs to the wheel it marks, so it is positioned
                against the track rather than the picker — three stacked wheels
                each get their own centre rules with no extra bookkeeping. */}
            <div className={styles.track}>
                <div className={styles.band} aria-hidden="true" />
                <div
                    ref={scrollRef}
                    className={styles.wheel}
                    onScroll={handleScroll}
                    onKeyDown={handleKeyDown}
                    tabIndex={0}
                    role="spinbutton"
                    aria-label={ariaLabel}
                    aria-valuemin={min}
                    aria-valuemax={max}
                    aria-valuenow={value}
                    aria-valuetext={format(value)}
                >
                    {/* Cells are decoration — the spinbutton above carries the
                        value for assistive tech, so they stay out of the
                        accessibility tree rather than reading out all 60. */}
                    {options.map(n => (
                        <div
                            key={n}
                            className={`${styles.row} ${n === value ? styles.rowSelected : ''}`}
                            onClick={() => select(n)}
                            aria-hidden="true"
                        >
                            {format(n)}
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}

/**
 * A single wheel over a plain numeric range — one value, not a duration.
 *
 * Dialling a thermostat setpoint between the limits the device reports is the
 * same gesture as dialling minutes, so it is the same wheel rather than a
 * second implementation of scroll-snap and momentum. Brings the .picker wrapper
 * (which declares the geometry) with it, so it can be dropped into any form
 * field.
 *
 * It carries NO caption of its own. The duration picker's wheels need one each
 * because three of them stand stacked and only the words tell hours from
 * seconds; this one is a single wheel under a field title that already names it
 * and its unit, so a "%" beside it would just say "%" twice.
 *
 * @param {number}   value
 * @param {number}   min
 * @param {number}   max
 * @param {string}   [ariaLabel]
 * @param {Function} onChange   fn(value)
 */
export function ValueWheel({ value, min, max, ariaLabel, onChange }) {
    return (
        <div className={styles.picker}>
            <Wheel
                value={value}
                min={min}
                max={max}
                ariaLabel={ariaLabel}
                format={String}
                onCommit={onChange}
            />
        </div>
    );
}

export default function DurationPicker({ value, onChange, maxHours = 23 }) {
    const { t } = useT();

    const total = Math.max(0, Math.floor(Number(value) || 0));
    const hrs   = Math.min(maxHours, Math.floor(total / 3600));
    const mins  = Math.floor((total % 3600) / 60);
    const secs  = total % 60;

    function emit(h, m, s) {
        onChange(h * 3600 + m * 60 + s);
    }

    return (
        <div className={styles.picker}>
            <Wheel
                value={hrs} max={maxHours}
                label={t('duration.hours')} ariaLabel={t('duration.aria_hours')}
                onCommit={h => emit(h, mins, secs)}
            />
            <Wheel
                value={mins} max={59}
                label={t('duration.minutes')} ariaLabel={t('duration.aria_minutes')}
                onCommit={m => emit(hrs, m, secs)}
            />
            <Wheel
                value={secs} max={59}
                label={t('duration.seconds')} ariaLabel={t('duration.aria_seconds')}
                onCommit={s => emit(hrs, mins, s)}
            />
        </div>
    );
}
