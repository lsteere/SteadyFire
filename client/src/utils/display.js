// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// display.js
// ============================================================================
// How a VALUE is written out for a person: attribute readings, temperatures in
// the user's own scale, clocks and dates in their format. Pure — every one of
// these takes the value plus the user's settings and returns a string, so the
// same reading is spelled identically wherever it appears.
// ============================================================================

import { parseYmd } from '../../../shared/DateRules.js';

// A byte count as a person reads one: GB from 1 GB up, MB below. Binary units
// under the decimal names, as `df -h` and `free -h` print them, so the System
// card agrees with a shell.
export function formatBytes(bytes) {
    const GB = 2 ** 30;
    const [n, unit] = bytes >= GB ? [bytes / GB, 'GB'] : [bytes / 2 ** 20, 'MB'];
    return `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit}`;
}

export function formatValue(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
}

// Format a raw attribute value using semantic type metadata and user settings.
// Returns a formatted string for known types, or null for unknown types
// (caller should fall back to display_value in that case).
//
// type: value from attribute_dict.type (e.g. 'temperature'), or null
// settings: user settings object, e.g. { temperature: 'C' | 'F' }
// precision: decimal places to display (from attribute_dict.precision); the
//   rounding is applied AFTER unit conversion so °F honors it too. Defaults to 1.
export function formatAttributeValue(value, type, settings, precision = 1) {
    if (type === 'temperature' && value != null) {
        // value is already in Celsius — the server's linear multiplier (0.01) has
        // already been applied before getAttribute() returns it. The server keeps
        // temperature stored at ≥1 decimal °C, so rounding to `precision` here
        // (even 0) yields smooth, correct values in either unit.
        const decimals = Number.isInteger(precision) ? precision : 1;
        const celsius  = parseFloat(value);
        const shown    = settings?.temperature === 'F' ? (celsius * 9 / 5) + 32 : celsius;
        return `${shown.toFixed(decimals)}°`;
    }
    if (type === 'temperature_delta' && value != null) {
        // A DIFFERENCE between two temperatures (a dew point gap): scaled by
        // 9/5 and never offset. A 1 °C gap is 1.8 °F — adding 32 would print
        // 33.8 °F, and that wrong answer looks believable, which is why a gap
        // is its own type and not a temperature.
        const decimals = Number.isInteger(precision) ? precision : 1;
        const celsius  = parseFloat(value);
        const shown    = settings?.temperature === 'F' ? celsius * 9 / 5 : celsius;
        return `${shown.toFixed(decimals)}°`;
    }
    return null;
}

// Resolve the display text for a primary state attribute. Applies semantic
// formatting (e.g. temperature unit) first, then falls back to the
// server-supplied display_value, then the raw value. Returns '' when there is
// nothing to show. Single source of truth for primary AND secondary service
// value text on the device card.
export function primaryAttrText(primaryAttr, settings) {
    if (!primaryAttr) return '';
    const formatted = formatAttributeValue(primaryAttr.value, primaryAttr.type, settings, primaryAttr.precision);
    return (formatted !== null
        ? String(formatted)
        : (primaryAttr.display_value ?? String(primaryAttr.value ?? ''))).trim();
}

// A reading's value as its chip prints it: a calculated reading by its type, a
// sent one as its attribute formats ("21.5 °C", "48 %").
export function readingValueText(reading, settings) {
    return reading?.calc_cid
        ? formatAttributeValue(reading.value, reading.type, settings, 1)
        : primaryAttrText(reading, settings);
}

// Should this attribute's value render in the active ("hot") color on a card?
// True when the attribute is explicitly hot (hot_value === 1) OR when it has no
// hot/cold concept at all (hot_value == null) — i.e. telemetry/measurement
// readings such as temperature, humidity, and illuminance, which read as live
// data and should stand out while the service is online. Only explicitly
// "cold" states (hot_value === 0, e.g. Off / Closed / Unoccupied) stay dim.
export function isHotValue(attr) {
    return !!attr && attr.hot_value !== 0;
}

// Is this value type a temperature or a temperature difference — the two
// types whose unit follows the user's °F/°C setting rather than the reading.
export function isTemperatureType(type) {
    return type === 'temperature' || type === 'temperature_delta';
}

// The unit a temperature is shown in, per the user's setting. One expression so
// a label and the numbers beside it can never disagree.
export function tempUnitLabel(settings) {
    return settings?.temperature === 'F' ? '°F' : '°C';
}

// A Celsius number (what the server and device speak) in the user's unit.
// Bounds, not just readings: a setpoint's limits arrive in Celsius, and an input
// offering 16–32 to someone typing 72 is worse than offering no limits at all.
export function toDisplayTemp(celsius, settings) {
    if (celsius == null) return null;
    return settings?.temperature === 'F' ? (celsius * 9 / 5) + 32 : celsius;
}

/**
 * The inverse — a number the user typed, in Celsius.
 *
 * ★★ THE PAIR IS THE WHOLE RULE, and only one half of it existed. Every surface
 * converted Celsius OUT for display and nothing converted the answer back, so a
 * setpoint typed as 71 was stored and sent as the number 71 — read by a Matter
 * thermostat as 0.71 °C, refused, and never reported as a failure. Anything that
 * READS a temperature with toDisplayTemp must WRITE it back through here.
 *
 * ⚠ NOT ROUNDED. 71 °F is 21.67 °C and the rounding belongs to the wire, where
 * ValueResolver.toWire does it against the attribute's own multiplier; rounding
 * to a whole °C here would move a whole-degree °F setpoint by nearly two.
 */
export function fromDisplayTemp(value, settings) {
    if (value == null || value === '') return null;
    const val = parseFloat(value);
    if (isNaN(val)) return null;
    return settings?.temperature === 'F' ? (val - 32) * 5 / 9 : val;
}

// Inverse of formatAttributeValue — a display-unit string back in the units the
// system itself stores and speaks (Celsius for a temperature, the plain number
// otherwise). NOT the protocol's encoding: the hundredths a Matter setpoint
// travels in are applied by ValueResolver.toWire on the server, because that
// scaling is Matter's and has no business in a client.
export function parseAttributeValue(displayValue, type, settings) {
    if (type === 'temperature') {
        const celsius = fromDisplayTemp(displayValue, settings);
        return celsius == null ? displayValue : celsius;
    }
    const n = parseFloat(displayValue);
    return isNaN(n) ? displayValue : n;
}

// Full date + time, honoring the user's time_format (12h/24h) + timezone.
export function formatDate(value, settings) {
    if (!value) return '';
    const d = new Date(value);
    if (isNaN(d)) return String(value);
    const tz = settings?.timezone ? { timeZone: settings.timezone } : {};
    return d.toLocaleString(undefined, {
        year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit',
        hour12: settings?.time_format !== '24h',
        ...tz,
    });
}

// Time-of-day for a timestamp/Date, honoring time_format (12h/24h) + timezone.
export function formatTime(value, settings) {
    if (!value) return '';
    const d = new Date(value);
    if (isNaN(d)) return String(value);
    const tz = settings?.timezone ? { timeZone: settings.timezone } : {};
    return d.toLocaleTimeString(undefined, {
        hour: 'numeric', minute: '2-digit',
        hour12: settings?.time_format !== '24h',
        ...tz,
    });
}

// Format a wall-clock "HH:MM" string (a time-of-day, not an instant — so no
// timezone) according to the user's time_format. Defaults to 12h when unset.
export function formatClock(hhmm, settings) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '');
    if (!m) return hhmm ?? '';
    if (settings?.time_format === '24h') return `${m[1].padStart(2, '0')}:${m[2]}`;
    let h = Number(m[1]);
    const ap = h < 12 ? 'AM' : 'PM';
    h = ((h + 11) % 12) + 1;
    return `${h}:${m[2]} ${ap}`;
}

// formatClock where a few characters is all there is (a calendar day): "3p",
// "3:30p", or "15:00" on a 24-hour clock.
export function formatClockShort(hhmm, settings) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '');
    if (!m || settings?.time_format === '24h') return formatClock(hhmm, settings);
    const h = Number(m[1]);
    return `${((h + 11) % 12) + 1}${m[2] === '00' ? '' : `:${m[2]}`}${h < 12 ? 'a' : 'p'}`;
}

// Today on the SERVER clock, as 'YYYY-MM-DD' — never the phone's own day, which
// is wrong for a phone that is travelling (design/Dates_Design.md D13).
export function houseToday(settings) {
    const tz = settings?.timezone ? { timeZone: settings.timezone } : {};
    return new Date().toLocaleDateString('en-CA', tz);
}

// Now on the SERVER clock, as 'YYYY-MM-DD HH:MM' — wall-clock text that sorts
// as time does, the form a reminder's own day and time are stored in.
export function houseNow(settings) {
    const tz = settings?.timezone ? { timeZone: settings.timezone } : {};
    const d  = new Date();
    const time = d.toLocaleTimeString('en-GB', { ...tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return `${d.toLocaleDateString('en-CA', tz)} ${time}`;
}

// A wall-clock day ('YYYY-MM-DD', not an instant — so no timezone) as the UTC
// midnight that formats as that day, or null when it is not a real day. The
// three formatters below read a day through this alone.
function _wallDay(ymdStr) {
    const P_ = parseYmd(ymdStr);
    return P_ ? new Date(Date.UTC(P_.year, P_.month - 1, P_.day)) : null;
}

// A wall-clock day: "Thu, Nov 20", with the year added when it is not
// `today`'s.
export function formatWallDate(ymdStr, today, { weekday = true } = {}) {
    const d = _wallDay(ymdStr);
    if (!d) return ymdStr ?? '';
    return d.toLocaleDateString(undefined, {
        ...(weekday ? { weekday: 'short' } : {}),
        month: 'short', day: 'numeric',
        ...(today && today.slice(0, 4) !== ymdStr.slice(0, 4) ? { year: 'numeric' } : {}),
        timeZone: 'UTC',
    });
}

// The month a wall-clock day falls in: "November 2026" — a heading for a list
// of dates.
export function formatWallMonth(ymdStr) {
    return _wallDay(ymdStr)?.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) ?? '';
}

// The weekday a wall-clock day falls on, short: "Sun" — a calendar's column
// heading.
export function formatWallWeekday(ymdStr) {
    return _wallDay(ymdStr)?.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }) ?? '';
}

// Format a timestamp as "Today, 8:10 PM", "Yesterday, 8:10 PM", or "Apr 26, 8:10 PM".
// Respects the user's time_format (12h/24h) and timezone settings.
export function formatDateTime(timestamp, settings) {
    if (!timestamp) return null;
    const d      = new Date(timestamp);
    const tzOpts = settings?.timezone ? { timeZone: settings.timezone } : {};
    const is12h  = settings?.time_format !== '24h';

    // Compare calendar dates in the user's timezone using a reliable ISO string
    const todayStr = new Date().toLocaleDateString('en-CA', tzOpts);
    const yestStr  = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', tzOpts);
    const itemStr  = d.toLocaleDateString('en-CA', tzOpts);

    const time = d.toLocaleTimeString(undefined, {
        hour: 'numeric', minute: '2-digit', hour12: is12h, ...tzOpts,
    });

    if (itemStr === todayStr) return `Today, ${time}`;
    if (itemStr === yestStr)  return `Yesterday, ${time}`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...tzOpts }) + `, ${time}`;
}

// The timestamp shown beside a service's primary reading. Prefers the ATTRIBUTE's
// OWN last-changed time so the time always corresponds to the value it sits
// beside. When that attribute has no recorded change yet, falls back to the
// device's first-seen date (node.date_commissioned), labelled "Added <date>" so
// it can never be misread as the attribute's own change moment. Null when neither
// is available. Centralised so the card and the service detail hero agree.
export function serviceTimestampLabel(primaryAttr, firstSeen, settings, t) {
    const own = formatDateTime(primaryAttr?.last_changed ?? null, settings);
    if (own) return own;
    const added = formatDateTime(firstSeen ?? null, settings);
    return added ? t('device.added_on', { date: added }) : null;
}

// Compact elapsed-since label ("<1m" / "5m" / "2h" / "3d") for a timestamp:
// an outage, a hold, a timed state. Returns null when no timestamp. Symbols
// rather than words, so it needs no translation.
// A length of time, its two largest parts: "2 hours 15m", "3 days 4 hours",
// "45s". Days and hours in words, minutes and seconds abbreviated (user,
// 2026-12-14); translated, unlike shared formatDurationWords (server messages).
export function durationText(total_seconds, t) {
    let s = Math.max(0, Math.round(Number(total_seconds) || 0));
    const parts = [];
    for (const [key, size] of [['days', 86400], ['hours', 3600], ['minutes', 60], ['seconds', 1]]) {
        const n = Math.floor(s / size);
        s -= n * size;
        if (n > 0 || (key === 'seconds' && parts.length === 0)) parts.push(t(`duration.count_${key}`, { count: n }));
        if (parts.length === 2) break;
        if (parts.length === 1 && n === 0) break;
    }
    return parts.join(' ');
}

export function formatElapsedSince(since) {
    if (!since) return null;
    const ms = Date.now() - new Date(since).getTime();
    if (ms < 60000) return '<1m';
    const m = Math.floor(ms / 60000);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h`;
    return `${Math.floor(h / 24)}d`;
}