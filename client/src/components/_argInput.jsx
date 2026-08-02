// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _argInput.jsx
// ============================================================================
// One value input for one argument — the control the user types, picks or dials
// a value into. Driven entirely by a descriptor from the server (input_type,
// options, min/max, unit), so it renders a cluster command's argument and a
// writable attribute's value through the same code.
//
// TWO surfaces need this and they must agree, which is why it is a component
// rather than a function inside a page:
//   1. the routine editor, filling a value in
//   2. the watch / Do-schedule / mode editors, answering a routine's "?"
// A routine that asks "Cool To ?" is answered where it is LINKED, and the
// answer has to be given with the same control the routine editor would have
// shown — a picklist stays a picklist, a setpoint keeps its bounds. Two copies
// of this would drift the moment one gained an input type.
//
// ── Not to be confused with AttrInput (pageDeviceControl.jsx) ───────────────
// That one renders the same CONCEPTS in a different register: native <select>
// and toggle switches, every value a string, for the raw per-device control
// surface. This one is product-facing — BottomSheet pickers and typed values.
// They would merge only by first unifying pageDeviceControl's string-valued
// dirtyAttrs model, which is a separate job.
//
// Props:
//   arg      — descriptor { name, input_type, options?, min?, max?, unit?,
//              precision?, is_optional?, is_nullable?, hint? }
//   value    — current value (typed: number, boolean, string, or null)
//   onChange — fn(value); undefined means "no value"
//   label    — override the label text (defaults to the arg's name)
// ============================================================================

import { useState }   from 'react';
import { formatPascalCase } from '../../../shared/Shared.js';
import BottomSheet    from './_bottomSheet.jsx';
import { useT }       from '../context/I18nContext.jsx';
import { useUser }    from '../context/UserContext.js';
import { tempUnitLabel, toDisplayTemp, commandLabel } from '../utils/helpers.js';
import { PARAM_MARK, isMark } from '../../../shared/RoutineParam.js';
import { ValueWheel } from './_durationPicker.jsx';

// A wheel is only kinder than a number box when it has real ends to spin
// between, and only when those ends are close enough together to scroll. The
// bounds in attribute_dict are the PROTOCOL's type range — a Matter setpoint
// reads −27315 with no maximum — so an unbounded or absurd range falls back to
// typing. The server prefers the device's own reported limits for this reason;
// this is the client's half of the same judgement.
const WHEEL_MAX_ROWS = 400;

// The wheel spins whole numbers — one row, one value — so its ends are pulled
// INWARD to the nearest whole one inside the real limits. A converted Celsius
// range lands on fractions (16–32 °C is 60.8–89.6 °F); rounding outward would
// offer a setpoint the device rejects, and not rounding at all would put every
// row half a step off its own index.
function wheelBounds(min, max) {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    return (hi > lo && (hi - lo) <= WHEEL_MAX_ROWS) ? { lo, hi } : null;
}

// Transition time is intentionally hidden — unreliable on real devices (the
// result rarely reflects the value), so it is never exposed and 0 (instant) is
// sent instead. Exported so the save path asks the same question rather than
// repeating the name.
export function isHiddenArg(arg) {
    return arg?.name === 'TransitionTime';
}

/** Does this descriptor render as a picklist? */
function isPicklist(arg) {
    // 'enum' carries integer values (a cluster command's argument), 'option'
    // carries strings (a writable attribute's mapped values), 'command' carries
    // command names (a routine asking WHICH command to send — Lock or Unlock).
    // The difference matters to the wire and not at all to the control, so all
    // three round-trip through the option object and none is ever coerced.
    return (arg.input_type === 'enum' || arg.input_type === 'option' || arg.input_type === 'command')
        && arg.options?.length > 0;
}

/**
 * An argument the author may leave for the caller — the "?" on the action line.
 *
 * Marking is a routine-EDITOR idea, so it lives beside the value input rather
 * than inside it: every other surface that renders an argument is filling one
 * in, and must never offer to leave it blank. Ticking the box replaces the
 * value with the mark; the routine's name grows a "?" (derived on the server),
 * and every watch, time-frame or mode that runs it is asked for the value.
 *
 * Only ONE argument in a routine may be marked, so the box is disabled once
 * another one carries it — `askedElsewhere` says so.
 */
export function AskableArg({ arg, value, onChange, askedElsewhere = false }) {
    const { t } = useT();
    if (!arg || isHiddenArg(arg)) return null;

    const asking = isMark(value);

    return (
        <>
            {asking
                ? (
                    <div className="field">
                        <label className="dim">{formatPascalCase(arg.name)}</label>
                        <p className="font-sm dim">{t('routineedit.ask_when_used')}</p>
                    </div>
                )
                : <ArgInput arg={arg} value={value} onChange={onChange} />}
            <label className="checkbox-row">
                <input
                    type="checkbox"
                    checked={asking}
                    disabled={!asking && askedElsewhere}
                    onChange={e => onChange(e.target.checked ? PARAM_MARK : undefined)}
                />
                {t('routineedit.ask_each_time')}
            </label>
        </>
    );
}

export default function ArgInput({ arg, value, onChange, label }) {
    const { t } = useT();
    const { settings } = useUser();
    const [sheetOpen, setSheetOpen] = useState(false);

    if (!arg || isHiddenArg(arg)) return null;

    // The descriptor's `name` is the protocol's identifier ('OccupiedCoolingSetpoint',
    // 'LockState') — the thing to look it up BY, never the thing to show. Spaced
    // once here so every control built from a descriptor reads the same way.
    const shown = formatPascalCase(arg.name);
    const text  = label ?? (arg.is_optional ? `${shown} ${t('common.optional')}` : shown);

    // ── Boolean ─────────────────────────────────────────────────────────────
    if (arg.input_type === 'boolean') {
        const options = [
            ...(arg.is_optional ? [{ value: '', label: t('routineedit.no_value') }] : []),
            { value: 'true',  label: t('routineedit.on_true')  },
            { value: 'false', label: t('routineedit.off_false') },
        ];
        const current = value === undefined ? '' : String(value);
        return (
            <div className="field">
                <label className="dim">{text}</label>
                <button className="sheet-trigger" onClick={() => setSheetOpen(true)}>
                    {options.find(o => o.value === current)
                        ? <span>{options.find(o => o.value === current).label}</span>
                        : <span className="sheet-trigger-placeholder">{t('routineedit.select')}</span>}
                    <span className="sheet-trigger-arrow">▾</span>
                </button>
                <BottomSheet
                    open={sheetOpen}
                    title={formatPascalCase(arg.name)}
                    options={options}
                    value={current}
                    onSelect={v => { onChange(v === '' ? undefined : v === 'true'); setSheetOpen(false); }}
                    onClose={() => setSheetOpen(false)}
                />
            </div>
        );
    }

    // ── Picklist ────────────────────────────────────────────────────────────
    if (isPicklist(arg)) {
        const current  = value === undefined || value === null ? '' : String(value);
        const selected = arg.options.find(o => String(o.value) === current);
        // A command option arrives as a bare name because the word for it is
        // i18n and the server has none; every other kind arrives labelled.
        const optionLabel = (o) =>
            arg.input_type === 'command' ? commandLabel(o.value, t) : o.label;
        return (
            <div className="field">
                <label className="dim">{text}</label>
                <button className="sheet-trigger" onClick={() => setSheetOpen(true)}>
                    {selected
                        ? <span>{optionLabel(selected)}</span>
                        : <span className="sheet-trigger-placeholder">{t('routineedit.select')}</span>}
                    <span className="sheet-trigger-arrow">▾</span>
                </button>
                <BottomSheet
                    open={sheetOpen}
                    title={formatPascalCase(arg.name)}
                    options={arg.options.map(o => ({ value: String(o.value), label: optionLabel(o) }))}
                    value={current}
                    onSelect={v => {
                        // The option's own value, not the sheet's string — this
                        // is what keeps an integer enum an integer and a mapped
                        // attribute value a string.
                        const picked = arg.options.find(o => String(o.value) === v);
                        onChange(picked ? picked.value : undefined);
                        setSheetOpen(false);
                    }}
                    onClose={() => setSheetOpen(false)}
                />
            </div>
        );
    }

    // ── Bitmap ──────────────────────────────────────────────────────────────
    if (arg.input_type === 'bitmap') {
        const bits = typeof value === 'number' ? value : 0;
        return (
            <div className="field">
                <label className="dim">{text}</label>
                <div className="bitmap-options">
                    {(arg.options ?? []).map(opt => (
                        <label key={opt.value} className="bitmap-option">
                            <input
                                type="checkbox"
                                checked={!!(bits & opt.value)}
                                onChange={e => onChange(e.target.checked ? (bits | opt.value) : (bits & ~opt.value))}
                            />
                            {opt.label}
                        </label>
                    ))}
                </div>
            </div>
        );
    }

    // ── Text ────────────────────────────────────────────────────────────────
    if (arg.input_type === 'text') {
        return (
            <div className="field">
                <label className="dim">{text}</label>
                <input
                    type="text"
                    value={value ?? ''}
                    onChange={e => onChange(e.target.value || undefined)}
                />
            </div>
        );
    }

    // ── Number (integer, percent, percent100ths) ────────────────────────────
    // percent100ths is stored at 100× its displayed value; the scaling lives
    // here so every host shows and stores it identically.
    //
    // A temperature's BOUNDS arrive in Celsius (the device reports its limits
    // through the same resolver everything else reads) while the VALUE is
    // already in the user's unit — the domain routines have always stored and
    // the write path already understands. So the bounds convert and the value
    // does not, and the label follows the user rather than the dictionary.
    const isTemp  = arg.type === 'temperature';
    const isP100  = arg.input_type === 'percent100ths';
    const isP     = arg.input_type === 'percent';
    const dispMin = isP100 || isP ? 0   : (isTemp ? toDisplayTemp(arg.min, settings) : arg.min);
    const dispMax = isP100 || isP ? 100 : (isTemp ? toDisplayTemp(arg.max, settings) : arg.max);
    const dispVal = isP100 && value != null ? (value / 100) : value;
    const nulled  = arg.is_nullable && value === null;
    const unit    = isP100 || isP ? '%'
                  : isTemp       ? tempUnitLabel(settings)
                  : (arg.unit ?? '');
    // percent100ths keeps the box: its two decimals are the point of it.
    const wheel   = isP100 ? null : wheelBounds(dispMin, dispMax);

    return (
        <div className="field">
            <label className="dim">{text}{unit ? ` (${unit})` : ''}</label>
            {arg.is_nullable && (
                <label className="checkbox-row">
                    <input
                        type="checkbox"
                        checked={nulled}
                        onChange={e => onChange(e.target.checked ? null : undefined)}
                    />
                    {t('routineedit.use_default')}
                </label>
            )}
            {!nulled && (
                wheel
                    ? <ValueWheel
                        value={typeof dispVal === 'number' ? dispVal : wheel.lo}
                        min={wheel.lo}
                        max={wheel.hi}
                        unit={unit}
                        ariaLabel={arg.name}
                        onChange={v => onChange(v)}
                      />
                    : <input
                        type="number"
                        min={dispMin ?? undefined}
                        max={dispMax ?? undefined}
                        step={isP100 ? 0.01 : 1}
                        value={dispVal ?? ''}
                        onChange={e => {
                            if (e.target.value === '') { onChange(undefined); return; }
                            const n = isP100
                                ? Math.round(parseFloat(e.target.value) * 100)
                                : parseInt(e.target.value, 10);
                            onChange(isNaN(n) ? undefined : n);
                        }}
                      />
            )}
        </div>
    );
}
