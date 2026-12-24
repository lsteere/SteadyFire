// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pickerRepeat.jsx — the "Repeats" row and its sheet
// ============================================================================
// design/Dates_Design.md §24.2. A reminder and a to-do item's due date both
// carry it, laid out like Show on Coming Up (pickerNotice.jsx): the label on
// the left, the repeat in words and › on the right. The sheet lists the usual
// ones and Custom, then only the choices the picked one has. ✓ puts it into the
// caller's draft and ✕ leaves it as it was; the caller keeps it on Save.
//
// ★ A to-do also chooses what it counts from. From the day it is DONE, a weekday
//   or a day of the month means nothing, so neither is offered.
// ============================================================================

import { useState } from 'react';
import { useT }     from '../context/I18nContext.jsx';
import { NO_REPEAT, REPEAT_UNITS, MAX_REPEAT_EVERY, repeatFields, repeatStart, monthChoices, weekdayOf,
         parseYmd } from '../../../shared/DateRules.js';
import { repeatText, everyText, monthByText } from '../utils/dates.js';
import { formatWallDate } from '../utils/display.js';
import { DayChips }  from './timeSpec.jsx';
import Sheet         from './sheet.jsx';
import { CancelIcon, CheckIcon } from '../utils/Icons.jsx';

const _NEVER  = 'never';
const _CUSTOM = 'custom';

// One row of a list where one is picked.
function _Choice({ active, onPick, children }) {
    return (
        <button type="button" className={`bottom-sheet-item${active ? ' active' : ''}`} aria-pressed={active} onClick={onPick}>
            {children}
        </button>
    );
}

/**
 * @param {object}   props.value     the repeat columns (shared/DateRules.js), with
 *                                   `repeat_from` for a to-do
 * @param {string}   props.day       the day in the caller's draft, which a repeat picked
 *                                   here starts from
 * @param {string}   [props.ruleDay] the day `value` counts from, when it is another: one
 *                                   on the 31st, opened at its February 28th
 * @param {string}   props.today     'YYYY-MM-DD', server clock
 * @param {string}   [props.since]   the first day, when what is open is a later time
 * @param {boolean}  [props.todo]    a to-do item: offer what it counts from
 * @param {string[]} [props.skipped] skipped days still to come, each with Put back
 * @param {Function} props.onChange(value|null, skipped)  null: the repeat is as it was
 */
export default function RepeatPicker({ value, day, ruleDay = day, today, since, todo = false, skipped = [], onChange }) {
    const { t } = useT();
    // The sheet's own copy while it is open, or null.
    const [V_, setV] = useState(null);
    const [custom, setCustom] = useState(false);
    const [back, setBack] = useState([]);
    const set = patch => setV(prev => ({ ...prev, ...patch }));

    function openSheet() {
        const F_ = { ...repeatFields(value), repeat_from: value.repeat_from ?? null };
        setV(F_);
        setCustom(F_.repeat_every > 1);
        setBack([]);
    }

    // Picking a unit starts from the day itself; its ending and what it counts
    // from carry over.
    function pickUnit(unit, every = 1) {
        set({
            ...NO_REPEAT,
            repeat_unit:     unit,
            repeat_every:    every,
            repeat_weekdays: unit === 'week' && parseYmd(day) ? String(weekdayOf(day)) : null,
            repeat_month_by: unit === 'month' ? 'date' : null,
            repeat_until:    V_.repeat_until,
            repeat_from:     todo ? (V_.repeat_from ?? 'due') : null,
        });
    }
    function pick(key) {
        setCustom(key === _CUSTOM);
        if (key === _NEVER)       set({ ...NO_REPEAT, repeat_from: null });
        else if (key === _CUSTOM) { if (!V_.repeat_unit) pickUnit('week', 2); else set({ repeat_every: 2 }); }
        else                      pickUnit(key);
    }

    function toggleWeekday(bit) {
        const digit = String(Math.log2(bit));
        const days  = [...(V_.repeat_weekdays ?? '')];
        const next  = days.includes(digit) ? days.filter(d => d !== digit) : [...days, digit].sort();
        if (next.length) set({ repeat_weekdays: next.join('') });   // at least one
    }

    function done() {
        const next = { ...repeatFields(V_), repeat_from: V_.repeat_unit ? V_.repeat_from : null };
        const was  = { ...repeatFields(value), repeat_from: value.repeat_from ?? null };
        onChange(JSON.stringify(next) === JSON.stringify(was) ? null : next, listed);
        setV(null);
    }

    const chosen  = !V_?.repeat_unit ? _NEVER : custom ? _CUSTOM : V_.repeat_unit;
    const byDue   = V_?.repeat_from !== 'done';
    const starts  = V_ && byDue ? repeatStart(V_, day) : day;
    const listed  = skipped.filter(d => !back.includes(d));
    const words   = repeatText(value, ruleDay, today, t);

    return (
        <>
            <div className="row items-start pointer" onClick={openSheet}>
                <span className="dim font-sm shrink-0">{t('dates.repeats')}</span>
                <span className="row items-start gap-sm ml-auto">
                    <span className="dim font-sm text-right">
                        {since && value.repeat_unit
                            ? t('dates.repeat_since', { repeat: words, when: formatWallDate(since, today) })
                            : words}
                    </span>
                    <span className="dim">›</span>
                </span>
            </div>
            <Sheet open={V_ != null} title={t('dates.repeats')} onClose={() => setV(null)}
                   showCancel={false}
                   headerActions={<>
                       <button className="btn btn-icon" title={t('common.cancel')} onClick={() => setV(null)}><CancelIcon /></button>
                       <button className="btn btn-icon" title={t('common.done')} onClick={done}><CheckIcon /></button>
                   </>}>
                {V_ && (<>
                <_Choice active={chosen === _NEVER} onPick={() => pick(_NEVER)}>{t('dates.repeat_never')}</_Choice>
                {REPEAT_UNITS.map(u => (
                    <_Choice key={u} active={chosen === u} onPick={() => pick(u)}>{everyText(u, 1, t)}</_Choice>
                ))}
                <_Choice active={chosen === _CUSTOM} onPick={() => pick(_CUSTOM)}>{t('dates.repeat_custom')}</_Choice>

                {V_.repeat_unit && (
                <div className="col gap-md pt-md px-lg pb-lg">
                    {custom && (
                        <div className="field">
                            <span className="dim font-sm">{everyText(V_.repeat_unit, Number(V_.repeat_every) || 1, t)}</span>
                            <div className="row wrap gap-sm">
                                <input type="number" className="name-edit" inputMode="numeric" min={1} max={MAX_REPEAT_EVERY}
                                       aria-label={t('dates.repeat_every')}
                                       value={V_.repeat_every} onChange={e => set({ repeat_every: e.target.value })} />
                                {REPEAT_UNITS.map(u => (
                                    <button key={u} type="button" aria-pressed={V_.repeat_unit === u}
                                            className={`btn ${V_.repeat_unit === u ? 'btn-primary' : 'btn-secondary'}`}
                                            onClick={() => pickUnit(u, V_.repeat_every)}>
                                        {t(`dates.unit_${u}`)}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {byDue && V_.repeat_unit === 'week' && (
                        <div className="field">
                            <span className="dim font-sm">{t('dates.repeat_weekdays')}</span>
                            <DayChips value={[...(V_.repeat_weekdays ?? '')].reduce((m, d) => m | (1 << Number(d)), 0)}
                                      onToggle={toggleWeekday} />
                            {starts !== day && V_.repeat_weekdays !== value.repeat_weekdays && (
                                <span className="dim font-sm">{t('dates.repeat_starts', { when: formatWallDate(starts, today) })}</span>
                            )}
                        </div>
                    )}

                    {byDue && V_.repeat_unit === 'month' && (
                        <div className="field">
                            {monthChoices(day).map(by => (
                                <_Choice key={by} active={V_.repeat_month_by === by} onPick={() => set({ repeat_month_by: by })}>
                                    {monthByText(by, by === 'date' && value.repeat_unit === 'month' ? ruleDay : day, t)}
                                </_Choice>
                            ))}
                        </div>
                    )}

                    {todo && (
                        <div className="field">
                            <span className="dim font-sm">{t('dates.repeat_from')}</span>
                            {['due', 'done'].map(from => (
                                <_Choice key={from} active={(V_.repeat_from ?? 'due') === from} onPick={() => set({ repeat_from: from })}>
                                    {t(`dates.repeat_from_${from}`)}
                                </_Choice>
                            ))}
                        </div>
                    )}

                    <label className="field">
                        <span className="dim font-sm">{t('dates.repeat_until')}</span>
                        <input type="date" value={V_.repeat_until ?? ''} min={starts}
                               onChange={e => set({ repeat_until: e.target.value || null })} />
                        <span className="dim font-sm">{t('dates.repeat_until_hint')}</span>
                    </label>

                    {listed.length > 0 && (
                        <div className="field">
                            <span className="dim font-sm">{t('dates.skipped')}</span>
                            {listed.map(d => (
                                <div key={d} className="row items-center">
                                    <span className="flex-1 min-w-0">{formatWallDate(d, today)}</span>
                                    <button type="button" className="btn shrink-0" onClick={() => setBack(B_ => [...B_, d])}>
                                        {t('dates.put_back')}
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
                )}
                </>)}
            </Sheet>
        </>
    );
}
