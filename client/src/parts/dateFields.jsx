// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _dateFields.jsx
// ============================================================================
// The three boxes a person types a calendar date into — month, day, and an
// optional year. Worn by the Special Dates editor and by a schedule's
// "specific date" recurrence, which had a copy each.
//
// ⚠ IT EMITS A NUMBER, or null for an empty box — never the raw string. A
// schedule's recurrence is stored as a JSON blob and matched with strict
// comparisons (ScheduleAllow._dayQualifies: `(day.getMonth() + 1) !==
// recurrence.month`), so a string that reached the wire would produce a rule
// that never fires on any day and reports nothing wrong. Parsing here means no
// caller can be handed the shape that does that.
//
// What an EMPTY box means is still the caller's to answer, because the two
// disagree: the schedule editor falls back to 1 (a recurrence must name a day),
// while Special Dates leaves it empty and lets its own save refuse. A blank
// year means "every year" to both, which is why its placeholder is a prop —
// one says "Year", the other "Year (any)".
//
// MM/DD is deliberately still hardcoded, and is more than an untranslated
// string: the ORDER is a locale convention. It belongs with the i18n pass.
// ============================================================================

function _num(raw) {
    if (raw === '') return null;
    const n = parseInt(raw, 10);
    return Number.isNaN(n) ? null : n;
}

export default function DateFields({ month, day, year, yearPlaceholder, onChange }) {
    const set = field => e => onChange(field, _num(e.target.value));

    return (
        <div className="row wrap">
            <input className="name-edit" type="number" min="1" max="12" style={{ width: 70 }}
                placeholder="MM" value={month ?? ''} onChange={set('month')} />
            <input className="name-edit" type="number" min="1" max="31" style={{ width: 70 }}
                placeholder="DD" value={day ?? ''} onChange={set('day')} />
            <input className="name-edit" type="number" style={{ width: 90 }}
                placeholder={yearPlaceholder} value={year ?? ''} onChange={set('year')} />
        </div>
    );
}
