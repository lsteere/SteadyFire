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
import { percentToLevel } from '../utils/level.js';
import { HoldSlider, STACKED_SLIDER } from './_holdSlider.jsx';

export function LevelSlider({ levelAttr, online, send }) {
    return (
        <HoldSlider
            value={levelAttr?.value}
            // ★ FLOOR 0, MIN 1. A lamp that is off reads 0 and must show it;
            // dragging to the bottom of the track means "dimmest" and must
            // never send 0, because turning it off belongs to the power button.
            floor={0}
            min={1}
            max={100}
            online={online}
            {...STACKED_SLIDER}
            format={v => `${v}%`}
            renderFill={({ pct, dragging, vertical }) => (
                <div
                    style={{
                        position:   'absolute',
                        // The fill grows along whichever axis the track runs,
                        // read from the engine rather than assumed — a fill that
                        // hardcoded one of them would keep rendering, in the
                        // wrong direction, if the geometry above ever turned.
                        ...(vertical
                            ? { left: 0, right: 0, bottom: 0, height: `${pct}%`,
                                transition: dragging ? 'none' : 'height var(--t)' }
                            : { top: 0, bottom: 0, left: 0, width: `${pct}%`,
                                transition: dragging ? 'none' : 'width var(--t)' }),
                        // ★ NEUTRAL, NOT THE AMBER VALUE ACCENT. Stacked above a
                        // slider whose whole track is a Kelvin gradient, a
                        // coloured fill reads as a second colour control rather
                        // than as brightness. --text is the foreground neutral
                        // and is already remapped by the theme in both
                        // directions — near-white on the dark track, near-black
                        // on the light one — so this needs no new token, and no
                        // entry in App.jsx's hand-listed light-theme overrides.
                        background: 'var(--text)',
                    }}
                />
            )}
            onCommit={pct => send(COMMANDS.CLUSTER_TOGGLE, {
                cluster_cid: levelAttr.cluster_cid,
                command:     'MoveToLevel',
                value:       { level: percentToLevel(pct) },
            })}
        />
    );
}

export default LevelSlider;
