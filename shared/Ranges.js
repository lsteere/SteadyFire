// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// RANGES — the band rule
// ============================================================================
// A Range is a named set of bands over a reading (design/Ranges_Design.md §3).
// This is the ONE rule for which band a value is in, shared by the server,
// which decides the live band, and the client, which only draws (the editor's
// preview, and the chart's band lines). The client never decides a live
// band: settle and dwell depend on history it does not have.
//
// A Range_ here is { measures, unit, settle, bands:
// [{ band_id, sort, name, level, lower_bound, dwell_seconds }] }, bands in any
// order.
//
// ★ ONE KIND OF RANGE. How long a state has lasted is a reading of its own —
// a DURATION ("Open for", design/Time_In_State_Design.md), seconds since the
// service entered that state, empty in any other — and a Range on it is an
// ordinary one that measures DURATION: "under 10 min, Left open, Left open
// long". It only rises and then empties, so it has no settle and no waits.
// ============================================================================

/**
 * Levels run 0 (normal) to 5 (worst) and are shown AS NUMBERS: a level is a
 * rank — the shade, and which band is worse — never a word. The six words it
 * once wore were air-quality words, and on any other Range they were wrong.
 */
export const LEVELS = Object.freeze([0, 1, 2, 3, 4, 5]);

/**
 * Does a band answer a band watch's When? `eq` asks for the band itself;
 * `gte` for the band or any worse — by LEVEL, within the one Range. `Band_` is
 * { range_cid, band_id, level } (a reading's band now), or null for no band.
 *
 * @param {{ range_cid, internal_value, comparison_operator }} Source_
 */
export function bandAnswers(Source_, Band_, Range_) {
    if (!Band_ || !Range_ || Band_.range_cid !== Source_.range_cid) return false;
    const Want_ = bandById(Range_, Number(Source_.internal_value));
    if (!Want_) return false;
    return Source_.comparison_operator === 'gte'
        ? Band_.level >= Want_.level
        : Band_.band_id === Want_.band_id;
}

/** What a duration measures — any state's, so one "Left open" fits "Unlocked for" too. */
export const DURATION = Object.freeze({ MEASURES: 'duration', UNIT: 's' });

/** Does this Range grade a duration ("Open for") rather than a measured value? */
export function isDurationRange(Range_) {
    return Range_?.measures === DURATION.MEASURES;
}

/**
 * Can a time Range time this attribute? The catalog says it is a SITUATION
 * that lasts (`is_timeable`, migration 3047: a door open, a light on), it is a
 * named state (mapped — that is where its states come from), and its changes
 * are LOGGED — a restart recovers when the state began from its last logged
 * change, so a state nobody logs would be timed from the restart instead.
 *
 * ★ is_timeable is opt-in, not inferred from the other two: they let in a
 * device's own air-quality rating, which has already graded the air into
 * levels — "bad air too long" is a Range on the measured value.
 *
 * @param {object} attrDef - an attribute_dict row
 */
/**
 * The longest a watch may wait on a state ("is Open · for at least …",
 * design/Time_In_State_Design.md §5) — a week, the Range editor's longest wait.
 */
export const MAX_HELD_HOURS = 168;

export function isTimeable(attrDef) {
    return !!attrDef?.is_timeable && attrDef.value_category === 'mapped' && !!attrDef.log_changes;
}

/** The bands in value order: the open-bottomed band first. */
export function sortedBands(Range_) {
    return [...(Range_?.bands || [])].sort((a, b) => a.sort - b.sort);
}

/**
 * How far below edge `i` (the start of band i) a value must fall to move DOWN
 * into band i − 1: the Range's settle — or nothing, when band i − 1 has a wait.
 *
 * ★ SETTLE AND A WAIT ARE BOTH HYSTERESIS, AND THEY MUST NOT STACK. A band with
 * a wait is left the way it is entered: that long on the far side of its real
 * edge. Stacked, "70% or more for a day" took a day at or above 70 to enter and
 * a day below 65 to leave, so a crawl space sitting at 65–69% stayed in it for
 * days (2026-10-08). Settle is for bands with no wait, where it is the only
 * thing that stops a reading flapping on a boundary.
 */
export function settleBelow(Range_, i) {
    const bands = sortedBands(Range_);
    return bands[i - 1]?.dwell_seconds ? 0 : (Number(Range_?.settle) || 0);
}

/**
 * The band a value is in, with SETTLE applied.
 *
 * Moving up into a band happens at its lower edge. Moving back down needs the
 * value to fall `settle` below the edge of the band it is in — so a reading
 * hovering on a boundary enters the band once and stays, instead of flapping.
 * Every band at or below the current one has its edge lowered by settle (except
 * where the band below waits — settleBelow); every band above it keeps its
 * real edge.
 *
 * A null value is in no band — never the first one.
 *
 * @param {object}      Range_
 * @param {number|null} value            - already in the Range's unit
 * @param {number|null} current_band_id  - the band it is in now, if any
 * @returns {number|null} band_id
 */
export function bandForValue(Range_, value, current_band_id = null) {
    if (!Number.isFinite(value)) return null;
    const bands = sortedBands(Range_);
    if (bands.length === 0) return null;
    const current = bands.findIndex(b => b.band_id === current_band_id);

    let found = bands[0].band_id;
    for (let i = 1; i < bands.length; i++) {
        const edge = bands[i].lower_bound - (current >= 0 && i <= current ? settleBelow(Range_, i) : 0);
        if (value >= edge) found = bands[i].band_id;
    }
    return found;
}

/** One band of a Range by id, or null. */
export function bandById(Range_, band_id) {
    return (Range_?.bands || []).find(b => b.band_id === band_id) ?? null;
}

/** The highest level among these bands; null when there are none. */
export function worstLevel(Bands_) {
    let worst = null;
    for (const B_ of Bands_ || []) {
        if (B_ && Number.isFinite(B_.level) && (worst == null || B_.level > worst)) worst = B_.level;
    }
    return worst;
}

// ── What a reading measures, in what unit ──────────────────────────────────
// A reading is described by { measures, unit, type }: '1029.0' / '%' / null
// for a humidity, 'calc.dew_gap' / '°C' / 'temperature_delta' for a gap. Every
// value travels in the SYSTEM's units, so a temperature is °C.

/** The two value types whose unit is the user's choice of °C or °F. */
export function isTemperatureKind(type) {
    return type === 'temperature' || type === 'temperature_delta';
}

/** The units a Range on this reading may be written in. */
export function unitsFor(reading) {
    if (isTemperatureKind(reading?.type)) return ['°C', '°F'];
    return reading?.unit ? [reading.unit] : [];
}

/**
 * A value in the system's unit, converted into the Range's unit. Null when it
 * cannot be converted — never graded in the wrong unit.
 *
 * A temperature is affine (°F = °C × 9/5 + 32); a temperature DIFFERENCE is
 * only scaled (×9/5). Every other reading must already be in the Range's unit
 * until unit conversion lands (phase 2d).
 */
export function toRangeUnit(value, reading, range_unit) {
    if (!Number.isFinite(value)) return null;
    if (isTemperatureKind(reading?.type)) {
        if (range_unit === '°C') return value;
        if (range_unit === '°F') return reading.type === 'temperature' ? value * 9 / 5 + 32 : value * 9 / 5;
        return null;
    }
    return range_unit == null || range_unit === reading?.unit ? value : null;
}

/**
 * The inverse: a value in the Range's unit (a band's edge) back in the
 * system's unit, where the reading's history is drawn. Null when it cannot be.
 */
export function fromRangeUnit(value, reading, range_unit) {
    if (!Number.isFinite(value)) return null;
    if (isTemperatureKind(reading?.type)) {
        if (range_unit === '°C') return value;
        if (range_unit === '°F') return reading.type === 'temperature' ? (value - 32) * 5 / 9 : value * 5 / 9;
        return null;
    }
    return range_unit == null || range_unit === reading?.unit ? value : null;
}

/**
 * A number written in one of a reading's units, rewritten in another — what
 * the editor does to every edge when the unit is switched, so 10 °C becomes
 * 50 °F rather than 10 °F. A DIFFERENCE (settle; any value of a gap) is only
 * scaled. Null when it cannot be converted.
 */
export function convertRangeUnit(value, reading, from_unit, to_unit, { difference = false } = {}) {
    const R_ = difference && isTemperatureKind(reading?.type) ? { ...reading, type: 'temperature_delta' } : reading;
    return toRangeUnit(fromRangeUnit(value, R_, from_unit), R_, to_unit);
}

/**
 * Why this Range cannot be worn by this reading — an i18n key — or null when
 * it fits. Said by name, never silently skipped.
 */
export function attachProblem(Range_, reading) {
    if (!Range_ || !reading) return 'range.problem_unknown';
    if (Range_.measures !== reading.measures) return 'range.problem_measures';
    if (!unitsFor(reading).includes(Range_.unit ?? reading.unit)) return 'range.problem_unit';
    return null;
}

/**
 * What is wrong with a Range as written — an i18n key — or null. The save
 * refuses with the same key the editor shows.
 */
export function rangeProblem(Range_) {
    if (!Range_?.name?.trim()) return 'range.problem_name';
    if (!Range_.measures) return 'range.problem_no_measures';
    const time  = isDurationRange(Range_);
    const bands = sortedBands(Range_);
    if (bands.length < 2) return 'range.problem_two_bands';
    if (!(Number(Range_.settle) >= 0)) return 'range.problem_settle';
    // A duration only rises, then empties: nothing to settle, nothing to wait for.
    if (time && (Number(Range_.settle) > 0 || bands.some(b => b.dwell_seconds))) return 'range.problem_duration_wait';
    const ids = new Set();
    for (let i = 0; i < bands.length; i++) {
        const B_ = bands[i];
        if (!B_.name?.trim()) return 'range.problem_band_name';
        if (!LEVELS.includes(B_.level)) return 'range.problem_level';
        // A band not yet saved has no id; the server mints one.
        if (B_.band_id != null) {
            if (ids.has(B_.band_id)) return 'range.problem_band_id';
            ids.add(B_.band_id);
        }
        if (B_.dwell_seconds != null && !(Number.isInteger(B_.dwell_seconds) && B_.dwell_seconds > 0)) {
            return 'range.problem_dwell';
        }
        if (i === 0) continue;
        if (!Number.isFinite(B_.lower_bound)) return 'range.problem_bound';
        // A duration band starts some whole number of seconds into the state.
        if (time && !(Number.isInteger(B_.lower_bound) && B_.lower_bound > 0)) return 'range.problem_bound';
        // The first band has no lower edge, so order starts at the second.
        if (i > 1 && B_.lower_bound <= bands[i - 1].lower_bound) return 'range.problem_order';
    }
    return null;
}

/**
 * The worst band in force among these readings — each carrying `band`, as the
 * device projection ships it — or null when none is in a band. `readings` are
 * the ones AT that level; `name` is the first one's band.
 *
 * The picture is chosen from `level` (ImageStates level rows), and the band's
 * NAME is printed under the picture, in that level's shade.
 */
export function worstBand(readings) {
    let level = null;
    for (const r of readings || []) {
        if (r?.band?.band_id != null && (level == null || r.band.level > level)) level = r.band.level;
    }
    if (level == null) return null;
    const at = (readings || []).filter(r => r?.band?.band_id != null && r.band.level === level);
    return { level, name: at[0].band.name, readings: at };
}
