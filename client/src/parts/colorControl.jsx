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
//   HueSaturation    → a swatch holding the chosen colour. NOT a slider: colour
//                      is not one line, and pretending it is means two sliders
//                      for one decision.
//
// ★ THE TWO ARE MUTUALLY EXCLUSIVE ON THE LAMP, and the UI says so twice over:
// whichever is not the live mode is dimmed (.control-inactive), and BOTH
// controls change what a press DOES because of it. Press the swatch while the
// lamp is on colour temperature and it applies its colour, moving the lamp into
// colour mode; press it once colour is already live and it opens the square to
// edit. The Kelvin slider follows the same rule from the other side: while
// colour is live, the first press puts the lamp back on colour temperature at
// the Kelvin it already holds, and only once it is live does a press set a new
// one. One control, one meaning per state, the dimming says which state you are
// in, and the first press is always "come back here" rather than "and also move
// to wherever my finger landed".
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

import { useState, useEffect, useRef } from 'react';
import { COMMANDS }    from '../../../shared/Shared.js';
import { useT }        from '../context/I18nContext.jsx';
import { HoldSlider, STACKED_SLIDER, trackThumb, AT_ONCE } from './holdSlider.jsx';
import BottomSheet     from './bottomSheet.jsx';
import {
    kelvinGradient, hueSatToRgb, rgbToCss,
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

// The three values ColorMode resolves to — the lamp's own statement of WHICH
// reading is currently driving it. Named once because two separate questions ask
// it: which attribute to paint the swatch from, and which of the two controls is
// the one in effect. Two copies of these strings would be free to disagree, and
// the disagreement would show as a control dimmed while it is the live one.
/**
 * How far the KELVIN SCALE moves per press of − / + and per arrow key.
 *
 * 10 K is a shade warmer or cooler rather than a jump across the scale, and 50
 * is one comfortable arrow step. ⚠ 10 K IS FINER THAN THE WIRE up at the cool
 * end, where a whole mired is worth ~36 K — several presses there land on the
 * same mired and the lamp does not visibly move until they add up past one.
 * Down at the warm end, where a mired is ~9 K, every press tells.
 *
 * Exported because a routine's colour-temperature ARGUMENT is dialled on the
 * same scale by the same slider (_argInput.jsx), and a scale that steps
 * differently in two places is two scales.
 */
export const KELVIN_STEPS = { nudge: 10, step: 50 };

const CT_MODE = 'ColorTemperatureMireds';
const HS_MODE = 'CurrentHueAndCurrentSaturation';
const XY_MODE = 'CurrentXAndCurrentY';

/**
 * The colour the PICKER holds, as CSS — the swatch's paint, and the colour a
 * press of it applies.
 *
 * ★ THE SWATCH IS THE PICKER'S FACE, NOT A READOUT OF THE LAMP. It used to
 * follow ColorMode and paint whatever the lamp was actually emitting, so
 * dragging the Kelvin slider repainted it: the one control that is supposed to
 * stand for "the colour you chose" wandered off to describe something else,
 * and there was nothing left on screen showing what pressing it would do.
 * Reading hue and saturation and nothing else is what makes the swatch, the
 * square it opens, and the command it sends all one colour.
 *
 * ⚠ HUE 0 / SATURATION 0 IS FLAT WHITE, and a lamp that has only ever been set
 * by colour temperature reports exactly that — the live bulb reads 0/0 while
 * glowing warm orange at 2959 K. So its swatch is white, and pressing it sets
 * the lamp white. That is the honest answer rather than a wrong one: white IS
 * what the picker holds, and the square opens on the same white.
 *
 * Null when the lamp has never reported either — see the press handler, which
 * has nothing to apply in that case and opens the picker instead.
 */
function pickerColorCss(Color) {
    return Color.hue != null && Color.saturation != null
        ? rgbToCss(hueSatToRgb(hueToDeg(Color.hue), satToPct(Color.saturation)))
        : null;
}

// ---- The hue/saturation square ----------------------------------------------
// Hue left→right, saturation bottom→top. One drag reaches any colour, which is
// the reason for a square rather than two strips.
//
// The saturation axis is painted by laying a white→transparent wash over the
// full-strength spectrum, so the gradient is the colour space itself rather
// than a table of samples that would have to be kept in step with hueSatToRgb.
//
// ★ THE TWO NUMBER FIELDS ABOVE IT ARE THE SAME PICK, TYPED. A drag is the only
// way to reach a colour by eye, and it is the only way there was: the square had
// no readout at all, so a colour could not be read off one lamp and repeated on
// another, and nobody who cannot separate the marker from the wash it sits on
// could aim it. The fields are also the square's only keyboard route.
//
// ★★ A KEYSTROKE MOVES THE MARKER; LEAVING THE PAIR SENDS. On the live control
// every pick reaches the lamp, so committing per keystroke turns typing "210"
// into red, then orange, then blue — two commands nobody asked for. And the
// commit waits for focus to leave BOTH fields, because the routine editor closes
// its sheet on a pick: committing on the first blur would slam the sheet shut on
// the way from hue to saturation, with saturation never entered.
//
// ⚠ THE ROUND TRIP DOES NOT RETURN WHAT WAS TYPED. Matter carries hue and
// saturation as bytes, so 210° comes back as ~209.8° and the field shows the
// rounded 210. Commits therefore compare ROUNDED values against what was last
// picked or last arrived: without that, simply opening the sheet and tabbing
// through would re-send a colour nobody touched.

// Exported: the routine editor picks a colour with the same square, so that a
// colour authored into a routine is chosen exactly the way a colour set by hand
// is. It takes and returns degrees and percent — the units the app says colour
// in — and knows nothing about how any protocol encodes them.
export function HueSatSquare({ hue_deg, sat_pct, onPick }) {
    const { t } = useT();
    const [pos,   setPos]   = useState({ h: hue_deg, s: sat_pct });
    const [box,   setBox]   = useState(null);
    // What the two fields are SHOWING while they are being typed in, as text.
    // A number cannot hold a half-typed value — "" and "2" on the way to "210"
    // are both states the field has to survive without the marker jumping to 0.
    // null means "not being edited": the field shows the position instead.
    const [draft, setDraft] = useState({ h: null, s: null });
    // The last colour handed OUT (picked) or handed IN (reported). A commit that
    // matches it sends nothing — see the round-trip note above.
    const settled = useRef({ h: hue_deg, s: sat_pct });

    // Follow the props when they move on their own — the lamp reporting the
    // colour it landed on, or another client changing it while the sheet is
    // open. Held off while a drag or an edit is in flight, because those are the
    // person's own hands and a reported value must not yank them mid-gesture;
    // the value is applied once the gesture ends instead of being dropped.
    //
    // ⚠ IT FOLLOWS A CHANGE IN THE PROPS, NOT A RE-RUN OF THIS EFFECT. Keyed on
    // the gesture alone it would fire the instant a drag ended, overwriting the
    // colour just picked with the one the lamp has not reported moving off yet —
    // the marker snapping back to where it started, every drag.
    const seen    = useRef({ h: hue_deg, s: sat_pct });
    const editing = draft.h !== null || draft.s !== null;
    useEffect(() => {
        if (hue_deg === seen.current.h && sat_pct === seen.current.s) return;
        if (box || editing) return;
        seen.current    = { h: hue_deg, s: sat_pct };
        settled.current = { h: hue_deg, s: sat_pct };
        setPos({ h: hue_deg, s: sat_pct });
    }, [hue_deg, sat_pct, box, editing]);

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
        _pick(next);
    }

    function _pick(next) {
        settled.current = next;
        onPick(next);
    }

    // ---- The typed pair ----
    // Both fields run through here: a keystroke moves the marker, and only
    // leaving the pair picks. `max` is the axis's own top — 360° and 100%.
    function onType(axis, text, max) {
        setDraft(d => ({ ...d, [axis]: text }));
        const n = Number(text);
        if (text.trim() === '' || Number.isNaN(n)) return;
        setPos(p => ({ ...p, [axis]: Math.max(0, Math.min(max, n)) }));
    }

    // Focus moving from hue to saturation is still inside the pair, so it is not
    // a commit — see the header. relatedTarget is the element focus is going TO;
    // it is null when focus leaves the document entirely, which counts as
    // leaving. The pair is marked with a data attribute rather than refs because
    // "is this element one of my two fields" is the whole question.
    function onFieldBlur(e) {
        if (e.relatedTarget?.dataset?.huesat) return;
        commit();
    }

    function commit() {
        setDraft({ h: null, s: null });
        const s = settled.current;
        if (Math.round(pos.h) === Math.round(s.h) && Math.round(pos.s) === Math.round(s.s)) return;
        _pick(pos);
    }

    // Enter commits where it stands. The blur that follows finds nothing left to
    // send, because commit() has already settled the value.
    function onFieldKeyDown(e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        commit();
        e.currentTarget.blur();
    }

    function field(axis, label, max) {
        return (
            <label className="col gap-xs">
                <span className="font-md dim">{label}</span>
                <input
                    className="name-edit"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={max}
                    step={1}
                    data-huesat={axis}
                    style={{ width: 90 }}
                    value={draft[axis] ?? String(Math.round(pos[axis]))}
                    onChange={e => onType(axis, e.target.value, max)}
                    onBlur={onFieldBlur}
                    onKeyDown={onFieldKeyDown}
                />
            </label>
        );
    }

    const swatch = rgbToCss(hueSatToRgb(pos.h, pos.s));

    return (
        <div className="col gap-md p-md">
            <div className="row gap-md">
                {field('h', t('color.hue'), 360)}
                {field('s', t('color.saturation'), 100)}
            </div>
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
    const swatch    = pickerColorCss(color);

    // ★ ONLY ONE OF THE TWO IS IN EFFECT AT A TIME, and the lamp says which.
    // Setting a colour temperature does not merely change the numbers the hue
    // and saturation attributes hold — it takes the lamp OUT of hue/saturation
    // mode entirely, and vice versa. Two controls both drawn at full strength
    // claim both are doing something, when one of them is describing a state
    // the lamp left.
    //
    // Dimmed, NOT disabled: pressing the quiet one is exactly how a person
    // switches modes, so it stays live to the touch. The dimming is a report on
    // what the lamp is doing, not a rule about what may be pressed.
    //
    // ⚠ A LAMP THAT HAS NOT SAID GETS NO VERDICT. When ColorMode is missing,
    // neither control is dimmed — picking one would be inventing a mode the
    // device never reported, and the person would read it as fact.
    const ct_live = color.authority === CT_MODE;
    const hs_live = color.authority === HS_MODE || color.authority === XY_MODE;
    const quiet   = side => (ct_live || hs_live) && !side ? 'control-inactive' : '';

    // ★ DIMMED AND "FIRST TAP ACTIVATES" ARE ONE ANSWER, COMPUTED ONCE. The
    // slider is dimmed exactly when the lamp is not listening to it, and that is
    // exactly when a tap must switch modes at the Kelvin the lamp already holds
    // rather than jump to wherever the finger landed — the same first-press /
    // second-press rule the swatch below follows. Two expressions for it would
    // be free to disagree, and a slider that looks quiet but sets a value on the
    // first tap is the disagreement nobody would think to look for.
    const ct_quiet = quiet(ct_live);

    function sendKelvin(kelvin) {
        return send(COMMANDS.CLUSTER_TOGGLE, {
            cluster_cid: color.cluster_cid,
            command:     'MoveToColorTemperature',
            // Kelvin, deliberately. Matter.js turns it into the mireds the
            // command declares — see _applyColorTemperature.
            value:       { kelvin, ...AT_ONCE },
        });
    }

    // Takes WIRE units, because both callers already hold them in that form: the
    // square converts its degrees and percent on the way in, and the swatch is
    // re-sending exactly what the lamp reported. One sender either way — a
    // second one would be a second place for the transition or the unit scaling
    // to be forgotten.
    function sendHueSat(hue, saturation) {
        return send(COMMANDS.CLUSTER_TOGGLE, {
            cluster_cid: color.cluster_cid,
            command:     'MoveToHueAndSaturation',
            value:       { hue, saturation, ...AT_ONCE },
        });
    }

    /**
     * What a press of the swatch does, which depends on whether colour is the
     * mode the lamp is already in.
     *
     * ★ THE FIRST PRESS SWITCHES TO COLOUR; THE SECOND EDITS IT. While the lamp
     * is on colour temperature, the swatch is the way BACK to the colour it
     * holds, so pressing it sends that colour — one press, no sheet, and the
     * dimming swaps over to show the mode moved. Once colour IS the live mode,
     * re-sending the colour it is already showing would do nothing visible, so
     * the press opens the square instead, which is the only thing left to want.
     *
     * A lamp that has never reported a hue has nothing to apply, so it opens the
     * square whichever mode it is in — the alternative is a button that looks
     * pressable and answers by sending null.
     */
    function pressSwatch() {
        if (hs_live || swatch === null) return setPickerOpen(true);
        return sendHueSat(color.hue, color.saturation);
    }

    return (
        // A column, centred: the temperature slider reads left-to-right like the
        // scale it paints, and the swatch sits under it rather than beside it —
        // two ways of saying the same thing, stacked in the order they are
        // reached rather than competing for the same row.
        <div className="col items-center gap-md">
            {color.can_ct && has_range && (
                <div className={ct_quiet}>
                    <HoldSlider
                        value={color.kelvin}
                        min={warm}
                        max={cool}
                        // ⚠ THE ROUND TRIP DOES NOT RETURN WHAT IT WAS GIVEN. 3000 K
                        // is 333 mireds, which reads back as 3003. An exact echo test
                        // would hold the slider until the 3 s net gave up, every time.
                        // One mired's worth of Kelvin at the value asked for is the
                        // honest tolerance, and it widens where the scale does.
                        tolerance={k => Math.max(1, (k * k) / 1000000)}
                        // The steps of the Kelvin scale itself — see KELVIN_STEPS.
                        {...KELVIN_STEPS}
                        online={online}
                        inactive={!!ct_quiet}
                        // The same geometry as the brightness slider above it —
                        // they stack, so they line up.
                        {...STACKED_SLIDER}
                        ariaLabel={t('color.temperature')}
                        // The unit is the LABEL now, so the value is a bare number —
                        // "Kelvin 3000", not "Kelvin 3000K" saying it twice.
                        label={t('color.kelvin')}
                        format={k => `${Math.round(k)}`}
                        trackStyle={{ background: kelvinGradient(warm, cool, 'to right') }}
                        renderFill={trackThumb}
                        onCommit={sendKelvin}
                    />
                </div>
            )}

            {color.can_hs && (
                // Same as the sliders above: a caption sits close to the thing
                // it names.
                <div className={`col items-center gap-xs ${quiet(hs_live)}`}>
                    <button
                        type="button"
                        disabled={!online}
                        aria-label={hs_live ? t('color.label') : t('color.apply')}
                        onClick={pressSwatch}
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

            {/* ★ THE SQUARE APPLIES AS YOU PICK, so the sheet stays open until
                Done. Picking a colour and having the sheet vanish makes every
                comparison a re-open, when comparing is the whole reason a person
                opened a colour picker; and Cancel is withheld because there is
                nothing left to discard — the lamp is already showing every
                colour that was touched. Done is the only way out, and it means
                "I am finished looking", not "commit". */}
            <BottomSheet
                open={pickerOpen}
                title={t('color.label')}
                showCancel={false}
                requireDone
                onClose={() => setPickerOpen(false)}
            >
                <HueSatSquare
                    hue_deg={hueToDeg(color.hue)}
                    sat_pct={satToPct(color.saturation)}
                    onPick={({ h, s }) => sendHueSat(degToHue(h), pctToSat(s))}
                />
            </BottomSheet>
        </div>
    );
}

export default ColorControl;
