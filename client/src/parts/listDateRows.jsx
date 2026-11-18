// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// listDateRows.jsx
// ============================================================================
// A list of reminder rows with each overlap's warning laid OVER the pair,
// centred across their two rows (user, 2026-11-17) — not a line inside one of
// them. Coming Up on Home and every day on the Reminders tab draw their rows
// through this, so the two places cannot come to show an overlap differently.
//
// The rows are one grid column, a grid row each; a warning spans the rows of
// the two reminders it names. Which of the pair carries a warning is
// utils/dates.js overlapNotes'; a warning whose other reminder is not in this
// list (Coming Up shows each on its own notice) cannot be centred on it, so it
// stays inside its own row, where it always was.
//
// OverlapMark is the warning's backing — a pill of the card's colour, amber,
// letting taps through — shared with the calendar, which lays the glyph over
// two bars the same way.
// ============================================================================

import { OverlapNote } from './rowDate.jsx';
import styles          from './listDateRows.module.css';

export function OverlapMark({ style, children }) {
    return <span className={`${styles.overlapMark} text-warning`} style={style}>{children}</span>;
}

// rows: in list order. notes: overlapNotes' Map. day: only the warnings for
// the times that cross on this day (a Reminders tab day), or every one.
// renderRow(R_, overlaps): the row, given the warnings it must still carry.
export default function DateRowList({ rows, notes, day, renderRow, className = '' }) {
    const at = new Map(rows.map((R_, i) => [R_.key, i]));
    const marks = [];
    const inRow = new Map();
    for (const R_ of rows) {
        for (const N_ of notes?.get(R_.key) ?? []) {
            if (day && !N_.days.includes(day)) continue;
            const i = at.get(R_.key), j = at.get(N_.other.key);
            if (j == null) {
                inRow.set(R_.key, [...(inRow.get(R_.key) ?? []), N_.other]);
                continue;
            }
            marks.push({ key: `${R_.key}|${N_.other.key}`, other: N_.other,
                         from: Math.min(i, j), to: Math.max(i, j) });
        }
    }
    return (
        <div className={`${styles.dateRows} ${className}`}>
            {rows.map((R_, i) => (
                <div key={R_.key} className="min-w-0" style={{ gridRow: i + 1 }}>
                    {renderRow(R_, inRow.get(R_.key))}
                </div>
            ))}
            {marks.map(M_ => (
                <OverlapMark key={M_.key} style={{ gridRow: `${M_.from + 1} / ${M_.to + 2}` }}>
                    <OverlapNote others={[M_.other]} />
                </OverlapMark>
            ))}
        </div>
    );
}
