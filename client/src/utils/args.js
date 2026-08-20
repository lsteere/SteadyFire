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
import { tempUnitLabel, toDisplayTemp } from './display.js';

// The unit a value is SHOWN in — '%' for either percent flavour, the user's own
// temperature scale for a setpoint, otherwise whatever the descriptor names.
// It belongs to the label and appears there once: a wheel that repeats it under
// itself is saying "%" twice about the same number.
export function argUnit(arg, settings) {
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
    const shown = arg.label || formatPascalCase(arg.name);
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
    const readout = sliderReadout(arg, value);
    return readout == null ? text : `${text} — ${readout}`;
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
    return arg?.input_type === 'percent';
}

/** The number to print beside a slider's label, or null when none is chosen. */
function sliderReadout(arg, value) {
    if (!isSliderArg(arg)) return null;
    return typeof value === 'number' ? value : null;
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
 * @param {*}        value
 * @param {Function} t
 * @param {object}   [settings] - the user's, for the temperature unit
 * @param {string}   [type]     - the answer's attribute type ('temperature')
 * @returns {*} the value to print
 */
export function paramValueLabel(value, t, settings, type) {
    if (typeof value === 'string') return commandLabel(value, t);
    if (type === 'temperature' && typeof value === 'number') {
        return `${Math.round(toDisplayTemp(value, settings))}${tempUnitLabel(settings)}`;
    }
    return value;
}