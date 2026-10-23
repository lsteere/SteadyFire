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
import { parseId, ENTITY } from '../../../shared/cid.js';
import { worstBand, DURATION } from '../../../shared/Ranges.js';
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
 * May a command to this service be VERIFIED — confirmed by the state it
 * reports, not just accepted? Only when its state is reached by a command
 * that lands on a concrete value: a toggle (On/Off) or a state command
 * (Lock/Unlock) — exactly what processClusterCommand registers a waiter for.
 * Gating on the toggle alone excluded the lock, the service the feature was
 * built for. Asked by a device page and by a kit's settings for its members.
 *
 * @param {object} svc
 * @returns {boolean}
 */
export function canVerifyState(svc) {
    return !!(pickToggleAttr(svc?.primary_attrs) || pickStateCommandAttr(svc?.primary_attrs));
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
 * A service's ONE TOGGLE — what its card's button and its page's action row
 * flip, held for the house's hold delay (HoldButton) — or null.
 *
 *   'operate' — a kit that can only be PRESSED, with a two-state headline (a
 *               garage door: kit.operate — the opener pressed, guarded by and
 *               proven on the door sensor). Lit by that headline.
 *   'power'   — an On/Off it can turn both ways (pickToggleAttr).
 *   'state'   — a headline COMMANDED between exactly two states (a lock: Lock
 *               / Unlock). Sends the other state's command; from anywhere else
 *               ("Not fully locked") the lit one's (Lock).
 *   'press'   — an on/off that holds no state (an opener on its own): Toggle,
 *               never lit.
 *
 * `active` is the lit look — the hot state (hot = active, project_image_states);
 * `known` is false while the state it flips from is unknown, which disables it.
 *
 * @param {object}  svc
 */
export function serviceToggle(svc) {
    if (!svc) return null;
    if (svc.kit_operable) {
        const head = pickPrimaryAttr(svc.primary_attrs);
        return { kind: 'operate', attr: head, active: head?.hot_value === 1, known: head?.value != null };
    }
    // A KIT powers only the ONE member the server named (on_off_cluster_cid is
    // null when two can switch: the kit could not know which was meant).
    const kit   = parseId(svc.endpoint_cid ?? '').type_id === ENTITY.KIT;
    const power = pickToggleAttr(kit
        ? (svc.primary_attrs || []).filter(a => a.cluster_cid === svc.on_off_cluster_cid)
        : svc.primary_attrs);
    if (power) return { kind: 'power', attr: power, cluster_cid: power.cluster_cid, command: 'Toggle',
                        active: power.is_active === true, known: true };
    const st = pickStateCommandAttr(svc.primary_attrs);
    if (st?.state_commands?.length === 2) {
        const active = st.hot_value === 1;
        const next   = st.state_commands.find(c => !!c.is_hot === !active)
            ?? st.state_commands.find(c => String(c.state_value) !== String(st.value));
        return { kind: 'state', attr: st, cluster_cid: st.cluster_cid, command: next?.command_name ?? null,
                 active, known: st.value != null && !!next };
    }
    if (svc.press_cluster_cid) return { kind: 'press', cluster_cid: svc.press_cluster_cid, command: 'Toggle',
                                        active: false, known: true };
    return null;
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
    return worstBand(serviceReadings(svc));
}

/**
 * Is a Range attached to any of a service's readings? `band` is there whenever
 * one is — on a door's "Open for" even while it is Closed and in no band. What
 * hands a level picture from the device's own rating to the Ranges
 * (shared/ImageStates.js pictureSubject).
 */
export function wearsRange(svc) {
    return serviceReadings(svc).some(r => r?.band);
}

function serviceReadings(svc) {
    return [...(svc?.primary_attrs || []), ...(svc?.calc_readings || []), ...durationReadings(svc)];
}

/**
 * A service's durations — "Open for", "Closed for" (design/Time_In_State_Design.md)
 * — each as a reading the way a calculated one is: its own cid (`value_cid`,
 * "<attribute_cid>~Open"), its band, and the state it times. From the
 * headline's `durations`, as the server ships them.
 */
export function durationReadings(svc) {
    return (svc?.primary_attrs || []).flatMap(a => (a.durations || []).map(d => durationReading(a, d)));
}

/** One duration of a reading (an attribute, or a group's reading) as a reading. */
export function durationReading(reading, d) {
    return {
        value_cid:           d.value_cid,
        duration_state:      d.state,
        band:                d.band,
        cluster_system_name: reading.cluster_system_name,
        member_name:         reading.member_name ?? null,
        member_endpoint_cid: reading.member_endpoint_cid ?? null,
    };
}

/**
 * A reading's short name for a tag: "CO₂", "Humidity". From i18n
 * (reading.<cluster name>), falling back to the cluster's name with its
 * "Measurement" suffix dropped. An attribute other than the cluster's main
 * reading is named with its own name too. A calculated reading is its name.
 * A device's own rating of a value (`rates_attribute_id`, migration 3054) is
 * "CO₂ · Device rating", not "CO₂ Level Value".
 */
export function readingLabel(reading, t) {
    if (reading.calc_cid) return reading.name;
    if (reading.duration_state != null) return t('reading.duration', { state: formatPascalCase(reading.duration_state) });
    const cluster = reading.cluster_system_name ?? '';
    const key     = `reading.${cluster}`;
    const said    = t(key);
    const base    = said !== key
        ? said
        : formatPascalCase(cluster.replace(/(Concentration)?Measurement$/, ''));
    if (reading.rates_attribute_id != null) return `${base} · ${t('reading.rating')}`;
    return reading.attribute_id === 0 || !reading.system_name
        ? base
        : `${base} ${formatPascalCase(reading.system_name)}`;
}

/**
 * One row of WATCH_GET_ENDPOINT_ATTRS / WATCH_GET_GROUP_ATTRS, named the way the
 * card, its chips and the Attributes sheet name the attribute — "CO₂",
 * "Humidity" — not by the catalog's cluster and attribute names. Read by every
 * picker those rows fill (watch sources, routine Ifs, interlocks). On a kit, a
 * reading two members share is told apart by the member's own service name
 * (`member_name`), as the kit's card tells them apart.
 */
export function watchAttrLabel(a, t) {
    const name = a.calc_cid ? a.attribute_name
        : a.duration_state != null ? readingLabel({ duration_state: a.duration_state }, t)
        : readingLabel({ cluster_system_name: a.cluster_name, attribute_id: a.attribute_id,
                         system_name: a.attribute_name, rates_attribute_id: a.rates_attribute_id }, t);
    return a.member_name ? `${a.member_name} · ${name}` : name;
}

/**
 * A device EVENT's name — "Lock operation", "Initial press" — wherever one is
 * offered or a watch on one is listed. From i18n (event.<event name>), falling
 * back to the catalog's name in plain words, acronyms kept ("CO alarm"). The
 * service is already chosen wherever this shows, so its cluster is not named.
 */
export function eventLabel(event_name, t) {
    const key  = `event.${event_name}`;
    const said = t(key);
    if (said !== key) return said;
    return formatPascalCase(event_name ?? '').split(' ')
        .map((w, i) => i > 0 && /^[A-Z][a-z]/.test(w) ? w.toLowerCase() : w)
        .join(' ');
}

/**
 * What a reading measures, in what unit, of what type — the description
 * shared/Ranges.js fits a Range against. Mirrors App.Range.readingOf.
 */
export function readingDescriptor(reading) {
    if (reading.calc_cid) return { measures: `calc.${reading.kind}`, unit: '°C', type: reading.type };
    if (reading.duration_state != null) return { measures: DURATION.MEASURES, unit: DURATION.UNIT, type: null };
    return { measures: `${reading.cluster_id}.${reading.attribute_id}`, unit: reading.unit ?? null,
             type: reading.type ?? null };
}

/**
 * Can this reading wear a Range at all? A measurement (charted or
 * calculated), a duration ("Open for"), or one already wearing one. A state, a
 * rating or a descriptor ("Open", "Device rating", "AC") cannot — how long a
 * state has lasted is its duration's to grade.
 */
export function canWearRange(reading) {
    return !!reading && !!(reading.calc_cid || reading.is_telemetry || reading.band || reading.duration_state != null);
}

/**
 * Every reading in the house that could wear a Range: each real device's
 * telemetry readings (the headline included — a thermometer's temperature is
 * the reading most worth banding), its durations ("Open for"), and its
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
                if (a.is_telemetry && !a.is_utility) out.push({ ...a, device: d, service: s });
            }
            for (const r of durationReadings(s)) out.push({ ...r, device: d, service: s });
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
        const descriptor = readingDescriptor(r);
        if (byMeasures.has(descriptor.measures)) continue;
        const label = r.calc_cid ? t(`calc.kind_${r.kind}`)
            : r.duration_state != null ? t('range.measures_duration')
            : readingLabel(r, t);
        byMeasures.set(descriptor.measures, { measures: descriptor.measures, label, descriptor });
    }
    return [...byMeasures.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** What a Range's `measures` is, in words — from the house's readings, or the calculated kind. */
export function measuresLabel(measures, devices, t) {
    if (measures?.startsWith('calc.')) return t(`calc.kind_${measures.slice(5)}`);
    if (measures === DURATION.MEASURES) return t('range.measures_duration');
    return measuresOptions(devices, t).find(o => o.measures === measures)?.label ?? measures;
}

/** What a Range is about, in words: what it measures. */
export function rangeSubject(Range_, devices, t) {
    return measuresLabel(Range_?.measures, devices, t);
}
