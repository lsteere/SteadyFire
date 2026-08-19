// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controls/TemperatureSensor.jsx
// ============================================================================
// Custom control for temperature-sensor services on the card AND the service
// page. The thermometer SVG is INLINED here (not loaded as an <img>) so the red
// mercury column can be resized live: an <img>-loaded SVG is opaque to the host
// page, but inline SVG is part of the document and its geometry is data-bound.
//
// The mercury height is RELATIVE to this service's own recorded history — the
// current reading's position between the min and max seen over the trailing
// 30 days (TELEMETRY_GET_RANGE), not a fixed temperature band. So each sensor's
// gauge is scaled to its own environment. The precise value still shows as a
// caption below, matching the default sensor-icon treatment.
//
// SVG viewBox: 116 × 200 (offset origin 150,60). Default rendered height: 95px.
//
// Props: service, online, send, variant ('card' | 'detail'), iconHeight?

import { useState, useEffect } from 'react';
import { useUser }             from '../../context/UserContext.js';
import { primaryAttrText }     from '../../utils/helpers.js';
import { COMMANDS }            from '../../../../shared/Shared.js';
import { CARD_ICON_HEIGHT }    from '../_deviceComponents.jsx';

const SVG_VIEWBOX = '150 60 116 200';
const SVG_W = 116;
const SVG_H = 200;

// Mercury column geometry (in SVG user units). The bulb (reservoir) is fixed;
// only the TOP of the straight column moves. FULL = hottest (tallest), EMPTY =
// coldest (a short stub above the bulb). DEFAULT is where it sits when there is
// no history yet to scale against.
const COLUMN_JOIN_Y = 213.27;   // where the straight column meets the bulb (fixed)
const TOP_FULL_Y    = 100;      // fraction 1 → tallest
const TOP_EMPTY_Y   = 188;      // fraction 0 → shortest
const TOP_DEFAULT_Y = 119.27;   // no data → original static height

// Build path5's `d` for a given mercury top-y: rounded cap, straight column
// down to the bulb, then the round reservoir.
function mercuryPath(topY) {
    return `m 200,${topY} a 8,8 0 0 1 16,0 v ${(COLUMN_JOIN_Y - topY).toFixed(2)} a 18,18 0 1 1 -16,0 z`;
}

export default function TemperatureSensorControl({ service, online, variant = 'detail', iconHeight, send }) {
    const { settings } = useUser();
    const [range, setRange] = useState(null);   // { lo, hi } in °C, or null until loaded

    const isDetail = variant !== 'card';
    const attrs    = service.primary_attrs ?? [];
    const attr  = attrs.find(a => a.system_name === 'MeasuredValue') ?? null;
    const target_cid = attr ? `${attr.cluster_cid}.${attr.attribute_id}` : null;

    // Pull this service's recorded 30-day low/high once the target is known.
    // Re-fetch if the underlying reading changes identity (new service mounted).
    useEffect(() => {
        let live = true;
        if (!send || !target_cid) { setRange(null); return; }
        send(COMMANDS.TELEMETRY_GET_RANGE, { target_cid })
            .then(res => { if (live) setRange(res && res.sample_count > 0 ? { lo: res.lo, hi: res.hi } : null); })
            .catch(() => { if (live) setRange(null); });
        return () => { live = false; };
    }, [send, target_cid]);

    // Fraction of the current reading between its own recorded lo/hi. Fold the
    // current value into the bounds so a fresh extreme (not yet in the rollup)
    // never overflows the gauge. Flat history (lo == hi) parks it mid-column.
    const current = attr?.value ?? null;
    let fraction = null;
    if (range && range.lo != null && range.hi != null && current != null) {
        const lo = Math.min(range.lo, current);
        const hi = Math.max(range.hi, current);
        fraction = hi > lo ? (current - lo) / (hi - lo) : 0.5;
    }

    const topY = fraction != null
        ? TOP_EMPTY_Y - fraction * (TOP_EMPTY_Y - TOP_FULL_Y)
        : TOP_DEFAULT_Y;

    const height  = iconHeight ?? (isDetail ? 95 : CARD_ICON_HEIGHT);
    const width   = Math.round(height * (SVG_W / SVG_H));
    const caption = attr && attr.value != null ? primaryAttrText(attr, settings) : '';

    return (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-xs)', padding: isDetail ? '12px 0 16px' : 0 }}>
            <svg viewBox={SVG_VIEWBOX} width={width} height={height} style={{ opacity: online ? 1 : 0.4 }}>
                <defs>
                    <filter id="tsGlow" x="-0.16666667" y="-0.044077292" width="1.3333333" height="1.0881546">
                        <feGaussianBlur stdDeviation="2.5" result="b" />
                        <feMerge>
                            <feMergeNode in="b" />
                            <feMergeNode in="SourceGraphic" />
                        </feMerge>
                    </filter>
                    <radialGradient id="tsDotG" cx="0.5" cy="0.5" r="0.5">
                        <stop offset="0%"   stopColor="#ef5a4a" stopOpacity="0.7" />
                        <stop offset="60%"  stopColor="#ef5a4a" stopOpacity="0.2" />
                        <stop offset="100%" stopColor="#ef5a4a" stopOpacity="0" />
                    </radialGradient>
                </defs>

                {/* Tube outline */}
                <path
                    d="M 193 91 A 15 15 0 0 1 223 91 L 223 208 A 26 26 0 1 1 193 208 Z"
                    fill="#b3f9ce" stroke="#5dc6b2" strokeWidth="2.67768" strokeLinejoin="round"
                />
                {/* Bulb glow */}
                <ellipse cx="208" cy="214" rx="34" ry="38" fill="url(#tsDotG)" />
                {/* Mercury — the one dynamic element */}
                <path d={mercuryPath(topY)} fill="#ef5a4a" filter="url(#tsGlow)" />

                {/* Scale ticks */}
                {[
                    [210, 96, 221], [214, 108, 218], [210, 120, 221], [214, 132, 218],
                    [210, 144, 221], [214, 156, 218], [210, 168, 221], [214, 180, 218],
                    [210, 192, 221], [214, 204, 218],
                ].map(([x1, y, x2], i) => (
                    <line key={i} x1={x1} y1={y} x2={x2} y2={y}
                          stroke="#5dc6b2" strokeWidth="1.6" strokeLinecap="round" />
                ))}
            </svg>

            {caption && (
                <span className="primary-value font-md" style={{ textAlign: 'center' }}>{caption}</span>
            )}
        </div>
    );
}
