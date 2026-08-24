// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _levelSlider.jsx
// ============================================================================
// The brightness slider: a gradient track filling from dark to light, with a
// marker at the value and − / + either side. The whole track is the touch
// target — press or drag anywhere sets the level. Custom pointer handling
// rather than a native range input, so there is no −90° rotation hack and the
// fill is styleable.
//
// TWO of them, because a brightness is set in two situations and only one of
// them has a lamp on the other end:
//   · LevelSlider      — tells a device, now (the service hero).
//   · LevelValueSlider — dials a value this app stores (a point on a
//                        time-curve), which the clock will tell a device later.
// They differ in what a commit MEANS and in nothing else. The paint, the units
// and the caption are levelLook below, written once — an editor that drew its
// own brightness would be teaching a second way to read one.
//
// Everything about talking to a device across a network — the optimistic state,
// the hold until the echo, the debounce, the 3 s net, pointer capture, the
// keyboard — is HoldSlider's, so the brightness slider and the colour
// temperature slider cannot drift apart. What is left here is what is actually
// about brightness.
//
// It lives outside pageDeviceDetail.jsx because pickLevelAttr decides who gets
// one, and already says yes to Matter.257, Matter.269 and YoLink.260. A control
// chosen by what a service can do cannot belong to one page.
// ============================================================================

import { COMMANDS }                  from '../../../shared/Shared.js';
import { useT }                      from '../context/I18nContext.jsx';
import { percentToLevel, levelText } from '../utils/level.js';
import { levelGradient }             from '../utils/color.js';
import { HoldSlider, STACKED_SLIDER, FIELD_SLIDER, trackThumb, AT_ONCE } from './holdSlider.jsx';

// What is about BRIGHTNESS rather than about who is being told: the range, the
// step, the ramp, the marker and the words. Both sliders below start from it.
function levelLook(t) {
    return {
        max: 100,
        // One press of − / + is one percentage point — the fine adjustment
        // after a drag has landed close. See HoldSlider's `nudge`.
        nudge: 1,
        // The quantity's name rides with the value — see HoldSlider's caption.
        label:  t('level.label'),
        format: levelText,
        // A ramp from dark to light: the track SHOWS what the value means,
        // which a flat bar filling up never did. Fixed greys rather than
        // theme tokens — dim is dark on a white wall or a black one; see
        // levelGradient.
        trackStyle: { background: levelGradient('to right') },
        // The same white marker the temperature slider carries. A painted
        // track cannot also be filled: the gradient IS the information, and
        // covering half of it hides the half the value is read against.
        renderFill: trackThumb,
    };
}

export function LevelSlider({ levelAttr, online, send }) {
    const { t } = useT();
    return (
        <HoldSlider
            {...levelLook(t)}
            value={levelAttr?.value}
            // ★ FLOOR 0, MIN 1. A lamp that is off reads 0 and must show it;
            // dragging to the bottom of the track means "dimmest" and must
            // never send 0, because turning it off belongs to the power button.
            floor={0}
            min={1}
            online={online}
            {...STACKED_SLIDER}
            // AT_ONCE, like the temperature slider: MoveToLevel's TransitionTime
            // is NULLABLE, not optional, and leaving it unsaid asks the lamp for
            // its own default ramp while this control sits held waiting for the
            // echo. Naming 0 is what makes the lamp answer immediately.
            onCommit={pct => send(COMMANDS.CLUSTER_TOGGLE, {
                cluster_cid: levelAttr.cluster_cid,
                command:     'MoveToLevel',
                value:       { level: percentToLevel(pct), ...AT_ONCE },
            })}
        />
    );
}

/**
 * The same slider, dialling a brightness this app STORES rather than one a lamp
 * is holding right now. Three things follow from there being no lamp:
 *
 *   · 0 IS a value. On a device the bottom of the track means "dimmest" and
 *     off belongs to the power button; a stored 0% means off, and a curve is
 *     entitled to say so.
 *   · `local` — the commit lands in React state, so there is no debounce to sit
 *     through and no echo to wait for. See HoldSlider's `local`.
 *   · FIELD_SLIDER, not STACKED_SLIDER: the hero's geometry exists so two
 *     sliders line up under the artwork, and this one is a row of a form.
 *
 * @param {number}   value      percent, 0–100
 * @param {Function} onChange   fn(percent)
 */
export function LevelValueSlider({ value, onChange }) {
    const { t } = useT();
    return (
        <HoldSlider
            {...levelLook(t)}
            value={value}
            min={0}
            local
            online
            {...FIELD_SLIDER}
            onCommit={onChange}
        />
    );
}

export default LevelSlider;
