// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// color.js
// ============================================================================
// Colour maths for the light controls — pure functions, no React, beside
// level.js for the same reason level.js exists: a .jsx file cannot be loaded
// under plain node, so a rule that deserves testing lives in a .js sibling.
//
// Everything here converts SOMETHING A DEVICE REPORTS into a CSS colour to
// paint with. Nothing here talks to a device: the wire units (mireds, 0–254
// hue) are the protocol adapter's business, and by the time a value arrives
// here it is already in the units the system speaks — Kelvin, and hue in
// degrees.
//
// ★ PAINT AT FULL VALUE. Every swatch below is drawn as if the lamp were at
// 100% brightness. A bulb sitting at 1% is still emitting the colour the user
// picked, and multiplying the swatch by the level would render it black —
// telling the user their colour is gone when only the brightness is.
// ============================================================================

/** Clamp to a byte and round — the shape every channel below ends in. */
function _byte(n) {
    return Math.max(0, Math.min(255, Math.round(n)));
}

/** `r,g,b` triple → a CSS colour string. */
export function rgbToCss([r, g, b]) {
    return `rgb(${_byte(r)}, ${_byte(g)}, ${_byte(b)})`;
}

/**
 * Colour temperature in Kelvin → approximate sRGB.
 *
 * Tanner Helland's piecewise fit to the black-body curve, which is the
 * standard approximation for exactly this job: showing a person which end of
 * the warm/cool range they are on. It is not colorimetrically exact and does
 * not need to be — the slider it paints is labelled in Kelvin, and the
 * gradient is there to say "this end is candlelight, that end is daylight".
 *
 * Valid roughly 1000–40000 K; clamped, because a device is free to report a
 * physical limit outside the fit's range and a swatch must still paint.
 *
 * @param {number} kelvin
 * @returns {number[]} [r, g, b], 0–255
 */
export function kelvinToRgb(kelvin) {
    const k = Math.max(1000, Math.min(40000, Number(kelvin) || 0)) / 100;

    const r = k <= 66
        ? 255
        : 329.698727446 * Math.pow(k - 60, -0.1332047592);

    const g = k <= 66
        ? 99.4708025861 * Math.log(k) - 161.1195681661
        : 288.1221695283 * Math.pow(k - 60, -0.0755148492);

    const b = k >= 66
        ? 255
        : k <= 19
            ? 0
            : 138.5177312231 * Math.log(k - 10) - 305.0447927307;

    return [_byte(r), _byte(g), _byte(b)];
}

/**
 * Hue (0–360°) and saturation (0–100%) → sRGB, at full value.
 *
 * Plain HSV with V pinned to 1 — see the file header for why V is not the
 * lamp's brightness.
 *
 * @param {number} hue_deg
 * @param {number} sat_pct
 * @returns {number[]} [r, g, b], 0–255
 */
export function hueSatToRgb(hue_deg, sat_pct) {
    const h = ((Number(hue_deg) || 0) % 360 + 360) % 360;
    const s = Math.max(0, Math.min(100, Number(sat_pct) || 0)) / 100;

    const c = s;                               // chroma, at V = 1
    const x = c * (1 - Math.abs((h / 60) % 2 - 1));
    const m = 1 - c;

    const [r, g, b] =
          h <  60 ? [c, x, 0]
        : h < 120 ? [x, c, 0]
        : h < 180 ? [0, c, x]
        : h < 240 ? [0, x, c]
        : h < 300 ? [x, 0, c]
        :           [c, 0, x];

    return [_byte((r + m) * 255), _byte((g + m) * 255), _byte((b + m) * 255)];
}

/**
 * CIE 1931 xy → sRGB, at full value.
 *
 * For a device reporting its colour in XY rather than hue/saturation. Y is
 * pinned to 1 for the reason in the file header, then the XYZ triple is taken
 * through the sRGB matrix and gamma, and normalised so the brightest channel
 * is full — a hue is what is wanted here, not a luminance.
 *
 * @param {number} x  - CIE x, 0–1
 * @param {number} y  - CIE y, 0–1
 * @returns {number[]} [r, g, b], 0–255
 */
export function xyToRgb(x, y) {
    const cx = Number(x) || 0;
    const cy = Number(y) || 0;
    if (cy <= 0) return [0, 0, 0];

    const X = cx / cy;
    const Y = 1;
    const Z = (1 - cx - cy) / cy;

    let r =  3.2406 * X - 1.5372 * Y - 0.4986 * Z;
    let g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z;
    let b =  0.0557 * X - 0.2040 * Y + 1.0570 * Z;

    // Out-of-gamut coordinates come back negative; the honest fix at this size
    // is to clip, not to hunt the gamut boundary.
    const gamma = v => {
        const c = Math.max(0, v);
        return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    };
    [r, g, b] = [gamma(r), gamma(g), gamma(b)];

    const peak = Math.max(r, g, b, 1e-6);
    return [_byte((r / peak) * 255), _byte((g / peak) * 255), _byte((b / peak) * 255)];
}

/**
 * The warm and cool ends of a device's colour-temperature range, in Kelvin.
 *
 * ★★ THE NAMES LIE, AND THIS IS THE WHOLE REASON THIS FUNCTION EXISTS.
 * The attributes are ColorTempPhysicalMinMireds and …MaxMireds, and MIN MIREDS
 * IS THE COOL END — mireds run inversely to Kelvin. The values have already
 * been converted to Kelvin by the time they reach the client, so "Min" arrives
 * holding the LARGER number: a live bulb reports min = 154 mireds = 6494 K and
 * max = 400 mireds = 2500 K. Sort the pair; never trust which one is called
 * min.
 *
 * @param {number} a - one physical limit, in Kelvin
 * @param {number} b - the other
 * @returns {{warm: number, cool: number}}
 */
export function kelvinRange(a, b) {
    const lo = Math.min(Number(a), Number(b));
    const hi = Math.max(Number(a), Number(b));
    return { warm: lo, cool: hi };
}

/**
 * A CSS `linear-gradient(...)` painting a brightness ramp, dark to light, for
 * the level slider's track.
 *
 * ★ PALETTE VALUES, NOT THEME TOKENS — the same reasoning as the Kelvin
 * gradient below. This depicts a physical quantity: dim is dark and bright is
 * light, on a white wall or a black one. Built from SEMANTIC tokens (--surface,
 * --text) it would run dark→light in one theme and light→dark in the other, so
 * a lamp at 10% would be painted at the bright end of a light-theme track. The
 * --palette-* layer is the distinction that makes this safe: it is declared once
 * on :root and no theme block remaps it, so naming those variables keeps the
 * ramp inside the palette without letting it move with the theme.
 *
 * ★ THE BRIGHT END IS FULL WHITE, and that is the value it depicts rather than
 * a decoration. The track is the scale a lamp is read against, so its end has to
 * BE the top of the range — an off-white end paints 100% as not-quite-there and
 * leaves nothing for the last stretch of the drag to show.
 *
 * The dark end is gray-500 rather than the darkest grey available: the track
 * sits on --surface2, and a ramp that starts near the surface it is drawn on
 * has no visible bottom end — the slider appears to begin a third of the way
 * along. It has to read as a range, not fade into the page.
 *
 * @param {string} [to] - CSS gradient direction
 * @returns {string}
 */
export function levelGradient(to = 'to top') {
    return `linear-gradient(${to}, var(--palette-gray-500), var(--palette-white))`;
}

/**
 * A CSS `linear-gradient(...)` painting the Kelvin scale across a range, for
 * the colour-temperature slider's track. Sampled rather than computed at two
 * ends, because the black-body curve bends and a two-stop gradient through it
 * reads as a muddy brown in the middle.
 *
 * @param {number} warm_k   - Kelvin at the start of the gradient
 * @param {number} cool_k   - Kelvin at the end
 * @param {string} [to]     - CSS gradient direction
 * @param {number} [stops]  - how many samples
 * @returns {string}
 */
export function kelvinGradient(warm_k, cool_k, to = 'to top', stops = 12) {
    const parts = [];
    for (let i = 0; i < stops; i++) {
        const f = i / (stops - 1);
        parts.push(`${rgbToCss(kelvinToRgb(warm_k + (cool_k - warm_k) * f))} ${Math.round(f * 100)}%`);
    }
    return `linear-gradient(${to}, ${parts.join(', ')})`;
}
