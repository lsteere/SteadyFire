// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// args.js
// ============================================================================
// The words and widgets for a COMMAND and its arguments — the label over an
// input, the unit inside it, whether it draws as a slider, and whether it
// applies at all given what the other arguments say. Nothing here knows what
// any particular command means; the rules travel on the descriptor.
// ============================================================================

import { formatPascalCase } from '../../../shared/Shared.js';
import { tempUnitLabel, toDisplayTemp, fromDisplayTemp } from './display.js';
import { levelToPercent, percentToLevel } from './level.js';
import { miredsToKelvin, kelvinToMireds } from './color.js';

// The unit a value is SHOWN in — '%' for either percent flavour, the user's own
// temperature scale for a setpoint, otherwise whatever the descriptor names.
// It belongs to the label and appears there once: a wheel that repeats it under
// itself is saying "%" twice about the same number.
export function argUnit(arg, settings) {
    if (arg.input_type === 'percent100ths' || arg.input_type === 'percent'
        || arg.input_type === 'level') return '%';
    // Kelvin, never the mireds the argument is named and stored in. Stated here
    // rather than on the descriptor for the same reason '%' is: the unit IS the
    // type, so every surface that meets one gets the right word without a column
    // to fill in — including the routine list, which reads a stored param with
    // no descriptor anywhere near it.
    if (arg.input_type === 'color_temp') return 'K';
    // Milliseconds on the wire, seconds to a person — see _SCALED below.
    if (arg.input_type === 'duration_ms') return 's';
    if (arg.type === 'temperature') return tempUnitLabel(settings);
    return arg.unit ?? '';
}


// ── What a value is STORED in vs what it is SHOWN in ─────────────────────────
// An argument is stored in the unit its command declares, because that is what
// travels and nothing downstream converts it. Three of those units are not the
// unit a person says the quantity in:
//
//   percent100ths  stored at 100x the percent it means
//   level          0-254, where the whole rest of the app says 0-100%
//   color_temp     mireds, which run BACKWARDS to the Kelvin on every label
//
// A temperature is the fourth and behaves the same way, except that its display
// unit is the USER's setting rather than a fixed scale, so it is handled beside
// these rather than in the table.
//
// ★ ONE TABLE, NOT A BRANCH PER CONTROL. The conversion has to be identical in
// the control the value is typed into and in the label that reads it back, and
// those are two different files. Written twice, a brightness would be dragged
// to 54% and read back as 137.
const _SCALED = {
    percent100ths: { toDisplay: v => v / 100,   fromDisplay: n => Math.round(n * 100) },
    level:         { toDisplay: levelToPercent, fromDisplay: percentToLevel },
    color_temp:    { toDisplay: miredsToKelvin, fromDisplay: kelvinToMireds },
    duration_ms:   { toDisplay: v => v / 1000,  fromDisplay: n => Math.round(n * 1000) },
};

/**
 * The smallest step a number control may take, in the unit it is SHOWN in.
 *
 * ★ IT IS A FACT ABOUT THE QUANTITY, NOT ABOUT THE BOX. The typed input used to
 * decide this inline — one branch for percent100ths, whole numbers for
 * everything else — which meant a quantity whose wire unit is finer than its
 * display unit could not be typed at all. A transition is stored in
 * milliseconds and read in seconds, so a half-second fade needs a tenth of a
 * step; refusing decimals would round it to nothing and quietly hand the user a
 * different fade from the one they asked for.
 *
 * Everything else stays whole: a Repeat of 3.5 or a Level of 127.2 is not a
 * value any device accepts.
 */
export function argStep(arg) {
    if (arg?.input_type === 'percent100ths') return 0.01;   // the two decimals ARE the type
    if (arg?.input_type === 'duration_ms')   return 0.1;    // Matter times fades in tenths
    return 1;
}

/**
 * The display type of an argument that has no dictionary row — one the ADAPTER
 * composed (MatterAdapter.reviseArgList) rather than one the protocol declares.
 *
 * ⚠ THE ROUTINE LIST READS STORED PARAMS WITH NO DESCRIPTOR ANYWHERE NEAR IT.
 * The server stamps `param_types` for arguments it can look up in the arg
 * dictionary, and a composed argument is by definition not in it — so a fade of
 * 2000 ms would print on the row as "Transition: 2000" while the field that
 * set it says 2 s. Keyed by name because a composed argument's name IS the
 * contract: it is the field the adapter reads back off the payload.
 */
export const COMPOSED_ARG_INPUT_TYPES = {
    transition_ms: 'duration_ms',
};

/** A stored value in the unit the user reads. Non-numbers pass through: null is
 *  "use the default" and a mark is a question, and neither is a quantity. */
export function argToDisplay(arg, value, settings) {
    if (typeof value !== 'number') return value;
    if (arg?.type === 'temperature') return Math.round(toDisplayTemp(value, settings));
    return _SCALED[arg?.input_type]?.toDisplay(value) ?? value;
}

/** The single exit for a number LEAVING a control — back into the unit the
 *  command declares. The inverse of argToDisplay, and its only caller is the
 *  control's onChange. */
export function argFromDisplay(arg, shown, settings) {
    if (typeof shown !== 'number' || Number.isNaN(shown)) return shown;
    if (arg?.type === 'temperature') return fromDisplayTemp(shown, settings);
    return _SCALED[arg?.input_type]?.fromDisplay(shown) ?? shown;
}

/**
 * The ends of an argument's control, in the unit it is shown in.
 *
 * ⚠⚠ CONVERTING A PAIR CAN SWAP IT. Mireds run inversely to Kelvin, so the
 * argument's MINIMUM mireds is the maximum Kelvin: 153-500 mireds is 6536-2000 K.
 * Converted without sorting, the slider is handed a min above its max and
 * renders inert. The pair is sorted rather than the names trusted — the same
 * rule kelvinRange states for the two physical limits it reads off the device.
 */
export function argBounds(arg, settings) {
    // A percent's ends are the unit's own, whatever the dictionary happens to
    // say about the wire: percent100ths declares 0-10000 and means 0-100.
    if (arg?.input_type === 'percent' || arg?.input_type === 'percent100ths') {
        return { min: 0, max: 100 };
    }
    const a = argToDisplay(arg, arg?.min, settings);
    const b = argToDisplay(arg, arg?.max, settings);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return { min: a ?? null, max: b ?? null };
    return { min: Math.min(a, b), max: Math.max(a, b) };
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
export function argLabel(arg, t, settings, override, value = undefined) {
    if (!arg) return '';
    // The descriptor's `name` is the protocol's identifier ('OccupiedCoolingSetpoint',
    // 'LockState') — the thing to look it up BY, never the thing to show. Spaced
    // once here so every control built from a descriptor reads the same way.
    //
    // `arg.label` is the adapter's own wording for the field, when the protocol
    // name is not the whole story (ProtocolAdapter.getArgLabel). It replaces the
    // spaced name and nothing else: the required marker and the unit still
    // apply, because they are facts about the argument rather than its name.
    const shown = arg.label || argName(arg.name, t);
    const base  = override ?? (arg.is_optional ? shown : `${shown} ${t('common.required')}`);
    const unit  = argUnit(arg, settings);
    const text  = unit ? `${base} (${unit})` : base;

    // ★ A SLIDER'S VALUE BELONGS IN ITS LABEL. The handle's position is an
    // estimate — nobody reads 73 off a thumb — and putting the number beside the
    // track costs the slider the width that makes it worth having. This is the
    // arrangement the alert editor has always used for the same volume.
    //
    // ⚠ ONLY WHEN THE USER HAS ACTUALLY CHOSEN. An untouched slider rests on
    // what would happen anyway, and printing that number would report a default
    // back as a decision. No number means nothing chosen.
    const readout = sliderReadout(arg, value, settings);
    return readout == null ? text : `${text} — ${readout}`;
}

/**
 * The word for an argument — "Brightness", not 'Level'.
 *
 * The same courtesy commandLabel already extends to a command: a protocol
 * identifier is not a phrase to show a person, and ColorTemperatureMireds is
 * the proof — spaced out it puts a unit nobody uses in front of the user, above
 * a control labelled in Kelvin.
 *
 * ★ KEYED ON THE ARGUMENT NAME AND NOT ON THE PROTOCOL, because the argument
 * means the same thing wherever it appears: a Level is a brightness on Matter
 * and on YoLink alike, and a word given to one of them only would leave two
 * lamps labelled differently on the same page.
 *
 * Exported because the routine LIST names the same arguments from stored ones,
 * with no descriptor to hand — and the row and the field it opens must not use
 * two different words for one value.
 */
export function argName(name, t) {
    if (!name) return '';
    const key   = `arg.${name}`;
    const named = t(key);
    return named === key ? formatPascalCase(name) : named;
}

/**
 * Is this argument rendered as a slider rather than a wheel or a box?
 *
 * A percent is a MAGNITUDE — volume, brightness — set by feel and never by
 * reaching for an exact number. Everything else bounded (a Repeat of 0–10, a
 * setpoint) is an exact quantity, where naming the value is the point.
 *
 * percent100ths is excluded by the same rule read the other way: its two
 * decimals are the whole reason it exists, and a slider cannot express them.
 */
export function isSliderArg(arg) {
    return ['percent', 'level', 'color_temp'].includes(arg?.input_type);
}

/** The number to print beside a slider's label, or null when none is chosen.
 *  Shown in the unit the track is dragged in, never the unit it is stored in —
 *  a label reading 137 beside a thumb two thirds along is the whole complaint
 *  this set of changes exists to answer. */
function sliderReadout(arg, value, settings) {
    if (!isSliderArg(arg)) return null;
    return typeof value === 'number' ? argToDisplay(arg, value, settings) : null;
}

/**
 * The word for a protocol command — "Lock", not 'LockDoor'.
 *
 * A command name is an identifier. It is not a phrase to show a person in any
 * language, so the word comes from i18n keyed by the command name, and a command
 * with no key falls back to its spaced name: a newly seeded cluster reads "Open
 * Valve" rather than 'OpenValve' while it waits for a better word — unlabelled,
 * never unreadable.
 *
 * Lives here because the lock's BUTTONS and a routine's "?=Unlock" must say the
 * same word. It was a local function on the device page until the routine
 * parameter needed it; two copies would have drifted the first time a command
 * earned a better word.
 *
 * ★ THE SERVICE TYPE MAY OVERRIDE THE WORD, and it is the same override shape
 * the STATE words already use: cluster_adapter_dict lets an Annunciator call
 * cluster 6's boolean Sounding/Silent instead of On/Off, and this lets the
 * commands that reach those states read Start/Stop instead of On/Off. Without
 * it a speaker's state says "Sounding" while its own buttons say "On" — the
 * same service disagreeing with itself. `command.<Type>.<Name>` wins, plain
 * `command.<Name>` is the fallback, so a type that has nothing to say about a
 * command gets today's word and nothing has to be listed twice.
 *
 * ⚠ A TYPE RENAMES A COMMAND, IT NEVER REDEFINES ONE. Off still stops, whatever
 * the word on it — the wire name is what travels, and this touches only the
 * label. (Same rule as the state overrides: see cluster_adapter_dict.)
 *
 * @param {string}   command_name
 * @param {Function} t - the i18n lookup, which returns the key when unmapped
 * @param {string}   [type_name] - the service's endpoint type ('Annunciator')
 * @returns {string}
 */
export function commandLabel(command_name, t, type_name) {
    if (!command_name) return '';
    if (type_name) {
        const typed = `command.${type_name}.${command_name}`;
        const label = t(typed);
        if (label !== typed) return label;
    }
    const key   = `command.${command_name}`;
    const label = t(key);
    return label === key ? formatPascalCase(command_name) : label;
}

/**
 * Is this argument deliberately never shown to anybody?
 *
 * ★ THE LIST IS EMPTY, AND THE HOOK STAYS — the same shape, and for the same
 * reason, as _ARG_SUPPRESSED_NAMES on the server. TransitionTime was its one
 * entry: hidden because tenths of a second is not a thing to put in front of a
 * person, which held Save down on every color and brightness command on the
 * server until the gate learned to ask this. It is not hidden any more — the
 * adapter now offers it as a transition in seconds — so nothing is.
 *
 * ⚠ WHAT THE EMPTY HOOK IS KEEPING IS isArgShown BELOW, not this list. The rule
 * "only an argument on screen may be demanded" is what the fourteen unsaveable
 * commands cost, and it has to outlive the particular argument that taught it.
 */
export function isHiddenArg(arg) {
    return false;
}

/**
 * Is this argument on screen right now — the ONE predicate for "the user can
 * answer this".
 *
 * ⚠ EVERY GATE THAT DEMANDS A VALUE MUST ASK THIS, not is_optional alone. An
 * argument the form does not render is one the user cannot supply, so demanding
 * it makes the form unsaveable with nothing to act on. There are two ways to be
 * absent and a gate that knows only one of them is a gate that will strand
 * somebody: hidden outright, or conditional on another argument's value.
 *
 * Its three callers are the routine editor's render pass, its Save gate and its
 * save path — show, demand and store, asking one question.
 */
export function isArgShown(arg, values = {}) {
    return !isHiddenArg(arg) && argApplies(arg, values);
}

/**
 * Does this argument apply, given what the other arguments currently say?
 *
 * A command's argument list is STATIC — `cluster_command_arg_dict` says what the
 * command can take — but some arguments only mean something for certain values
 * of another one. An annunciator's Play declares both Duration and Repeat, and
 * Duration is meaningless unless the chosen Sound is one that loops. The adapter
 * states that rule (ProtocolAdapter.getArgApplies) and ships it on the
 * descriptor as `applies_when`; this evaluates it. Nothing here knows what
 * Duration or looping are, which is the point — the rule travels with the data.
 *
 * ⚠ UNSET IS A VALUE, not an absence. Play with no Sound still sounds — it plays
 * the server's default — so "does Duration apply when Sound is blank" has a real
 * answer that only the adapter can give. Blank normalizes to `null` and is
 * tested for membership like any other value, never treated as "condition not
 * yet met".
 *
 * ⚠ BOTH CALLERS MUST AGREE. The routine editor uses this to decide what to
 * SHOW, and its save path uses it again to decide what to STORE — an argument
 * the user never saw must not be written from a value they set before changing
 * the sound. One predicate, asked twice.
 *
 * @param {object} arg    — descriptor, possibly carrying `applies_when`
 * @param {object} values — current values by argument name
 * @returns {boolean}
 */
export function argApplies(arg, values = {}) {
    const Rule_ = arg?.applies_when;
    if (!Rule_?.arg || !Array.isArray(Rule_.values)) return true;
    const current = values[Rule_.arg];
    return Rule_.values.includes(current === undefined ? null : current);
}

/**
 * A caller's answer to a routine's "?", as a person should read it.
 *
 * The answer is stored as the thing the DEVICE needs: a number for a setpoint, a
 * command name for a lock. A number is already readable; 'UnlockDoor' is not,
 * and a name reading "Front Door — ?=UnlockDoor" puts an identifier in front of
 * a person exactly where the buttons stopped doing so.
 *
 * Every string answer goes through the command rule, not just the ones that came
 * from a command: a protocol string is an identifier whichever column it was
 * read from, and the fallback (spaced words) is what this UI does with every
 * other identifier it shows. Numbers pass through untouched.
 *
 * ⚠ A NUMBER IS NOT ALWAYS READABLE AS STORED. The answer is kept in the units
 * the SYSTEM speaks, which for a temperature is Celsius — so a caller who typed
 * 71 °F would read its own answer back as "?=21.67" unless the kind of value is
 * known here. `param_type` rides on the routine record for exactly this, and the
 * unit is printed because a bare 71 beside a 21.7 elsewhere is worse than either.
 *
 * ⚠ A NAMED RECORD'S ANSWER IS A CID, and a cid must never reach a person. A
 * Change Mode question is answered with "Mode.019dd211-…", which the string rule
 * below would have spaced into a longer identifier and printed. `options` is the
 * routine's own answer key (param_options, stamped beside param_type by the
 * server) — checked FIRST, because the cid is a string and would otherwise be
 * swallowed by the command rule.
 *
 * A cid with no matching option is a mode deleted since the answer was given.
 * It prints as the mark alone: there is no name to show, and the raw cid is
 * worse than saying nothing. The routine's own dangling flag is what reports it.
 *
 * @param {*}        value
 * @param {Function} t
 * @param {object}   [settings] - the user's, for the temperature unit
 * @param {string}   [type]     - the answer's kind ('temperature', 'mode')
 * @param {Array}    [options]  - routine.param_options, for a named-record answer
 * @returns {*} the value to print
 */
export function paramValueLabel(value, t, settings, type, options) {
    if (type === 'mode') {
        return (options || []).find(o => o.value === value)?.label ?? '';
    }
    if (typeof value === 'string') return commandLabel(value, t);
    if (type === 'temperature' && typeof value === 'number') {
        return `${Math.round(toDisplayTemp(value, settings))}${tempUnitLabel(settings)}`;
    }
    return value;
}