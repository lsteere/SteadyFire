// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ShownValue.js — the number Sensor History prints for a value
// ============================================================================
// One rule for the chart's axis, the table's Value column, and the server's
// "did it change" test behind that table. The table lists a value only when
// it CHANGES AS SHOWN (user, 2026-12-14): a calculated attribute is stored at
// full precision (7.768796886006049), so comparing stored values would list
// "7.8, 7.8, 7.8". Comparing what is printed needs both sides to round the
// same way, which is why the rule lives here and not in either of them.
//
// Temperatures are shown in the user's °F/°C, so a change is judged in that
// unit: one decimal after conversion, as formatAttributeValue prints them.
// Anything else: one decimal, whole numbers from 100 up.
// ============================================================================

import { isTemperatureKind } from './Ranges.js';

/**
 * @param {number}      value             - stored value (temperatures in °C)
 * @param {string|null} type              - attribute_dict.type
 * @param {'C'|'F'}     temperature_unit  - the user's temperature setting
 * @returns {number|null} the value as shown, or null when it is not a number
 */
export function shownValue(value, type, temperature_unit) {
    const v = Number(value);
    if (value == null || !Number.isFinite(v)) return null;
    if (isTemperatureKind(type)) {
        const f = temperature_unit === 'F';
        // A temperature DIFFERENCE is only scaled, never offset.
        const shown = type === 'temperature' ? (f ? v * 9 / 5 + 32 : v) : (f ? v * 9 / 5 : v);
        return Number(shown.toFixed(1));
    }
    return Math.abs(v) >= 100 ? Math.round(v) : Number(v.toFixed(1));
}
