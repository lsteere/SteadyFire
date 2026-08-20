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
import { HoldSlider }     from './_holdSlider.jsx';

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
            format={v => `${v}%`}
            renderFill={({ pct, dragging }) => (
                <div
                    style={{
                        position:   'absolute',
                        left:       0,
                        right:      0,
                        bottom:     0,
                        height:     `${pct}%`,
                        background: 'var(--primary-value)',
                        // Animate device-pushed changes smoothly, but track the
                        // finger instantly while dragging.
                        transition: dragging ? 'none' : 'height var(--t)',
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
