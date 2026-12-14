// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CALCULATED READINGS — the kinds and their formulas
// ============================================================================
// A calculated reading is a value no device sends, computed from readings that
// devices do send (design/Ranges_Design.md §5). Shared because the server
// computes it live and backfills its history, and the client's "＋ Calculated
// reading" sheet has to offer the same kinds with the same inputs.
//
// Every value is in the SYSTEM's units (°C, %), the same as a stored attribute
// value. The client converts at display, and `type` tells it how:
//
//   'temperature'        a temperature:  °F = °C × 9/5 + 32
//   'temperature_delta'  a DIFFERENCE between two temperatures: °F = °C × 9/5.
//                        ⚠ No +32. A 1 °C gap is 1.8 °F, not 33.8 °F — and the
//                        wrong answer looks plausible, which is why a gap is its
//                        own type rather than a temperature.
//
// Magnus constants (a = 17.62, b = 243.12 °C) are physics, not configuration.
// They hold over -45 °C to 60 °C, which covers any room or crawl space.
// ============================================================================

const _MAGNUS_A = 17.62;
const _MAGNUS_B = 243.12;

/**
 * The temperature at which this air's water condenses, in °C.
 * Null when either input is missing or the humidity is zero or below.
 *
 * ★ A humidity over 100% counts AS 100% (user, 2026-12-14). A sensor reads
 * a little over while the air is saturated, and refusing it blanked the dew
 * point gap at the one moment it should read 0. Air cannot hold more than
 * saturation, so the dew point never passes the air temperature and the gap
 * never goes below 0 — a negative number is the condensation margin, a
 * SURFACE against the air (dropped, D5), not this.
 *
 * @param {number} temperature_c
 * @param {number} humidity_pct
 * @returns {number|null}
 */
export function dewPoint(temperature_c, humidity_pct) {
    if (!Number.isFinite(temperature_c) || !Number.isFinite(humidity_pct)) return null;
    if (humidity_pct <= 0) return null;
    humidity_pct = Math.min(humidity_pct, 100);
    const gamma = Math.log(humidity_pct / 100) + (_MAGNUS_A * temperature_c) / (_MAGNUS_B + temperature_c);
    return (_MAGNUS_B * gamma) / (_MAGNUS_A - gamma);
}

/**
 * Air temperature minus its dew point, in °C. Small means anything cooler than
 * the air gets wet.
 *
 * @param {number} temperature_c
 * @param {number} humidity_pct
 * @returns {number|null}
 */
export function dewGap(temperature_c, humidity_pct) {
    const dp = dewPoint(temperature_c, humidity_pct);
    return dp == null ? null : temperature_c - dp;
}

/**
 * The kinds a calculated reading can be. `roles` are its inputs in the order
 * the sheet asks for them; each names the attribute `type` it accepts.
 */
export const CALC_KINDS = Object.freeze({
    dew_point: {
        // The name it is made with (Calc.syncNode, Kit.syncCalcs) —
        // English, like every stored name; renamed freely after.
        name:         'Dew point',
        type:         'temperature',
        roles:        [{ role: 'temperature', attr_type: 'temperature' },
                       { role: 'humidity',    attr_type: 'humidity' }],
        compute:      ({ temperature, humidity }) => dewPoint(temperature, humidity),
    },
    dew_gap: {
        name:         'Dew point gap',
        type:         'temperature_delta',
        roles:        [{ role: 'temperature', attr_type: 'temperature' },
                       { role: 'humidity',    attr_type: 'humidity' }],
        compute:      ({ temperature, humidity }) => dewGap(temperature, humidity),
    },
});

/**
 * ★ THE ONE RULE for which calculated readings a host makes (2026-10-29): by
 * CAPABILITY, never by type — a service or kit makes every kind whose inputs
 * it has, the way a control is earned by what a service can do. Each role
 * takes the FIRST source of its type, in the order given: a thermostat's
 * LocalTemperature (attribute 0) before its OutdoorTemperature (1), a kit's
 * members in member order.
 *
 * @param {Array<{attribute_cid: string, type: string}>} sources
 * @returns {Array<{kind: string, inputs: Object<string, string>}>}
 */
export function calcsFrom(sources) {
    const out = [];
    for (const [kind, Kind_] of Object.entries(CALC_KINDS)) {
        const inputs = {};
        for (const { role, attr_type } of Kind_.roles) {
            const source = sources.find(S_ => S_.type === attr_type);
            if (source) inputs[role] = source.attribute_cid;
        }
        if (Object.keys(inputs).length === Kind_.roles.length) out.push({ kind, inputs });
    }
    return out;
}

/**
 * Compute one calculated reading from its inputs, keyed by role.
 * Null when the kind is unknown or any input is missing.
 *
 * @param {string} kind
 * @param {Object<string, number|null>} values
 * @returns {number|null}
 */
export function computeCalc(kind, values) {
    const Kind_ = CALC_KINDS[kind];
    if (!Kind_) return null;
    for (const { role } of Kind_.roles) {
        if (!Number.isFinite(values?.[role])) return null;
    }
    const value = Kind_.compute(values);
    return Number.isFinite(value) ? value : null;
}
