// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// inputArg.jsx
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
// surface. This one is product-facing — Sheet pickers and typed values.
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
import Sheet, { newItemOption } from './sheet.jsx';
import MessageInput   from './inputMessage.jsx';
import AskMark        from './askMark.jsx';
import { RunIcon, LoopIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useT }       from '../context/I18nContext.jsx';
import { useUser }    from '../context/UserContext.js';
import { commandLabel, argLabel, argName, isSliderArg, argBounds, argStep, argToDisplay, argFromDisplay, isHiddenArg } from '../utils/args.js';
import { levelGradient, kelvinGradient, hueSatToRgb, rgbToCss } from '../utils/color.js';
import { HueSatSquare, KELVIN_STEPS } from './colorControl.jsx';
import { HoldSlider, FIELD_SLIDER, trackThumb } from './sliderHold.jsx';
import { PARAM_MARK, isMark } from '../../../shared/RoutineParam.js';
// Re-exported: argLabel is a RULE and lives in helpers.js with the rest of
// them, but callers have always reached it through the component that draws
// the field, and moving the file is not a reason to move every import.
export { argLabel, isSliderArg } from '../utils/args.js';
import { ValueWheel } from './pickerDuration.jsx';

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

/**
 * The mark beside an option that LOOPS — a sound that plays for a set time
 * rather than a count, which is why choosing one swaps Repeat for Duration.
 * A glyph, never a colour; its words are the tooltip and the accessible name.
 */
function LoopMark({ t }) {
    const words = t('routineedit.sound_loops');
    // On a wrapper: the glyph's markup is set as inner HTML, so it can hold
    // no <title> of its own.
    return (
        <span className="row-inline" role="img" aria-label={words} title={words}>
            <LoopIcon size={ICON_SIZE_SM} tone="muted" aria-hidden="true" />
        </span>
    );
}

// The "＋ New …" row's value — never an option's own.
const CREATE_OPTION = '__create_option__';

/**
 * What follows an option's name: ∞ for a sound that loops, and "missing" for
 * one whose file is gone — still listed, so a step that names it shows it
 * rather than an empty field, but marked so nobody picks it new.
 */
export function OptionMarks({ o, t }) {
    if (!o.loops && !o.missing) return null;
    return (
        <span className="row-inline gap-xs">
            {o.loops && <LoopMark t={t} />}
            {o.missing && <span className="dim font-sm">{t('routineedit.sound_missing')}</span>}
        </span>
    );
}

/**
 * A picklist's options with a heading row wherever the GROUP changes — the
 * sounds a speaker offers, listed under the folder each sits in. The server
 * sends them already in order; this only draws the breaks. One group (or none)
 * is no headings at all: a lone heading over the whole list says nothing.
 *
 * A heading is translated where a translation names it (option_group.<key>)
 * and otherwise reads as the server's own words for it — a folder the house
 * made has no translation.
 */
function withGroupHeaders(options, t) {
    const groups = new Set(options.map(o => o.group ?? null));
    if (groups.size < 2) return options;
    const Out_ = [];
    let last;
    for (const o of options) {
        const g = o.group ?? null;
        if (g !== last) {
            const key = `option_group.${g}`;
            Out_.push({ header: true, label: t(key) !== key ? t(key) : (o.group_label ?? g ?? '') });
            last = g;
        }
        Out_.push(o);
    }
    return Out_;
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
    return !isPicklist(arg) && !['boolean', 'bitmap', 'text', 'message', 'color_hs'].includes(arg.input_type);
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
 * Only ONE argument in a step may be marked, so the "?" is disabled once
 * another one carries it — `askedElsewhere` says so. Another STEP asking
 * something different is `clash`, passed on to AskMark.
 */
export function AskableArg({ arg, value, onChange, askedElsewhere = false, clash = null, onSample, onCreateOption, createNoun }) {
    const { t }        = useT();
    const { settings } = useUser();
    if (!arg || isHiddenArg(arg)) return null;
    // ★ A colour is never asked for. A caller's answer is ONE value (it is
    // stored as one, RoutineParam.storedValue), and a colour is hue and
    // saturation together — as an answer it printed "[object Object]".
    if (arg.input_type === 'color_hs') return <ArgInput arg={arg} value={value} onChange={onChange} />;

    const asking = isMark(value);

    // The title is handed UP to the mark and the notes DOWN past it, leaving the
    // control alone beside the "?": the mark governs the value, so it centres
    // against the box the value is entered in and never against a stack that
    // also holds a title, a hint or a checkbox.
    return (
        <AskMark
            label={argLabel(arg, t, settings, undefined, value)}
            under={<ArgUnder arg={arg} value={value} onChange={onChange} asking={asking} />}
            asking={asking}
            disabled={!asking && askedElsewhere}
            clash={clash}
            onToggle={next => onChange(next ? PARAM_MARK : undefined)}
        >
            {asking
                ? <p className="font-sm dim">{t('routineedit.ask_when_used')}</p>
                : <ArgInput arg={arg} value={value} onChange={onChange} onSample={onSample}
                            onCreateOption={onCreateOption} createNoun={createNoun} bare />}
        </AskMark>
    );
}

/**
 * @param label — override the label text (defaults to the arg's name)
 * @param bare  — the CONTROL only: its title and its notes are rendered by
 *                whoever wraps it (the "?" mark), which puts the control by
 *                itself in the mark's row and the rest of the field around it
 * @param onSample — fn(value): a picklist row gets a button that plays that
 *                option, so it can be heard before it is chosen (the sounds a
 *                speaker offers). Omitted, the list is a plain list.
 * @param onCreateOption — fn(): a picklist gets a "＋ New <createNoun>…" row
 *                that hands off to the caller (a new sound, recorded or
 *                uploaded); the caller sets the value once it exists.
 */
export default function ArgInput({ arg, value, onChange, label, bare = false, onSample, onCreateOption, createNoun }) {
    const { t } = useT();
    const { settings } = useUser();
    const [sheetOpen, setSheetOpen] = useState(false);

    if (!arg || isHiddenArg(arg)) return null;

    const text = argLabel(arg, t, settings, label, value);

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
                    <Sheet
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
            // and the value stays unset, so the adapter's own default governs —
            // and it says "(default)", or anyone reading the step would take the
            // parked name for one somebody chose.
            const Parked_ = arg.default != null && !selected
                ? arg.options.find(o => String(o.value) === String(arg.default))
                : null;
            return (
                <>
                    <button className="sheet-trigger" onClick={() => setSheetOpen(true)}>
                        {selected
                            ? <span className="row-inline gap-xs">{optionLabel(selected)}<OptionMarks o={selected} t={t} /></span>
                            : <span className="sheet-trigger-placeholder">
                                  {Parked_
                                      ? t('routineedit.parked_default', { label: optionLabel(Parked_) })
                                      : t('routineedit.select')}
                              </span>}
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                    <Sheet
                        open={sheetOpen}
                        title={formatPascalCase(arg.name)}
                        options={[...newItemOption(CREATE_OPTION, createNoun, !!onCreateOption), ...withGroupHeaders(arg.options, t).map(o => o.header ? o : ({
                            value: String(o.value), label: optionLabel(o),
                            after: (o.loops || o.missing) ? <OptionMarks o={o} t={t} /> : null,
                            // Nothing to hear in "None" (the empty sound).
                            trailing: onSample && o.value !== '' && o.value != null
                                ? <button type="button" className="btn btn-icon btn-icon--small"
                                      title={t('routineedit.play_sample')} aria-label={t('routineedit.play_sample')}
                                      onClick={() => onSample(o.value)}><RunIcon /></button>
                                : null,
                        }))]}
                        // null, never '' — the sheet compares with ===, so an
                        // untouched field must not light up an empty-valued row.
                        value={current}
                        onSelect={v => {
                            if (v === CREATE_OPTION) { setSheetOpen(false); onCreateOption?.(); return; }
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

        // ── Message ─────────────────────────────────────────────────────────────
        // A sentence the executor renders, not a plain string — so it is written
        // with the token picker the routine editor uses for the very same field,
        // rather than a bare box in which {device_name} has to be typed
        // from memory.
        if (arg.input_type === 'message') {
            return (
                <MessageInput
                    value={value ?? ''}
                    onChange={v => onChange(v || undefined)}
                    placeholder={t('routineedit.message_placeholder')}
                />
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

        // ── Color ──────────────────────────────────────────────────────────────
        // ★ COLOUR IS NOT ONE LINE, so it is not a slider. Hue and saturation
        // reach every color together and neither means anything alone — which
        // is exactly why the adapter hands them over as ONE argument (see
        // MatterAdapter.reviseArgList) rather than two boxes of 0-254.
        //
        // The same square the device page opens, for the same reason the "?" and
        // the picklist are shared: a color authored into a routine is chosen
        // the way a color is chosen by hand, or the two surfaces teach two
        // different gestures for one decision.
        if (arg.input_type === 'color_hs') {
            const Picked_ = value && typeof value === 'object' ? value : null;
            const css     = Picked_
                ? rgbToCss(hueSatToRgb(Picked_.hue_deg, Picked_.sat_pct))
                : null;
            return (
                <>
                    <button
                        type="button"
                        className="sheet-trigger"
                        onClick={() => setSheetOpen(true)}
                    >
                        {css
                            ? <span
                                style={{
                                    width:        22,
                                    height:       22,
                                    borderRadius: 'var(--radius-pill)',
                                    border:       '1px solid var(--border)',
                                    background:   css,
                                }}
                              />
                            : <span className="sheet-trigger-placeholder">{t('routineedit.select')}</span>}
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                    {/* ⚠ NOT the live control's sheet. There the square applies
                        as you pick and Done means "finished looking"; here there
                        is no lamp to look at, so a pick is an ANSWER and closes
                        the sheet the way every other picker in this file does. */}
                    <Sheet
                        open={sheetOpen}
                        title={argLabel(arg, t, settings)}
                        onClose={() => setSheetOpen(false)}
                    >
                        <HueSatSquare
                            hue_deg={Picked_?.hue_deg ?? 0}
                            sat_pct={Picked_?.sat_pct ?? 100}
                            onPick={({ h, s }) => {
                                onChange({ hue_deg: Math.round(h), sat_pct: Math.round(s) });
                                setSheetOpen(false);
                            }}
                        />
                    </Sheet>
                </>
            );
        }

        // ── Number (integer, percent, percent100ths) ────────────────────────────
        // percent100ths is stored at 100× its displayed value; the scaling lives
        // here so every host shows and stores it identically.
        //
        // ⚠⚠ A TEMPERATURE'S VALUE CROSSES THE SAME BOUNDARY ITS BOUNDS DO, and
        // for a long time only the bounds were converted. The comment that stood
        // here claimed the value was already in the user's unit and that "the
        // write path already understands" — it does not and never did. Nothing
        // between this box and the device converted anything, so a setpoint typed
        // as 71 was stored as 71 and written to a Matter thermostat as 0.71 °C:
        // refused by the device, acknowledged as a successful write, and visible
        // only as a setpoint that would not move.
        //
        // Everything on this side of `onChange` is the USER's unit; everything
        // past it is the system's (Celsius), and Matter's hundredths belong to
        // neither — those are applied on the server by ValueResolver.toWire.
        // ★ THE UNITS ARE NOT THIS CONTROL'S BUSINESS TO KNOW. Four arguments
        // are stored in something other than the unit they are read in — a
        // Celsius setpoint, a percent100ths, a 0-254 Level, a color temperature
        // in mireds — and all four convert through the one table in args.js, so
        // the label that reads a value back cannot disagree with the box that
        // took it. See argToDisplay / argFromDisplay / argBounds.
        const step    = argStep(arg);
        const { min: dispMin, max: dispMax } = argBounds(arg, settings);
        const dispVal = argToDisplay(arg, value, settings);

        // The single exit for a number leaving this control — back into the unit
        // the command declares, which is the unit it is stored and sent in.
        const emit = (n) => onChange(argFromDisplay(arg, n, settings));
        const nulled  = arg.is_nullable && value === null;
        // A quantity finer than whole units keeps the box: the wheel spins one
        // row per unit, so it cannot say 50.25% or half a second of fade — and
        // those decimals are the whole reason those types exist.
        const wheel   = step < 1 ? null : wheelBounds(dispMin, dispMax);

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
        //
        // Brightness and color temperature join it by the same reasoning, and
        // they bring their own paint: the track IS the scale, dark-to-light for
        // a level and warm-to-cool for a Kelvin, which is what makes a number
        // in an unfamiliar unit readable at a glance. See trackPaint below.
        const slider = isSliderArg(arg) && Number.isFinite(dispMin) && Number.isFinite(dispMax);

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
        const dispDef = argToDisplay(arg, arg.default, settings);
        const wheelStart = !wheel ? 0
            : Math.min(wheel.hi, Math.max(wheel.lo, Math.round(dispDef ?? wheel.lo)));
        // Where a slider rests — the same "what would happen anyway" promise the
        // wheel and the picklist placeholder both make, mid-scale being the
        // honest answer for a percent whose descriptor names no default.
        const sliderValue = typeof dispVal === 'number' ? dispVal
            : (dispDef ?? Math.round(((dispMin ?? 0) + (dispMax ?? 100)) / 2));

        // What the track is PAINTED with, when the quantity has a look of its
        // own. Fixed greys and rgb rather than theme tokens, and deliberately:
        // these depict a physical thing, so dim is dark and 2700 K is 2700 K on
        // a white page or a black one. Same two painters the device page's
        // sliders use — the ramp a person learns there is the ramp they meet
        // here. A plain percent (a volume) has no such look and stays native.
        const trackPaint = arg.input_type === 'level'      ? levelGradient('to right')
                         : arg.input_type === 'color_temp' ? kelvinGradient(dispMin, dispMax, 'to right')
                         : null;

        // How far one press of − / + moves it, in the unit the track is dragged
        // in. A percent steps by one; the Kelvin scale has its own answer, and
        // it is the device page's — see KELVIN_STEPS.
        const sliderSteps = arg.input_type === 'color_temp' ? KELVIN_STEPS : { nudge: 1, step: 1 };

        return (
            <>
                {!nulled && (
                    slider
                        // ★ THE SAME SLIDER THE DEVICE PAGE DIALS. A brightness
                        // set here and a brightness set on a lamp are the same
                        // quantity, so they are the same control — the gradient
                        // track, the marker, the − / + either side, the drag
                        // that follows a finger off the end of it. It used to be
                        // a native range wearing the same gradient, which looked
                        // near enough until the two were put side by side.
                        //
                        // ⚠ NO CAPTION (no `format`). This field's TITLE carries
                        // the readout, and only once the user has actually
                        // chosen — see argLabel. A caption under the track would
                        // print the resting default straight back as a decision.
                        //
                        // ⚠ PARKING IS NOT CHOOSING, and a slider has no way to
                        // show "untouched" — it must rest somewhere. It rests on
                        // what the argument would ACTUALLY do if left alone (its
                        // default, else mid-scale), and nothing is emitted until
                        // the track is moved, so an untouched Volume is still
                        // absent from the params object and the server's own
                        // default governs.
                        ? <HoldSlider
                            value={sliderValue}
                            min={dispMin}
                            max={dispMax}
                            {...sliderSteps}
                            {...FIELD_SLIDER}
                            // Local, so the value lands the moment the gesture
                            // ends: there is no device on the other end of this
                            // one to debounce for or wait on.
                            local
                            online
                            label={argName(arg.name, t)}
                            trackStyle={trackPaint ? { background: trackPaint } : undefined}
                            renderFill={trackThumb}
                            onCommit={emit}
                          />
                    : wheel
                        ? <ValueWheel
                            value={typeof dispVal === 'number' ? dispVal : wheelStart}
                            min={wheel.lo}
                            max={wheel.hi}
                            ariaLabel={arg.name}
                            onChange={emit}
                          />
                        : <input
                            type="number"
                            min={dispMin ?? undefined}
                            max={dispMax ?? undefined}
                            step={step}
                            value={dispVal ?? ''}
                            onChange={e => {
                                if (e.target.value === '') { onChange(undefined); return; }
                                // ⚠ THE BOX CONVERTS ONCE, THROUGH emit, LIKE
                                // EVERY OTHER CONTROL HERE. It used to scale
                                // percent100ths itself and then hand the result
                                // to emit, which scales again — 50% left the box
                                // as 500000. Whatever a control reads with
                                // argToDisplay it writes back with
                                // argFromDisplay, and nothing in between.
                                const n = parseFloat(e.target.value);
                                if (isNaN(n)) { onChange(undefined); return; }
                                // Whole numbers unless the quantity says
                                // otherwise: a Level of 127.2 is not a value any
                                // device takes, while half a second of fade is.
                                emit(step < 1 ? n : Math.round(n));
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
