// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _timeSpec.jsx
// ============================================================================
// Shared time-spec + day-of-week building blocks, used by the watch editor
// (pageWatchEdit.jsx) and the schedule editor (pageScheduleAllowEdit.jsx).
//
// Time spec — the shared vocabulary with the server (Sun.js):
//   { type:'fixed', time:'HH:MM' } | { type:'sunrise'|'sunset', offset_minutes }
// Legacy bare "HH:MM" strings normalize to the fixed form for editing.
// ============================================================================

import { useState } from 'react';
import Sheet        from './_sheet.jsx';
import { formatClock } from '../utils/helpers.js';
import { useT } from '../context/I18nContext.jsx';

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

export function normalizeSpec(spec) {
    if (!spec) return null;
    return typeof spec === 'string' ? { type: 'fixed', time: spec } : spec;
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
    const base = t ? t('timespec.' + spec.type) : spec.type;
    const off = spec.offset_minutes ?? 0;
    if (off === 0) return base;
    return `${base} ${off > 0 ? '+' : '−'}${Math.abs(off)}m`;
}

// One-line summary shown on the collapsed field button.
function _summaryOf(value, settings, allowNone, t) {
    if (!value || !value.type) return allowNone ? t('timespec.any_time') : t('timespec.set_time');
    if (value.type === 'fixed') return value.time ? formatClock(value.time, settings) : t('timespec.set_time');
    const off  = value.offset_minutes ?? 0;
    const base = value.type === 'sunrise' ? t('timespec.sunrise') : t('timespec.sunset');
    return off === 0 ? base : `${base} ${off > 0 ? '+' : '−'}${Math.abs(off)}m`;
}

// Single-tap time editor. The collapsed field is one summary button; tapping it
// opens a sheet where the user picks the kind (a friendly clock time, or
// sunrise/sunset with a ± offset) — everything in one place. `settings` drives
// the 12h/24h summary label.
export function TimeSpecField({ value, onChange, allowNone = false, settings }) {
    const { t } = useT();
    const [open, setOpen] = useState(false);
    const kind = value?.type ?? null;

    const modes = [
        ...(allowNone ? [{ v: 'none', label: t('timespec.any') }] : []),
        { v: 'fixed',   label: t('timespec.time') },
        { v: 'sunrise', label: t('timespec.sunrise') },
        { v: 'sunset',  label: t('timespec.sunset') },
    ];
    const activeMode = kind ?? 'none';

    function setMode(v) {
        if (v === 'none')  return onChange(null);
        if (v === 'fixed') return onChange({ type: 'fixed', time: value?.time ?? '' });
        onChange({ type: v, offset_minutes: value?.offset_minutes ?? 0 });
    }

    const off = value?.offset_minutes ?? 0;
    const bumpOff = delta => onChange({ ...value, offset_minutes: off + delta });

    return (
        <>
            <button className="sheet-trigger" onClick={() => setOpen(true)}>
                <span className={kind ? undefined : 'sheet-trigger-placeholder'}>{_summaryOf(value, settings, allowNone, t)}</span>
                <span className="sheet-trigger-arrow">▾</span>
            </button>

            <Sheet open={open} title={t('timespec.set_time')} onClose={() => setOpen(false)} keyboardAware>
                {/* Kind selector */}
                <div style={{ display: 'flex', gap: 'var(--space-sm)', marginBottom: 'var(--space-md)' }}>
                    {modes.map(m => (
                        <button key={m.v}
                            className={`btn ${activeMode === m.v ? 'btn-primary' : 'btn-secondary'}`}
                            style={{ flex: 1, padding: 'var(--space-sm) 0' }}
                            onClick={() => setMode(m.v)}>
                            {m.label}
                        </button>
                    ))}
                </div>

                {kind === 'fixed' && (
                    <div className="field">
                        <label className="font-sm dim">{t('timespec.time_of_day')}</label>
                        <input type="time"
                            style={{ fontSize: 'var(--font-size-2xl)', padding: 'var(--space-sm) var(--space-md)', width: '100%' }}
                            value={value?.time ?? ''}
                            onChange={e => onChange({ type: 'fixed', time: e.target.value })} />
                    </div>
                )}

                {(kind === 'sunrise' || kind === 'sunset') && (
                    <div className="field">
                        <label className="font-sm dim">{t('timespec.offset_from', { kind: t('timespec.' + kind) })}</label>
                        <div className="row mt-xs">
                            <button className="btn btn-secondary" style={{ width: 44, padding: 'var(--space-sm) 0' }}
                                onClick={() => bumpOff(-5)}>−</button>
                            <input className="name-edit" type="number" step="5" style={{ width: 90, textAlign: 'center' }}
                                value={off}
                                onChange={e => onChange({ ...value, offset_minutes: parseInt(e.target.value, 10) || 0 })} />
                            <button className="btn btn-secondary" style={{ width: 44, padding: 'var(--space-sm) 0' }}
                                onClick={() => bumpOff(5)}>+</button>
                            <span className="font-sm dim">{t('timespec.min')}</span>
                        </div>
                        <p className="font-sm dim mt-sm">
                            {off === 0 ? t('timespec.exactly_at', { kind: t('timespec.' + kind) })
                                : t('timespec.offset_desc', { n: Math.abs(off), dir: off > 0 ? t('timespec.after') : t('timespec.before'), kind: t('timespec.' + kind) })}
                        </p>
                    </div>
                )}

                <button className="btn btn-primary font-md w-full mt-lg"
                    onClick={() => setOpen(false)}>
                    {t('common.done')}
                </button>
            </Sheet>
        </>
    );
}

// Seven day-of-week chips bound to a bitmask. onToggle(bit) fires on every tap;
// the parent decides the semantics (plain toggle, or "steal" for disjoint
// groups). `mutedMask` renders days owned elsewhere in a dimmed style without
// disabling them, so a tap can move them.
export function DayChips({ value = 0, onToggle, mutedMask = 0 }) {
    const { t } = useT();
    return (
        <div style={{ display: 'flex', gap: 'var(--space-sm)', marginTop: 'var(--space-xs)' }}>
            {DAY_LABELS.map((label, i) => {
                const bit    = 1 << i;   // matches DAYS bit order (Sunday = 1)
                const active = (value & bit) !== 0;
                const muted  = !active && (mutedMask & bit) !== 0;
                return (
                    <button key={i}
                        className={`btn ${active ? 'btn-primary' : 'btn-secondary'}`}
                        style={{ padding: 'var(--space-xs) 0', width: 38, opacity: muted ? 0.45 : 1 }}
                        onClick={() => onToggle(bit)}>
                        {t(label)}
                    </button>
                );
            })}
        </div>
    );
}
