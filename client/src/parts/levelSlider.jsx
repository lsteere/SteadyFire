// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _levelSlider.jsx
// ============================================================================
// The brightness slider: a tall pill filling from the bottom in the brightness
// accent. The whole pill is the touch target — press or drag anywhere sets the
// level. Custom pointer handling rather than a native range input, so there is
// no −90° rotation hack and the fill is styleable.
//
// Everything about talking to a device across a network — the optimistic state,
// the hold until the echo, the debounce, the 3 s net, pointer capture, the
// keyboard — is HoldSlider's, so the brightness slider and the colour
// temperature slider cannot drift apart. What is left here is what is actually
// about brightness.
//
// It lives outside pageServiceDetail.jsx because pickLevelAttr decides who gets
// one, and already says yes to Matter.257, Matter.269 and YoLink.260. A control
// chosen by what a service can do cannot belong to one page.
// ============================================================================

import { COMMANDS }       from '../../../shared/Shared.js';
import { useT }           from '../context/I18nContext.jsx';
import { percentToLevel } from '../utils/level.js';
import { levelGradient }  from '../utils/color.js';
import { HoldSlider, STACKED_SLIDER, trackThumb, AT_ONCE } from './holdSlider.jsx';

export function LevelSlider({ levelAttr, online, send }) {
    const { t } = useT();
    return (
        <HoldSlider
            value={levelAttr?.value}
            // ★ FLOOR 0, MIN 1. A lamp that is off reads 0 and must show it;
            // dragging to the bottom of the track means "dimmest" and must
            // never send 0, because turning it off belongs to the power button.
            floor={0}
            min={1}
            max={100}
            // One press of − / + is one percentage point — the fine adjustment
            // after a drag has landed close. See HoldSlider's `nudge`.
            nudge={1}
            online={online}
            {...STACKED_SLIDER}
            // The quantity's name rides with the value — see HoldSlider's caption.
            label={t('level.label')}
            format={v => `${v}%`}
            // A ramp from dark to light: the track SHOWS what the value means,
            // which a flat bar filling up never did. Fixed greys rather than
            // theme tokens — dim is dark on a white wall or a black one; see
            // levelGradient.
            trackStyle={{ background: levelGradient('to right') }}
            // The same white marker the temperature slider carries. A painted
            // track cannot also be filled: the gradient IS the information, and
            // covering half of it hides the half the value is read against.
            renderFill={trackThumb}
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

export default LevelSlider;
