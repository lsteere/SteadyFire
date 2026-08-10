// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _durationPicker.jsx
// ============================================================================
// HH:MM:SS duration picker — three scroll wheels instead of typed fields. Used
// by the adhoc Timer card (pageServiceDetail.jsx) and the Watch editor
// (pageWatchEdit.jsx) so both editors look and behave identically.
//
// Each wheel is an ordinary scroll container with CSS scroll-snap, so touch
// momentum, the desktop mouse wheel and the landing animation are all native —
// no drag maths, no gesture library. The value is simply whichever row sits in
// the centre band once scrolling settles.
//
// Props:
//   value     — total seconds (number)
//   onChange  — fn(total_seconds)
//   maxHours  — upper bound for the hours wheel (default 23)
// ============================================================================

import { useEffect, useMemo, useRef } from 'react';
import { useT }                       from '../context/I18nContext.jsx';
import styles                         from './_durationPicker.module.css';

// Quiet time after the last scroll event before the centre row is committed.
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
// `axis` rotates the whole control: 'y' scrolls up/down, 'x' left/right. It is
// one word here and one CSS class because the geometry is the same identity
// either way — measuring the first cell along the scroll axis, rounding the
// offset to the nearest one. Two components would have been two copies of the
// settle-and-snap logic that is the only hard part.
//
// Stays private — the geometry it depends on (--wheel-row and friends) is
// declared on .picker, so a bare Wheel mounted anywhere else collapses. Callers
// outside this file use ValueWheel below, which brings the wrapper with it.
function Wheel({ value, min = 0, max, label, ariaLabel, onCommit, format = pad2, axis = 'y' }) {
    const scrollRef = useRef(null);
    const settleRef = useRef(null);

    const sideways = axis === 'x';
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
        if (!first) return 0;
        const box = first.getBoundingClientRect();
        return sideways ? box.width : box.height;
    }

    // How far the wheel is scrolled, along whichever axis it spins.
    function offsetOf(el) {
        return sideways ? el.scrollLeft : el.scrollTop;
    }

    function scrollTo(idx, behavior) {
        const el = scrollRef.current;
        const h  = el ? cellSize(el) : 0;
        if (h) el.scrollTo({ [sideways ? 'left' : 'top']: idx * h, behavior });
    }

    // Park the centre band on `value` whenever it changes from the outside
    // (initial mount, a preset button, the parent clearing the field).
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const h = cellSize(el);
        // Already within half a cell of the target — leave it alone rather than
        // yanking the wheel out from under a settling flick.
        if (!h || Math.abs(offsetOf(el) - idx * h) < h / 2) return;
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
            const h = cellSize(el);
            if (!h) return;
            const landed = Math.min(count, Math.max(0, Math.round(offsetOf(el) / h)));
            if (min + landed !== value) onCommit(min + landed);
        }, SETTLE_MS);
    }

    useEffect(() => () => clearTimeout(settleRef.current), []);

    function select(next_value) {
        const next = Math.min(max, Math.max(min, next_value));
        scrollTo(next - min, 'smooth');
        if (next !== value) onCommit(next);
    }

    // The wheel is the single focus stop (a spinbutton), not its rows — 60 tab
    // stops per column would be unusable. Both arrow pairs step it whichever way
    // it spins: the key that points along the wheel is the obvious one to press,
    // and the other pair costs nothing to honour.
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
                {/* Rows are decoration — the spinbutton above carries the value
                    for assistive tech, so they stay out of the accessibility tree
                    rather than reading out all 60 of them. */}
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
            {label && <span className="font-sm dim">{label}</span>}
        </div>
    );
}

/**
 * A single wheel over a plain numeric range — one value, not a duration.
 *
 * Dialling a thermostat setpoint between the limits the device reports is the
 * same gesture as dialling minutes, so it is the same wheel rather than a
 * second implementation of scroll-snap and momentum. Brings the .picker wrapper
 * (which declares the geometry) and the centre band with it, so it can be
 * dropped into any form field.
 *
 * It spins SIDEWAYS, and that is not decoration: this one lands in ordinary
 * form fields on pages that scroll, where an up/down wheel and the page want the
 * same flick — and the page usually wins, leaving a control that feels broken.
 * The duration picker keeps its vertical wheels; it lives in a modal that
 * scrolls nowhere.
 *
 * It carries NO caption of its own. The duration picker's wheels need one each
 * because three of them stand side by side and only the words tell hours from
 * seconds; this one is a single wheel under a field title that already names it
 * and its unit, so a "%" beneath it would just say "%" twice.
 *
 * @param {number}   value
 * @param {number}   min
 * @param {number}   max
 * @param {string}   [ariaLabel]
 * @param {Function} onChange   fn(value)
 */
export function ValueWheel({ value, min, max, ariaLabel, onChange }) {
    return (
        <div className={`${styles.picker} ${styles.horizontal}`}>
            <div className={styles.band} aria-hidden="true" />
            <Wheel
                value={value}
                min={min}
                max={max}
                ariaLabel={ariaLabel}
                format={String}
                axis="x"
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
            <div className={styles.band} aria-hidden="true" />

            <Wheel
                value={hrs} max={maxHours}
                label={t('duration.hours')} ariaLabel={t('duration.aria_hours')}
                onCommit={h => emit(h, mins, secs)}
            />
            <span className={styles.separator}>:</span>
            <Wheel
                value={mins} max={59}
                label={t('duration.minutes')} ariaLabel={t('duration.aria_minutes')}
                onCommit={m => emit(hrs, m, secs)}
            />
            <span className={styles.separator}>:</span>
            <Wheel
                value={secs} max={59}
                label={t('duration.seconds')} ariaLabel={t('duration.aria_seconds')}
                onCommit={s => emit(hrs, mins, s)}
            />
        </div>
    );
}
