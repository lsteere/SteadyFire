// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _durationPicker.jsx
// ============================================================================
// HH:MM:SS duration picker — three small two-digit fields shaped like the
// "specific time" input. Used by the adhoc Timer card (pageServiceDetail.jsx) and
// the Watch editor (pageWatchEdit.jsx) so both editors look and behave
// identically.
//
// Props:
//   value     — total seconds (number)
//   onChange  — fn(total_seconds)
//   maxHours  — upper bound for the hours field (default 23)
// ============================================================================

import { useState, useEffect } from 'react';

function pad2(n) {
    return n < 10 ? '0' + n : String(n);
}

function Field({ value, max, onCommit }) {
    // Local string state so the user can clear the field while typing without
    // it snapping back to "00" mid-edit. Parent gets the numeric value on
    // every keystroke that resolves to a clean integer.
    const [text, setText]       = useState(pad2(value));
    const [focused, setFocused] = useState(false);

    // Re-sync from the prop ONLY when the field isn't being edited. Doing it
    // unconditionally re-pads the value (e.g. "5" → "05") on the keystroke that
    // commits it, which then overflows maxLength and blocks the second digit.
    useEffect(() => {
        if (!focused) setText(pad2(value));
    }, [value, focused]);

    function handleChange(e) {
        const raw = e.target.value.replace(/\D/g, '').slice(0, 2);
        setText(raw);
        if (raw === '') return;
        const n = Math.min(max, parseInt(raw, 10));
        onCommit(n);
    }

    function handleFocus(e) {
        setFocused(true);
        // Select all so the first keystroke replaces the padded "00"/"0X" display
        // instead of appending to it and overflowing maxLength.
        e.target.select();
    }

    function handleBlur() {
        setFocused(false);
        if (text === '') {
            onCommit(0);
            setText('00');
        } else {
            setText(pad2(Math.min(max, parseInt(text, 10) || 0)));
        }
    }

    return (
        <input
            className="input"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={2}
            value={text}
            onChange={handleChange}
            onFocus={handleFocus}
            onBlur={handleBlur}
            style={{
                width:        '3rem',
                textAlign:    'center',
                fontVariantNumeric: 'tabular-nums',
            }}
        />
    );
}

export default function DurationPicker({ value, onChange, maxHours = 23 }) {
    const total = Math.max(0, Math.floor(Number(value) || 0));
    const hrs   = Math.min(maxHours, Math.floor(total / 3600));
    const mins  = Math.floor((total % 3600) / 60);
    const secs  = total % 60;

    function emit(h, m, s) {
        onChange(h * 3600 + m * 60 + s);
    }

    return (
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 'var(--space-8)' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-2)' }}>
                <Field value={hrs}  max={maxHours} onCommit={h => emit(h, mins, secs)} />
                <span className="font-sm dim">hours</span>
            </div>
            <span style={{ paddingBottom: 'var(--space-24)', fontWeight: 'var(--font-weight-semibold)' }}>:</span>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-2)' }}>
                <Field value={mins} max={59} onCommit={m => emit(hrs, m, secs)} />
                <span className="font-sm dim">min</span>
            </div>
            <span style={{ paddingBottom: 'var(--space-24)', fontWeight: 'var(--font-weight-semibold)' }}>:</span>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-2)' }}>
                <Field value={secs} max={59} onCommit={s => emit(hrs, mins, s)} />
                <span className="font-sm dim">sec</span>
            </div>
        </div>
    );
}
