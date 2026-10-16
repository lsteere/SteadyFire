// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// attributes.js
// ============================================================================
// Which attribute plays which ROLE on a service — the headline reading, the one
// that earns a toggle, a slider, a color control. (The image is not a role: the
// type's image-state rules name their own attribute.) The server stamps role facets on every primary_attrs entry and
// everything here switches on those facets, never on attribute NAMES, so a new
// device type gets the right widgets from its catalog rows alone. The facets:
// is_primary, earns_control, is_telemetry, display_in_ui,
// value_category.
// ============================================================================

import { formatPascalCase } from '../../../shared/Shared.js';
import { worstBand, RANGE_KIND } from '../../../shared/Ranges.js';
import { kelvinRange } from './color.js';
import { formatDate } from './display.js';

/**
 * Pick the primary state attribute from a service's primary_attrs.
 * Prefers the explicit is_primary flag (set when endpoint_type_dict has a
 * primary_cluster_id seeded for this endpoint type). Falls back to a non-utility
 * cluster's primary attribute (attribute_id 0) for endpoint types whose
 * primary_cluster_id is still null, and only then to any non-utility entry — so
 * the non-primary companion/telemetry extras the payload also carries can never
 * be mistaken for the headline reading.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickPrimaryAttr(primary_attrs) {
    const list = primary_attrs || [];
    return list.find(a => a.is_primary)
        ?? list.find(a => !a.is_utility && a.attribute_id === 0)
        ?? list.find(a => !a.is_utility)
        ?? null;
}

/**
 * Can this attribute's commands put it in more than one state?
 *
 * ⚠ AN UNKNOWN ANSWER IS YES. state_commands is derived only for a service's
 * PRIMARY cluster, so a type with no primary_cluster_id seeded carries none at
 * all — and reading that absence as "one-directional" would silently strip the
 * power button off every such service. Only a list that is PRESENT and lands
 * everywhere on the same value is a real one-way street.
 */
function canReachTwoStates(attr) {
    if (!attr?.state_commands) return true;                       // not derived — unchanged behaviour
    return new Set(attr.state_commands.map(c => c.state_value)).size > 1;
}

/**
 * Pick the on/off-style toggle control attribute: user-interactive with a
 * mapped boolean value (OnOff today — but by facet, so a future protocol's
 * equivalent needs only its catalog flags). Replaces system_name === 'OnOff'
 * matching on the device card and service page.
 *
 * ⚠ A TOGGLE MUST BE ABLE TO GO BOTH WAYS. The facets say what the attribute
 * IS, not what can be done to it, and those are different questions for an
 * annunciator: a YoLink SpeakerHub has a perfectly good OnOff attribute and no
 * stop — YoLink documents none — so its commands all land on True. Rendering a
 * power switch from the facets alone gave it one that turned it on and then
 * threw "unsupported command Off" on the press that should have turned it off.
 *
 * The command catalog already knows this and is already feature-filtered; it
 * just was not being asked. A service that fails the test falls through to
 * pickStateCommandAttr, which offers the commands it actually has.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickToggleAttr(primary_attrs) {
    return (primary_attrs || []).find(a =>
        a.earns_control && a.type === 'boolean' && a.value_category === 'mapped'
        && canReachTwoStates(a))
        ?? null;
}

/**
 * Pick the state-command control attribute: one whose state is reached by
 * COMMAND rather than by writing a value (LockState via LockDoor/UnlockDoor).
 * The server derives state_commands from the command catalog, so any cluster
 * seeded the same way gets the control — nothing here knows what a lock is.
 *
 * Yields to pickToggleAttr on purpose. An OnOff cluster also declares static
 * state commands (On → 'True', Off → 'False'), so without this a light would
 * grow a second, redundant control beside its power button. A service gets ONE
 * primary control: the toggle where there is one, this where there isn't.
 *
 * Gated on is_primary — the headline state the service is ABOUT — and
 * deliberately not on earns_control. That facet says which attribute deserves a
 * widget; whether a state can be COMMANDED is a different question, answered by
 * the command catalog. (Its source flag, attribute_dict.user_interactive, answers
 * a third thing entirely — see _ATTR_FLAG_MEANING in command/Catalog.js.)
 *
 * ⚠ ONE STATE IS ENOUGH. This asked for more than one, from the lock that
 * introduced it — a lock has two. Then the server started collapsing commands
 * that reach the SAME state into one button, and the SpeakerHub, whose On and
 * Play both just sound it, went from two buttons to one to none at all. A
 * service with a single reachable state still has something a person can do to
 * it; it is the EMPTY list, not the short one, that means there is no control.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickStateCommandAttr(primary_attrs) {
    if (pickToggleAttr(primary_attrs)) return null;
    return (primary_attrs || []).find(a =>
        a.is_primary && a.state_commands?.length > 0)
        ?? null;
}

/**
 * Is a state button still pressable when the service ALREADY reads the state
 * that button produces?
 *
 * Normally no: "Lock" on a locked door has nothing left to do, and
 * processClusterCommand would short-circuit it as already_in_state anyway. A
 * REPEATABLE command is the exception, and its whole meaning is do-it-again —
 * Play at a sounding speaker is a second sound, which is why
 * cluster_command_dict.is_repeatable exists (migration 2016) and why the server
 * stopped short-circuiting on it.
 *
 * ★ The control has to ask the same question the command path asks, or the two
 * disagree in the user's favour exactly never. A SpeakerHub has ONE state and
 * no Stop, so while it sounded, its only button was disabled: the one device
 * the design cannot give a Stop could not be re-sounded either.
 *
 * @param {{is_repeatable?:boolean}} State_Command_ - a state_commands entry
 * @param {boolean} is_current - the service already reads this command's state
 * @returns {boolean}
 */
export function stateCommandPressable(State_Command_, is_current) {
    return !is_current || !!State_Command_?.is_repeatable;
}

/**
 * Pick the level/slider control attribute: control-earning ranged numeric
 * (CurrentLevel today). Replaces system_name === 'CurrentLevel' matching.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickLevelAttr(primary_attrs) {
    return (primary_attrs || []).find(a =>
        a.earns_control && a.value_category === 'numeric'
        && a.min_value != null && a.max_value != null)
        ?? null;
}

/**
 * Pick the mode-picker control attribute: a control-earning enum whose values
 * the server put on the wire (Thermostat SystemMode today).
 *
 * ★ THE OPTIONS ARE THE TEST, not the value_category. A mapped attribute with
 * no `options` is one the server declined to offer — either it earns no control
 * or its adapter gate could not read what the device supports — and a picker
 * built from an empty list is a control that cannot be used. Presence of the
 * list IS the permission to render one.
 *
 * Distinct from pickToggleAttr, which handles the two-state case as a switch.
 * A three-plus-value enum is a segmented picker; a boolean is a toggle.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickModeAttr(primary_attrs) {
    return (primary_attrs || []).find(a =>
        a.earns_control && a.options?.length > 0 && a.type !== 'boolean')
        ?? null;
}

/**
 * What a service can do with COLOUR, or null if it cannot do any.
 *
 * ★ THE CAPABILITY IS THE DEVICE'S OWN ANSWER, NOT ITS TYPE'S. ColorControl's
 * ColorCapabilities attribute is a bitmap of the three ways a lamp can be told
 * a color — hue/saturation, CIE xy, and color temperature — and it carries
 * exactly the same bits as the cluster's FeatureMap, which is what the server
 * filters commands by. A bulb that reports 25 (HueSaturation | XY |
 * ColorTemperature) is saying which controls it will honour, and a
 * color-temperature-only lamp says so by leaving the hue bit clear.
 *
 * This is why no endpoint type is consulted. An ExtendedColorLight, a
 * ColorTemperatureLight and a kit stitched out of either arrive here as the
 * same question — what does this thing accept — and a kit has no type to ask.
 *
 * ⚠ COLOURMODE SAYS WHICH READING IS TRUE RIGHT NOW. A bulb in color
 * temperature mode still REPORTS a hue and a saturation, and they are whatever
 * they were last set to. The live bulb reads hue 0 / sat 0 while glowing warm
 * white at 2959 K — paint the swatch from those and it is black. `authority`
 * is that answer; a caller showing a current color must honour it.
 *
 * Kelvin, not mireds: attribute_dict marks the temperature attributes
 * conversion_type 'color_temp', so every value below has already been turned at
 * the server door.
 *
 * ★★ AND THE LIMITS ARE SORTED HERE, ONCE. They arrive named
 * ColorTempPhysicalMinMireds and …MaxMireds, and MIN MIREDS IS THE COOL END,
 * because mireds run inversely to Kelvin — the live bulb's "min" holds 6494 K
 * and its "max" holds 2500 K. Every caller that read them by name would get it
 * backwards, so no caller is given the chance: warm_k and cool_k below are
 * true to their names.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null} { cluster_cid, can_ct, can_hs, authority,
 *                          kelvin, warm_k, cool_k, hue, saturation }
 */
export function pickColorControl(primary_attrs) {
    const Attrs = (primary_attrs || []).filter(a => a.cluster_system_name === 'ColorControl');
    if (Attrs.length === 0) return null;

    const by_name = name => Attrs.find(a => a.system_name === name) ?? null;
    const value   = name => by_name(name)?.value ?? null;

    // The bitmap resolves to a comma-separated list of the dictionary's own bit
    // names, so the test is against the catalog's vocabulary rather than a mask
    // literal repeated on the client.
    const Capabilities = by_name('ColorCapabilities');
    if (!Capabilities) return null;
    const bits = String(Capabilities.display_value ?? '').split(',').map(s => s.trim());

    // Named for what they ARE once sorted, never for the attribute they came
    // from — see the note above.
    const { warm, cool } = kelvinRange(
        value('ColorTempPhysicalMinMireds'), value('ColorTempPhysicalMaxMireds'));

    return {
        cluster_cid: Capabilities.cluster_cid,
        can_ct:      bits.includes('ColorTemperature'),
        can_hs:      bits.includes('HueSaturation'),
        // ColorMode resolves to its enum name; the three are the three ways in.
        authority:   value('ColorMode'),
        kelvin:      value('ColorTemperatureMireds'),
        warm_k:      warm,
        cool_k:      cool,
        hue:         value('CurrentHue'),
        saturation:  value('CurrentSaturation'),
    };
}


/**
 * Header label for a Sensor History chart. Attribute 0 is a cluster's primary
 * reading, so the cluster name alone identifies it (e.g. "Illuminance
 * Measurement"). A secondary telemetry attribute appends its own name, since one
 * cluster can now produce several charts (e.g. "Electrical Power Measurement ·
 * Voltage"). Shared by pageDeviceDetail and pageContainerDetail so the two
 * telemetry lists label identically.
 *
 * @param {object} a         - a primary_attrs entry (cluster_system_name, system_name, attribute_id)
 * @param {string} fallback  - text when neither name is present
 * @returns {string}
 */
export function telemetryChartLabel(a, fallback) {
    const cluster = a.cluster_system_name ? formatPascalCase(a.cluster_system_name) : null;
    const attr    = a.system_name ? formatPascalCase(a.system_name) : null;
    if (a.attribute_id === 0) return cluster || attr || fallback;
    return [cluster, attr].filter(Boolean).join(' · ') || fallback;
}

/**
 * Calculated readings as Sensor History charts, the backfilled span marked
 * approximate (Calc._backfill). One mapping for every page that draws them.
 */
export function calcChartAttrs(readings, t, settings) {
    return (readings || []).map(c => ({
        target_cid: c.calc_cid,
        label:      c.name,
        type:       c.type,
        note:       t('calc.approx_before', { date: formatDate(c.created_at, settings) }),
    }));
}

// Single source of truth for "is this target controllable via Turn On / Turn Off?".
// Consumed by the device timer card and the watches editor (pageDeviceDetail.jsx,
// covering both individual services and groups) so the rule lives in one place.
export const ONOFF_SYSTEM_NAME = 'OnOff';
export function supportsOnOffActions(system_name) {
    return system_name === ONOFF_SYSTEM_NAME;
}
// ── Readings: what a tag shows and what a Range is fitted to ───────────────
// A "reading" is a number worth charting: a telemetry attribute a service
// reports, or a calculated reading. Both carry `band` (App.Range's answer).

/** The cid a reading is known by — what a Range attaches to. */
export function readingCid(reading) {
    // A group's reading carries its own ("Group.<uuid>:0").
    return reading.value_cid ?? reading.calc_cid ?? `${reading.cluster_cid}.${reading.attribute_id}`;
}

/**
 * The worst band in force on a service — across every reading it carries and
 * its calculated readings — or null. What its picture and the word under the
 * picture follow (design/Ranges_Design.md §1.5).
 */
export function serviceWorstBand(svc) {
    return worstBand([...(svc?.primary_attrs || []), ...(svc?.calc_readings || [])]);
}

/**
 * A reading's short name for a tag: "CO₂", "Humidity". From i18n
 * (reading.<cluster name>), falling back to the cluster's name with its
 * "Measurement" suffix dropped. An attribute other than the cluster's main
 * reading is named with its own name too. A calculated reading is its name.
 */
export function readingLabel(reading, t) {
    if (reading.calc_cid) return reading.name;
    const cluster = reading.cluster_system_name ?? '';
    const key     = `reading.${cluster}`;
    const said    = t(key);
    const base    = said !== key
        ? said
        : formatPascalCase(cluster.replace(/(Concentration)?Measurement$/, ''));
    return reading.attribute_id === 0 || !reading.system_name
        ? base
        : `${base} ${formatPascalCase(reading.system_name)}`;
}

/**
 * What a reading measures, in what unit, of what type — the description
 * shared/Ranges.js fits a Range against. Mirrors App.Range.readingOf.
 */
export function readingDescriptor(reading) {
    if (reading.calc_cid) return { measures: `calc.${reading.kind}`, unit: '°C', type: reading.type };
    return { measures: `${reading.cluster_id}.${reading.attribute_id}`, unit: reading.unit ?? null,
             type: reading.type ?? null, states: reading.states ?? null };
}

/**
 * The time Range timing one state of a reading — { timed_value, range_cid,
 * range_name } — or null. A state reading wears one per state (App.Range).
 */
export function rangeTiming(reading, timed_value) {
    return reading?.band?.time_ranges?.find(x => x.timed_value === timed_value) ?? null;
}

/**
 * Can this reading wear a Range at all? A measurement (charted or
 * calculated), a timeable state (`states`: a door's Open, which a time Range
 * times), or one already wearing one. A rating or a descriptor ("Device
 * rating", "AC") cannot.
 */
export function canWearRange(reading) {
    return !!reading && !!(reading.calc_cid || reading.is_telemetry || reading.band || reading.states);
}

/**
 * Every reading in the house that could wear a Range: each real device's
 * telemetry readings (the headline included — a thermometer's temperature is
 * the reading most worth banding), its timeable headline state, and its
 * calculated readings, plus the calculated readings a KIT hosts. A kit's other
 * readings are its members', already listed under their own devices, so each
 * reading is listed once.
 *
 * @returns {object[]} readings, each with `device` and `service` beside it
 */
export function houseReadings(devices) {
    const out = [];
    for (const d of devices || []) {
        if (d.is_group) continue;
        for (const s of d.services || []) {
            if (d.is_kit) {
                for (const c of s.calc_readings || []) {
                    if (c.host_cid === s.endpoint_cid) out.push({ ...c, device: d, service: s });
                }
                continue;
            }
            for (const a of s.primary_attrs || []) {
                if ((a.is_telemetry || a.states) && !a.is_utility) out.push({ ...a, device: d, service: s });
            }
            for (const c of s.calc_readings || []) out.push({ ...c, device: d, service: s });
        }
    }
    return out;
}

/**
 * What a Range can measure, one entry per kind of reading the house has:
 * { measures, label, descriptor }. A Range's "measures" is chosen from these,
 * and named by them.
 */
export function measuresOptions(devices, t) {
    const byMeasures = new Map();
    for (const r of houseReadings(devices)) {
        if (r.states) continue;   // a state is timed, not measured: stateOptions
        const descriptor = readingDescriptor(r);
        if (byMeasures.has(descriptor.measures)) continue;
        const label = r.calc_cid ? t(`calc.kind_${r.kind}`) : readingLabel(r, t);
        byMeasures.set(descriptor.measures, { measures: descriptor.measures, label, descriptor });
    }
    return [...byMeasures.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** What a Range's `measures` is, in words — from the house's readings, or the calculated kind. */
export function measuresLabel(measures, devices, t) {
    if (measures?.startsWith('calc.')) return t(`calc.kind_${measures.slice(5)}`);
    return measuresOptions(devices, t).find(o => o.measures === measures)?.label ?? measures;
}

/**
 * What a time Range can time, one entry per state the house's readings can
 * be in: { key, measures, timed_value, label } — "Open (Boolean State)". The
 * state is named in its own words, with the kind of reading beside it, since
 * one word can belong to two kinds of reading.
 */
export function stateOptions(devices, t) {
    const out = new Map();
    for (const r of houseReadings(devices)) {
        if (!r.states) continue;
        const measures = readingDescriptor(r).measures;
        for (const timed_value of r.states) {
            const key = `${measures}|${timed_value}`;
            if (out.has(key)) continue;
            out.set(key, { key, measures, timed_value,
                           label: `${formatPascalCase(timed_value)} (${readingLabel(r, t)})` });
        }
    }
    return [...out.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** What a Range is about, in words: what it measures, or the state it times. */
export function rangeSubject(Range_, devices, t) {
    return Range_?.kind === RANGE_KIND.TIME
        ? t('range.times_state', { state: formatPascalCase(Range_.timed_value ?? '') })
        : measuresLabel(Range_?.measures, devices, t);
}
