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

// One wheel. `value` is an index into 0..max, which is also the row number —
// the module CSS is laid out so that row n is centred at scrollTop = n * rowHeight.
function Wheel({ value, max, label, ariaLabel, onCommit }) {
    const scrollRef = useRef(null);
    const settleRef = useRef(null);

    const options = useMemo(
        () => Array.from({ length: max + 1 }, (_, i) => i),
        [max],
    );

    // Measured rather than assumed: the row height is a rem value in the module
    // CSS, so it follows the user's font size.
    function rowHeight(el) {
        const first = el.firstElementChild;
        return first ? first.getBoundingClientRect().height : 0;
    }

    function scrollTo(idx, behavior) {
        const el = scrollRef.current;
        const h  = el ? rowHeight(el) : 0;
        if (h) el.scrollTo({ top: idx * h, behavior });
    }

    // Park the centre band on `value` whenever it changes from the outside
    // (initial mount, a preset button, the parent clearing the field).
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const h = rowHeight(el);
        // Already within half a row of the target — leave it alone rather than
        // yanking the wheel out from under a settling flick.
        if (!h || Math.abs(el.scrollTop - value * h) < h / 2) return;
        scrollTo(value, 'auto');
    }, [value]);

    // Commit only once the wheel has stopped. A programmatic scroll lands exactly
    // on value * rowHeight, so it resolves to the value we already hold and no
    // spurious onCommit escapes — no "is this my own scroll?" flag needed.
    function handleScroll() {
        clearTimeout(settleRef.current);
        settleRef.current = setTimeout(() => {
            const el = scrollRef.current;
            if (!el) return;
            const h = rowHeight(el);
            if (!h) return;
            const idx = Math.min(max, Math.max(0, Math.round(el.scrollTop / h)));
            if (idx !== value) onCommit(idx);
        }, SETTLE_MS);
    }

    useEffect(() => () => clearTimeout(settleRef.current), []);

    function select(idx) {
        const next = Math.min(max, Math.max(0, idx));
        scrollTo(next, 'smooth');
        if (next !== value) onCommit(next);
    }

    // The wheel is the single focus stop (a spinbutton), not its rows — 60 tab
    // stops per column would be unusable.
    function handleKeyDown(e) {
        let next;
        if      (e.key === 'ArrowUp')   next = value - 1;
        else if (e.key === 'ArrowDown') next = value + 1;
        else if (e.key === 'PageUp')    next = value - 10;
        else if (e.key === 'PageDown')  next = value + 10;
        else if (e.key === 'Home')      next = 0;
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
                aria-valuemin={0}
                aria-valuemax={max}
                aria-valuenow={value}
                aria-valuetext={pad2(value)}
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
                        {pad2(n)}
                    </div>
                ))}
            </div>
            <span className="font-sm dim">{label}</span>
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
