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
//
// The label is the field's ONE title: it carries the unit, and no control
// repeats it beneath itself.
// ============================================================================

import { useState }   from 'react';
import { formatPascalCase } from '../../../shared/Shared.js';
import BottomSheet    from './_bottomSheet.jsx';
import AskMark        from './_askMark.jsx';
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

/**
 * The lines UNDER a value input — what the field SAYS about the value rather
 * than what enters it: the explicit "use default" (a written null) and the
 * descriptor's own sentence.
 *
 * ⚠ Split out because the "?" mark takes the control ALONE into its row. The
 * mark centres itself against whatever sits beside it, so a hint sentence or a
 * checkbox in there drags it off the input it governs — which is exactly what
 * happened the moment every annunciator argument gained a hint. Rendered by
 * whoever owns the field: ArgInput itself, or AskMark when a mark is in front.
 *
 * @param asking — the value is left to the caller, so there is no default to
 *                 use here; the sentence still explains what the argument is
 */
function ArgUnder({ arg, value, onChange, asking = false }) {
    const { t } = useT();
    if (!arg) return null;

    const nulled = value === null;

    return (
        <>
            {!asking && arg.is_nullable && isNumberArg(arg) && (
                <label className="checkbox-row">
                    <input
                        type="checkbox"
                        checked={nulled}
                        onChange={e => onChange(e.target.checked ? null : undefined)}
                    />
                    {t('routineedit.use_default')}
                </label>
            )}
            {arg.hint && <span className="font-sm dim">{arg.hint}</span>}
        </>
    );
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

// Everything the number path renders — the wheel or the typed box. Named
// because the "use default" switch belongs to it alone: null on a number is
// "let the device decide", and a number is the one control that cannot say so
// itself the way a picklist's blank row can.
function isNumberArg(arg) {
    return !isPicklist(arg) && !['boolean', 'bitmap', 'text'].includes(arg.input_type);
}

// The unit a value is SHOWN in — '%' for either percent flavour, the user's own
// temperature scale for a setpoint, otherwise whatever the descriptor names.
// It belongs to the label and appears there once: a wheel that repeats it under
// itself is saying "%" twice about the same number.
function argUnit(arg, settings) {
    if (arg.input_type === 'percent100ths' || arg.input_type === 'percent') return '%';
    if (arg.type === 'temperature') return tempUnitLabel(settings);
    return arg.unit ?? '';
}

/**
 * The title over an argument's input, unit and all.
 *
 * Exported because the "?" mark splits the pair apart: the label sits above the
 * whole row and the input beside the mark, so the two are rendered by different
 * components and only one of them holds the descriptor.
 *
 * ⚠ THE MARKED CASE IS THE MANDATORY ONE, not the optional one. It used to be
 * the other way round, and it read as a warning about the wrong fields: every
 * argument an annunciator's Play takes is optional, so four of five carried
 * "(optional)" while saying nothing the user could act on. The one fact worth a
 * word is which field is holding Save down — `is_optional` is exactly what the
 * editor's canSave loop tests, so this marks that same field and nothing else.
 *
 * @param override — caller-supplied text in place of the argument's own name
 */
export function argLabel(arg, t, settings, override) {
    if (!arg) return '';
    // The descriptor's `name` is the protocol's identifier ('OccupiedCoolingSetpoint',
    // 'LockState') — the thing to look it up BY, never the thing to show. Spaced
    // once here so every control built from a descriptor reads the same way.
    const shown = formatPascalCase(arg.name);
    const base  = override ?? (arg.is_optional ? shown : `${shown} ${t('common.required')}`);
    const unit  = argUnit(arg, settings);
    return unit ? `${base} (${unit})` : base;
}

/**
 * An argument the author may leave for the caller — the "?" on the action line.
 *
 * Marking is a routine-EDITOR idea, so it lives beside the value input rather
 * than inside it: every other surface that renders an argument is filling one
 * in, and must never offer to leave it blank. Pressing the "?" replaces the
 * value with the mark; the routine's name grows a "?" (derived on the server),
 * and every watch, time-frame or mode that runs it is asked for the value.
 *
 * Only ONE argument in a routine may be marked, so the "?" is disabled once
 * another one carries it — `askedElsewhere` says so.
 */
export function AskableArg({ arg, value, onChange, askedElsewhere = false }) {
    const { t }        = useT();
    const { settings } = useUser();
    if (!arg || isHiddenArg(arg)) return null;

    const asking = isMark(value);

    // The title is handed UP to the mark and the notes DOWN past it, leaving the
    // control alone beside the "?": the mark governs the value, so it centres
    // against the box the value is entered in and never against a stack that
    // also holds a title, a hint or a checkbox.
    return (
        <AskMark
            label={argLabel(arg, t, settings)}
            under={<ArgUnder arg={arg} value={value} onChange={onChange} asking={asking} />}
            asking={asking}
            disabled={!asking && askedElsewhere}
            onToggle={next => onChange(next ? PARAM_MARK : undefined)}
        >
            {asking
                ? <p className="font-sm dim">{t('routineedit.ask_when_used')}</p>
                : <ArgInput arg={arg} value={value} onChange={onChange} bare />}
        </AskMark>
    );
}

/**
 * @param label — override the label text (defaults to the arg's name)
 * @param bare  — the CONTROL only: its title and its notes are rendered by
 *                whoever wraps it (the "?" mark), which puts the control by
 *                itself in the mark's row and the rest of the field around it
 */
export default function ArgInput({ arg, value, onChange, label, bare = false }) {
    const { t } = useT();
    const { settings } = useUser();
    const [sheetOpen, setSheetOpen] = useState(false);

    if (!arg || isHiddenArg(arg)) return null;

    const text = argLabel(arg, t, settings, label);

    // The control alone — the label is put on by the single wrapper below, so
    // every input type gets the same title treatment instead of six copies of
    // the same line drifting apart.
    function renderControl() {

        // ── Boolean ─────────────────────────────────────────────────────────────
        if (arg.input_type === 'boolean') {
            const options = [
                ...(arg.is_optional ? [{ value: '', label: t('routineedit.no_value') }] : []),
                { value: 'true',  label: t('routineedit.on_true')  },
                { value: 'false', label: t('routineedit.off_false') },
            ];
            const current = value === undefined ? '' : String(value);
            return (
                <>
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
                </>
            );
        }

        // ── Picklist ────────────────────────────────────────────────────────────
        if (isPicklist(arg)) {
            // ⚠ "NO VALUE" AND "THE EMPTY VALUE" ARE DIFFERENT ANSWERS, and this
            // used to spell both as ''. It cost nothing while every option was a
            // non-empty enum, and became wrong the moment a list offered an empty
            // one: Sound's "None" would have matched an UNTOUCHED field, so a
            // Play that meant "whatever the server plays" would read back as
            // "play nothing" — the opposite instruction, shown as if the user
            // had given it. null is the absence; '' is a choice.
            const unset    = value === undefined || value === null;
            const current  = unset ? null : String(value);
            const selected = unset ? null : arg.options.find(o => String(o.value) === current);
            // A command option arrives as a bare name because the word for it is
            // i18n and the server has none; every other kind arrives labelled.
            const optionLabel = (o) =>
                arg.input_type === 'command' ? commandLabel(o.value, t) : o.label;
            // What an untouched picklist would actually produce, shown in the
            // placeholder — the same promise the wheel makes below, and for the
            // same reason. A Play whose Sound is left alone sounds the server's
            // default, so "Select…" would say nothing happens when something
            // does. ⚠ PARKING IS NOT CHOOSING: this is styled as a placeholder
            // and the value stays unset, so the adapter's own default governs.
            const Parked_ = arg.default != null && !selected
                ? arg.options.find(o => String(o.value) === String(arg.default))
                : null;
            return (
                <>
                    <button className="sheet-trigger" onClick={() => setSheetOpen(true)}>
                        {selected
                            ? <span>{optionLabel(selected)}</span>
                            : <span className="sheet-trigger-placeholder">
                                  {Parked_ ? optionLabel(Parked_) : t('routineedit.select')}
                              </span>}
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                    <BottomSheet
                        open={sheetOpen}
                        title={formatPascalCase(arg.name)}
                        options={arg.options.map(o => ({ value: String(o.value), label: optionLabel(o) }))}
                        // null, never '' — the sheet compares with ===, so an
                        // untouched field must not light up an empty-valued row.
                        value={current}
                        onSelect={v => {
                            // The option's own value, not the sheet's string — this
                            // is what keeps an integer enum an integer and a mapped
                            // attribute value a string.
                            const picked = arg.options.find(o => String(o.value) === v);
                            // `picked.value` even when it is '' — an explicit
                            // empty choice must not collapse to undefined, which
                            // would put the field straight back to "unset" and
                            // silently restore the default it was chosen to
                            // avoid.
                            onChange(picked ? picked.value : undefined);
                            setSheetOpen(false);
                        }}
                        onClose={() => setSheetOpen(false)}
                    />
                </>
            );
        }

        // ── Bitmap ──────────────────────────────────────────────────────────────
        if (arg.input_type === 'bitmap') {
            const bits = typeof value === 'number' ? value : 0;
            return (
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
            );
        }

        // ── Text ────────────────────────────────────────────────────────────────
        if (arg.input_type === 'text') {
            return (
                    <input
                        type="text"
                        value={value ?? ''}
                        onChange={e => onChange(e.target.value || undefined)}
                    />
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
        // percent100ths keeps the box: its two decimals are the point of it.
        const wheel   = isP100 ? null : wheelBounds(dispMin, dispMax);

        // ★ A PERCENT IS A MAGNITUDE, AND A MAGNITUDE WANTS A SLIDER. Volume and
        // brightness are set by feel — "a bit louder" — and nobody reaches for
        // 73 exactly; a wheel makes the user spin a hundred rows to say
        // something a thumb says in one move. It is also the control the alert
        // editor has always used for the very same volume, so a routine and an
        // alert now ask the question the same way.
        //
        // Deliberately NOT extended to every bounded integer: a Repeat of 0–10
        // or a setpoint are exact quantities, where naming the number is the
        // point and a slider fights the user for the last unit.
        const slider = isP && Number.isFinite(dispMin) && Number.isFinite(dispMax);

        // Where the wheel opens with nothing chosen yet. The descriptor answers
        // (`default_value` in cluster_command_arg_dict) because only the argument
        // knows: a Volume opens mid-scale, a Repeat opens on 0. Falling back to
        // the low end is what the dictionary means by saying nothing.
        //
        // ⚠ PARKING IS NOT CHOOSING. The value stays unset until the wheel is
        // actually moved, so an untouched argument is still absent from the
        // params object and the adapter's own default still governs.
        // Converted alongside the bounds it sits between, for the same reason
        // they are: the dictionary states a temperature in Celsius.
        const dispDef = isTemp ? toDisplayTemp(arg.default, settings) : arg.default;
        const wheelStart = !wheel ? 0
            : Math.min(wheel.hi, Math.max(wheel.lo, Math.round(dispDef ?? wheel.lo)));
        // Where a slider rests — the same "what would happen anyway" promise the
        // wheel and the picklist placeholder both make, mid-scale being the
        // honest answer for a percent whose descriptor names no default.
        const sliderValue = typeof dispVal === 'number' ? dispVal
            : (dispDef ?? Math.round(((dispMin ?? 0) + (dispMax ?? 100)) / 2));

        return (
            <>
                {!nulled && (
                    slider
                        // A slider needs its number beside it — the handle's
                        // position is an estimate, and the label above carries
                        // the unit rather than the value. Dimmed while the value
                        // is still unset, so "resting here" is visibly not the
                        // same as "set to this".
                        ? <span className="row">
                            <input
                                type="range"
                                min={dispMin}
                                max={dispMax}
                                step={1}
                                aria-label={arg.name}
                                // ⚠ PARKING IS NOT CHOOSING, and a slider has no
                                // way to show "untouched" — it must rest
                                // somewhere. It rests on what the argument would
                                // ACTUALLY do if left alone (its default, else
                                // mid-scale), and the value stays unset until the
                                // user moves it, so an untouched Volume is still
                                // absent from the params object and the server's
                                // own default governs.
                                value={sliderValue}
                                onChange={e => onChange(Number(e.target.value))}
                            />
                            <span className={typeof dispVal === 'number' ? '' : 'dim'}>
                                {sliderValue}
                            </span>
                          </span>
                    : wheel
                        ? <ValueWheel
                            value={typeof dispVal === 'number' ? dispVal : wheelStart}
                            min={wheel.lo}
                            max={wheel.hi}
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
            </>
        );

    }

    // Bare: the control and nothing else. The field around it — title above,
    // notes below — is the wrapper's, and putting any of it in here is what
    // knocks the "?" off centre.
    if (bare) return renderControl();

    // The whole field: title, control, and the lines under it. The sentence
    // among them says what this argument DOES; it rides on the descriptor
    // (adapter hint, else the dictionary's notes), so it appears wherever an
    // argument is rendered without any host having to know what the argument
    // means — a Volume explains that it overrides the default, a Duration that
    // it needs a sound that loops. Silent when the descriptor has nothing to
    // say.
    return (
        <div className="field">
            <label className="dim">{text}</label>
            {renderControl()}
            <ArgUnder arg={arg} value={value} onChange={onChange} />
        </div>
    );
}
