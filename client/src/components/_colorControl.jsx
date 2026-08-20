// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _colorControl.jsx
// ============================================================================
// Colour for any lamp that reports it can do colour — chosen by capability, not
// by device type, so an ExtendedColorLight, a ColorTemperatureLight and a kit
// stitched out of either all reach it the same way. pickColorControl reads the
// device's own ColorCapabilities bitmap; nothing here consults an endpoint type,
// and a kit has none to consult.
//
// Two controls, each gated on its own bit:
//
//   ColorTemperature → a slider painted with the Kelvin scale, warm at the
//                      bottom. It is a slider because the values form one
//                      ordered line a person moves along.
//   HueSaturation    → a swatch showing the current colour, opening a
//                      hue/saturation square. NOT a slider: colour is not one
//                      line, and pretending it is means two sliders for one
//                      decision.
//
// ★ THE SWATCH PAINTS AT FULL VALUE. A lamp at 1% is still the colour the user
// chose, and multiplying the swatch by the level renders black — telling them
// their colour is gone when only the brightness is. See utils/color.js.
//
// ★★ KELVIN IN, KELVIN OUT. The wire unit is mireds, which run BACKWARDS to
// Kelvin, and this file never says the word. Reads arrive converted
// (attribute_dict conversion_type 'color_temp'); writes send { kelvin } and
// Matter.js inverts it on the send path, beside the two transforms that already
// live there. The two physical limits are named Min/MaxMireds and arrive with
// the "min" holding the LARGER Kelvin — kelvinRange sorts them, because the
// names cannot be trusted.
// ============================================================================

import { useState }   from 'react';
import { COMMANDS }    from '../../../shared/Shared.js';
import { useT }        from '../context/I18nContext.jsx';
import { HoldSlider }  from './_holdSlider.jsx';
import BottomSheet     from './_bottomSheet.jsx';
import {
    kelvinGradient, kelvinToRgb, hueSatToRgb, xyToRgb, rgbToCss,
} from '../utils/color.js';

// Matter reports hue and saturation as bytes, not degrees and percent. The
// scaling is the same in both directions and is used by the picker and the
// commands alike, so it is named once here rather than inlined four times.
const HUE_MAX = 254;
const SAT_MAX = 254;

const hueToDeg = h => (Number(h ?? 0) / HUE_MAX) * 360;
const degToHue = d => Math.round((d / 360) * HUE_MAX);
const satToPct = s => (Number(s ?? 0) / SAT_MAX) * 100;
const pctToSat = p => Math.round((p / 100) * SAT_MAX);

/**
 * The colour the lamp is actually showing, as CSS — or null when it cannot be
 * known.
 *
 * ⚠ COLOURMODE DECIDES WHICH READING IS TRUE. A bulb in colour-temperature mode
 * still reports a hue and a saturation, holding whatever they were last set to.
 * The live bulb reads hue 0 / saturation 0 while glowing warm orange at 2959 K,
 * and hue 0 / saturation 0 is flat white — a confident, wrong answer, which is
 * worse than none. Read the authority, not whichever attribute is present.
 */
function currentColorCss(Color) {
    switch (Color.authority) {
        case 'ColorTemperatureMireds':
            return Color.kelvin ? rgbToCss(kelvinToRgb(Color.kelvin)) : null;
        case 'CurrentHueAndCurrentSaturation':
            return rgbToCss(hueSatToRgb(hueToDeg(Color.hue), satToPct(Color.saturation)));
        case 'CurrentXAndCurrentY':
            // x and y arrive as the raw 0–65535 wire integers, which are the
            // CIE coordinate scaled by 65536.
            return Color.x != null && Color.y != null
                ? rgbToCss(xyToRgb(Color.x / 65536, Color.y / 65536))
                : null;
        default:
            return null;
    }
}

// ---- The hue/saturation square ----------------------------------------------
// Hue left→right, saturation bottom→top. One drag reaches any colour, which is
// the reason for a square rather than two strips.
//
// The saturation axis is painted by laying a white→transparent wash over the
// full-strength spectrum, so the gradient is the colour space itself rather
// than a table of samples that would have to be kept in step with hueSatToRgb.

function HueSatSquare({ hue_deg, sat_pct, onPick }) {
    const [pos, setPos] = useState({ h: hue_deg, s: sat_pct });
    const [box, setBox] = useState(null);

    function _from(e, rect) {
        const h = Math.max(0, Math.min(360, ((e.clientX - rect.left) / rect.width) * 360));
        const s = Math.max(0, Math.min(100, ((rect.bottom - e.clientY) / rect.height) * 100));
        return { h, s };
    }

    function onPointerDown(e) {
        const rect = e.currentTarget.getBoundingClientRect();
        setBox(rect);
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setPos(_from(e, rect));
    }

    function onPointerMove(e) {
        if (!box) return;
        setPos(_from(e, box));
    }

    function onPointerUp(e) {
        if (!box) return;
        const next = _from(e, box);
        setBox(null);
        try { e.currentTarget.releasePointerCapture?.(e.pointerId); } catch { /* not captured */ }
        setPos(next);
        onPick(next);
    }

    const swatch = rgbToCss(hueSatToRgb(pos.h, pos.s));

    return (
        <div className="col gap-md p-md">
            <div
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                style={{
                    position:     'relative',
                    width:        '100%',
                    height:       220,
                    borderRadius: 'var(--radius-md)',
                    border:       '1px solid var(--border)',
                    touchAction:  'none',
                    cursor:       'crosshair',
                    background: [
                        'linear-gradient(to top, rgba(255,255,255,1), rgba(255,255,255,0))',
                        'linear-gradient(to right, ' +
                            'hsl(0,100%,50%), hsl(60,100%,50%), hsl(120,100%,50%), ' +
                            'hsl(180,100%,50%), hsl(240,100%,50%), hsl(300,100%,50%), hsl(360,100%,50%))',
                    ].join(', '),
                }}
            >
                <div
                    style={{
                        position:      'absolute',
                        left:          `${(pos.h / 360) * 100}%`,
                        bottom:        `${pos.s}%`,
                        transform:     'translate(-50%, 50%)',
                        width:         22,
                        height:        22,
                        borderRadius:  '50%',
                        background:    swatch,
                        // Two rings rather than one: the marker has to stay
                        // visible against both ends of the square, and against
                        // its own colour.
                        boxShadow:     '0 0 0 2px #fff, 0 0 0 4px rgba(0,0,0,0.45)',
                        pointerEvents: 'none',
                    }}
                />
            </div>
        </div>
    );
}

// ---- The control ------------------------------------------------------------

export function ColorControl({ color, online, send }) {
    const { t } = useT();
    const [pickerOpen, setPickerOpen] = useState(false);
    if (!color) return null;

    // Already sorted by pickColorControl — the attributes they come from are
    // named min/max and mean the opposite, and that is resolved once, there.
    const { warm_k: warm, cool_k: cool } = color;
    const has_range = Number.isFinite(warm) && Number.isFinite(cool) && cool > warm;
    const swatch    = currentColorCss(color);

    // ⚠ BOTH COMMANDS REQUIRE A TRANSITION TIME, unlike MoveToLevel. LevelControl
    // declares TransitionTime NULLABLE, so the brightness slider has always been
    // able to leave it out; ColorControl's is mandatory and not nullable, and a
    // command missing it is rejected or ignored with no error anywhere. 0 is the
    // spec's "as fast as possible", which is also what makes the device echo the
    // new value at once — and the slider is holding its position until it does.
    //
    // transition_ms, not transitionTime: the duration crosses the wire in the
    // unit the system speaks, and Matter's tenths-of-a-second belong to Matter.js.
    const AT_ONCE = { transition_ms: 0 };

    function sendKelvin(kelvin) {
        return send(COMMANDS.CLUSTER_TOGGLE, {
            cluster_cid: color.cluster_cid,
            command:     'MoveToColorTemperature',
            // Kelvin, deliberately. Matter.js turns it into the mireds the
            // command declares — see _applyColorTemperature.
            value:       { kelvin, ...AT_ONCE },
        });
    }

    function sendHueSat({ h, s }) {
        setPickerOpen(false);
        return send(COMMANDS.CLUSTER_TOGGLE, {
            cluster_cid: color.cluster_cid,
            command:     'MoveToHueAndSaturation',
            value:       { hue: degToHue(h), saturation: pctToSat(s), ...AT_ONCE },
        });
    }

    return (
        // A column, centred: the temperature slider reads left-to-right like the
        // scale it paints, and the swatch sits under it rather than beside it —
        // two ways of saying the same thing, stacked in the order they are
        // reached rather than competing for the same row.
        <div className="col items-center gap-md">
            {color.can_ct && has_range && (
                <HoldSlider
                    value={color.kelvin}
                    min={warm}
                    max={cool}
                    // A whole mired is the smallest step the wire can hold, and
                    // it is worth ~9 K down at the warm end and ~36 K up at the
                    // cool end. 50 is one comfortable nudge across the range.
                    step={50}
                    // ⚠ THE ROUND TRIP DOES NOT RETURN WHAT IT WAS GIVEN. 3000 K
                    // is 333 mireds, which reads back as 3003. An exact echo test
                    // would hold the slider until the 3 s net gave up, every time.
                    // One mired's worth of Kelvin at the value asked for is the
                    // honest tolerance, and it widens where the scale does.
                    tolerance={k => Math.max(1, (k * k) / 1000000)}
                    online={online}
                    orientation="horizontal"
                    // Long enough that a whole range of white is worth dragging
                    // through, and expressed against the viewport so a phone
                    // never has to scroll sideways to reach the cool end.
                    length="min(360px, 78vw)"
                    thickness={32}
                    ariaLabel={t('color.temperature')}
                    format={k => `${Math.round(k)}K`}
                    trackStyle={{ background: kelvinGradient(warm, cool, 'to right') }}
                    renderFill={({ pct, dragging, vertical }) => (
                        <div
                            style={{
                                position:      'absolute',
                                ...(vertical
                                    ? { left: 0, right: 0, bottom: `${pct}%`, height: 3,
                                        transform: 'translateY(50%)',
                                        transition: dragging ? 'none' : 'bottom var(--t)' }
                                    : { top: 0, bottom: 0, left: `${pct}%`, width: 3,
                                        transform: 'translateX(-50%)',
                                        transition: dragging ? 'none' : 'left var(--t)' }),
                                background:    '#fff',
                                boxShadow:     '0 0 0 1px rgba(0,0,0,0.5)',
                                pointerEvents: 'none',
                            }}
                        />
                    )}
                    onCommit={sendKelvin}
                />
            )}

            {color.can_hs && (
                <div className="col items-center gap-sm">
                    <button
                        type="button"
                        disabled={!online}
                        aria-label={t('color.label')}
                        onClick={() => setPickerOpen(true)}
                        style={{
                            width:        44,
                            height:       44,
                            padding:      0,
                            borderRadius: 'var(--radius-pill)',
                            border:       '1px solid var(--border)',
                            background:   swatch ?? 'var(--surface2)',
                            opacity:      online ? 1 : 0.4,
                            cursor:       online ? 'pointer' : 'default',
                        }}
                    />
                    <span className="font-md dim">{t('color.label')}</span>
                </div>
            )}

            <BottomSheet
                open={pickerOpen}
                title={t('color.label')}
                showCancel
                onClose={() => setPickerOpen(false)}
            >
                <HueSatSquare
                    hue_deg={hueToDeg(color.hue)}
                    sat_pct={satToPct(color.saturation)}
                    onPick={sendHueSat}
                />
            </BottomSheet>
        </div>
    );
}

export default ColorControl;
