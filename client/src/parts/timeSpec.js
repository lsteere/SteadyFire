// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// THE TIME SPEC — when a thing fires, as data
// ============================================================================
// One vocabulary for every moment the product can name: a fixed clock time, or
// sunrise/sunset with a ± offset. Shared by both scheduler substrates — "Allow"
// spans, "Do" time-frames and curve points all describe a moment the same way.
//
// The editing CONTROLS for this shape (TimeSpecField, DayChips) are in
// timeSpec.jsx. Only the data rules are here, so anything that reasons about a
// moment — sorting time-frames, validating a row — can be imported by
// `node --test` without dragging in React.
// ============================================================================

import { formatClock } from '../utils/display.js';
import { normalizeSpec, withOffset } from '../../../shared/TimeSpec.js';

// The SHAPE rules live in shared/TimeSpec.js — the server resolves specs and the
// broken-record rule asks about them, so a second definition here would be a
// second answer. Re-exported so this file stays the one import for anything
// reasoning about a moment on the client.
export { normalizeSpec, needsSun, parseSpec } from '../../../shared/TimeSpec.js';

// Day chips, bit order matching the shared DAYS bitmask (Sunday = bit 0).
// i18n keys (bit order matches DAYS; Sunday = bit 0). Resolve with t() at use.
export const DAY_LABELS = ['weekday.su', 'weekday.mo', 'weekday.tu', 'weekday.we', 'weekday.th', 'weekday.fr', 'weekday.sa'];

// How a day-of-week rule treats holidays. Shared by both scheduler substrates —
// "Allow" spans (pageScheduleAllowEdit) and "Do" grids (_scheduleDoGrid) — so the
// wording and the stored values stay identical on both sides of the wire.
// Mirrors Calendar.passesHolidayRule on the server.
export const HOLIDAY_RULES = [
    { value: 'ignore', labelKey: 'timespec.holiday_ignore' },
    { value: 'skip',   labelKey: 'timespec.holiday_skip' },
    { value: 'only',   labelKey: 'timespec.holiday_only' },
];

export const holidayRuleLabel = (v, t) =>
    t(HOLIDAY_RULES.find(r => r.value === v)?.labelKey ?? 'timespec.holiday_ignore');

// A special-date picker's rows, for the Do grid and the Allow editor alike:
// every date OFFERED (CALENDAR_GET_ALL's special_dates — an enabled set's, or
// the user's own), plus any the record already names, so a date whose set was
// switched off still shows as chosen. By cid: a schedule names its date by cid
// (migration 3069), never by name.
export function specialDateOptions(special_dates, keep_cids = []) {
    const keep = new Set(keep_cids.filter(Boolean));
    return (special_dates || [])
        .filter(d => d.offered || keep.has(d.special_date_cid))
        .map(d => ({ value: d.special_date_cid, label: d.name }));
}

export function specValid(spec) {
    if (!spec) return false;
    if (spec.type === 'fixed') return /^\d{1,2}:\d{2}$/.test(spec.time ?? '');
    return spec.type === 'sunrise' || spec.type === 'sunset';
}

// Approximate minutes-from-midnight, for ordering a list of specs by time.
// Fixed times are exact; sun events use nominal anchors (sunrise ≈ 6:00,
// sunset ≈ 18:00) plus their offset so they sort into a sensible position
// relative to fixed times. Unset specs sort last.
export function specMinutes(spec) {
    spec = normalizeSpec(spec);
    if (!spec) return Number.MAX_SAFE_INTEGER;
    if (spec.type === 'fixed') {
        const m = /^(\d{1,2}):(\d{2})$/.exec(spec.time ?? '');
        return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : Number.MAX_SAFE_INTEGER;
    }
    const anchor = spec.type === 'sunrise' ? 6 * 60 : 18 * 60;
    return anchor + (spec.offset_minutes ?? 0);
}

// Short display label for a saved spec, honoring the user's time_format
// ("9:30 AM" / "21:30", "sunset −30m").
export function specLabel(spec, settings, t) {
    spec = normalizeSpec(spec);
    if (!spec) return '';
    if (spec.type === 'fixed') return spec.time ? formatClock(spec.time, settings) : '';
    return withOffset(t ? t('timespec.' + spec.type) : spec.type, spec.offset_minutes);
}

// One-line summary shown on the collapsed field button.
/**
 * The collapsed field's summary text for a spec, including the not-yet-set and
 * "any time" cases the editor needs. Exported (rather than private to the
 * control) because it is a rule about the SHAPE, not about the widget: the same
 * words have to survive whichever surface asks for them.
 */
export function specSummary(value, settings, allowNone, t) {
    // The two cases a LABEL has no answer for, and they are the whole reason
    // this function exists: nothing chosen yet, which reads differently
    // depending on whether "any time" is allowed. Everything past them is a
    // spec with something to say, which specLabel already says.
    //
    // ⚠ `value` is NOT normalized here, deliberately — a legacy bare "HH:MM"
    // has no `.type` and must keep reading as "not set on this field", which is
    // what the collapsed button has always shown for one.
    if (!value || !value.type) return allowNone ? t('timespec.any_time') : t('timespec.set_time');
    if (value.type === 'fixed' && !value.time) return t('timespec.set_time');
    return specLabel(value, settings, t);
}
