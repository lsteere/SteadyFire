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
// ★ A RANGE GRADES A MEASURED VALUE. How long a state has lasted is not graded
// by one: "left open" is a time typed on the watch's When, and "Open · 23m" is
// a plain counter (design/Time_In_State_Design.md §5, §9).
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

/**
 * The longest any wait may be: a band's Must stay ("above 60% for two days")
 * and a watch's "for at least" on a state (design/Time_In_State_Design.md §5).
 * A week — the engine rebuilds a Must stay from up to 14 days of raw
 * telemetry, so a week is well inside it.
 */
export const MAX_WAIT_HOURS = 168;

/**
 * Can this attribute's state be timed? The catalog says it is a SITUATION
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
export function isTimeable(attrDef) {
    return !!attrDef?.is_timeable && attrDef.value_category === 'mapped' && !!attrDef.log_changes;
}

/** The bands in value order: the open-bottomed band first. */
export function sortedBands(Range_) {
    return [...(Range_?.bands || [])].sort((a, b) => a.sort - b.sort);
}

/**
 * How far past edge `i` (the start of band i) a value must go to cross it, in
 * each direction: `{ up, down }`. Settle is spent on the crossing back to the
 * BETTER band, the recovery; the crossing into the worse band happens at the
 * real edge. Which side is better is the bands' levels, so a Range whose bad
 * side is LOW (pipe freeze, condensing) warns at its edge too. Equal levels
 * keep the plain rule: settle on the way down.
 *
 * ★ SETTLE AND A WAIT ARE BOTH HYSTERESIS, AND THEY MUST NOT STACK. A band with
 * a wait is left the way it is entered: that long on the far side of its real
 * edge. Stacked, "70% or more for a day" took a day at or above 70 to enter and
 * a day below 65 to leave, so a crawl space sitting at 65–69% stayed in it for
 * days (2026-10-08). So no settle where the band being returned to waits.
 */
export function settleAt(Range_, i) {
    const bands  = sortedBands(Range_);
    const settle = Number(Range_?.settle) || 0;
    const Below_ = bands[i - 1], Above_ = bands[i];
    if (Above_.level < Below_.level) return { up: Above_.dwell_seconds ? 0 : settle, down: 0 };
    return { up: 0, down: Below_.dwell_seconds ? 0 : settle };
}

/**
 * The band a value is in, with SETTLE applied.
 *
 * A value crosses into a worse band at its edge, and back into the better one
 * only once it is `settle` past the edge (settleAt) — so a reading hovering on
 * a boundary enters the band once and stays, instead of flapping. A value with
 * no current band is placed by the real edges.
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
        let edge = bands[i].lower_bound;
        if (current >= 0) {
            const { up, down } = settleAt(Range_, i);
            edge += i <= current ? -down : up;
        }
        if (value >= edge) found = bands[i].band_id;
    }
    return found;
}

/**
 * Is SETTLE what keeps a value in the band it is in — past the real edge, not
 * yet far enough to change back? Then where it will: `{ band, at, rising }`, the
 * better band and the value it returns at (rising: that value or more; else
 * below it). Null otherwise, a band kept by a wait included.
 *
 * @param {object}      Range_
 * @param {number|null} value            - already in the Range's unit
 * @param {number|null} current_band_id  - the band the server says it is in
 */
export function settleHolds(Range_, value, current_band_id) {
    if (!Number.isFinite(value)) return null;
    const bands   = sortedBands(Range_);
    const current = bands.findIndex(b => b.band_id === current_band_id);
    if (current < 0) return null;
    if (current + 1 < bands.length) {
        const edge = bands[current + 1].lower_bound;
        const at   = edge + settleAt(Range_, current + 1).up;
        if (value >= edge && value < at) return { band: bands[current + 1], at, rising: true };
    }
    if (current > 0) {
        const edge = bands[current].lower_bound;
        const at   = edge - settleAt(Range_, current).down;
        if (value < edge && value >= at) return { band: bands[current - 1], at, rising: false };
    }
    return null;
}

/** One band of a Range by id, or null. */
export function bandById(Range_, band_id) {
    return (Range_?.bands || []).find(b => b.band_id === band_id) ?? null;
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
    const bands = sortedBands(Range_);
    if (bands.length < 2) return 'range.problem_two_bands';
    if (!(Number(Range_.settle) >= 0)) return 'range.problem_settle';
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
