// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// timeSpec.jsx
// ============================================================================
// Shared time-spec + day-of-week building blocks, used by the watch editor
// (pageWatchEdit.jsx) and the schedule editor (pageScheduleAllowEdit.jsx).
//
// Time spec — the shared vocabulary with the server (Sun.js):
//   { type:'fixed', time:'HH:MM' } | { type:'sunrise'|'sunset', offset_minutes }
// Legacy bare "HH:MM" strings normalize to the fixed form for editing.
// ============================================================================

import { useState } from 'react';
import Sheet  from './sheet.jsx';
import { CheckIcon } from '../utils/Icons.jsx';
import { specSummary, DAY_LABELS } from './timeSpec.js';
import { useT } from '../context/I18nContext.jsx';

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
                <span className={kind ? undefined : 'sheet-trigger-placeholder'}>{specSummary(value, settings, allowNone, t)}</span>
                <span className="sheet-trigger-arrow">▾</span>
            </button>

            {/* Every change above applies as it is made, so ✓ only closes. */}
            <Sheet open={open} title={t('timespec.set_time')} onClose={() => setOpen(false)}
                   showCancel={false}
                   headerActions={<button className="btn btn-icon" title={t('common.done')} onClick={() => setOpen(false)}><CheckIcon /></button>}>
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
            </Sheet>
        </>
    );
}

// Seven day-of-week chips bound to a bitmask. onToggle(bit) fires on every tap;
// the parent decides the semantics (plain toggle, or "steal" for disjoint
// groups). `mutedMask` renders days owned elsewhere in a dimmed style without
// disabling them, so a tap can move them.
//
// ⚠ The chips SHRINK, they are never a fixed width. Seven fixed 38px chips plus
// gaps need ~314px, and inside a padded card on a phone (the System Monitor's Backup
// schedule) that ran off the right edge. Each chip STARTS at 38px (basis, never
// grows) and gives way evenly only when the row is narrower, so a wide editor
// looks exactly as it did.
// ⚠ The row is width: 100% on purpose. Inside a column that aligns its
// children to the start (.drawer-item--stack) a row is only as wide as its
// content asks — and shrinkable chips ask for almost nothing, which collapsed
// them to the width of their letters.
export function DayChips({ value = 0, onToggle, mutedMask = 0 }) {
    const { t } = useT();
    return (
        <div style={{ display: 'flex', gap: 'var(--space-sm)', marginTop: 'var(--space-xs)', width: '100%' }}>
            {DAY_LABELS.map((label, i) => {
                const bit    = 1 << i;   // matches DAYS bit order (Sunday = 1)
                const active = (value & bit) !== 0;
                const muted  = !active && (mutedMask & bit) !== 0;
                return (
                    <button key={i}
                        className={`btn ${active ? 'btn-primary' : 'btn-secondary'}`}
                        style={{ padding: 'var(--space-xs) 0', flex: '0 1 38px', minWidth: 0, opacity: muted ? 0.45 : 1 }}
                        onClick={() => onToggle(bit)}>
                        {t(label)}
                    </button>
                );
            })}
        </div>
    );
}
