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
// COLOURS come from the service-artwork palette (--palette-icon / -artwork-fill
// / -artwork-hot in index.css), which is what TemperatureSensor-hot.svg and the
// rest of the icon set are drawn in — so this inlined copy matches the <img>
// icons beside it. They are theme-independent on purpose; see the palette note.
//
// Props: service, online, send, variant ('card' | 'detail'), iconHeight?

import { useState, useEffect } from 'react';
import { COMMANDS }            from '../../../shared/Shared.js';
import { CARD_ICON_HEIGHT, PictureChip } from '../parts/deviceComponents.jsx';
import { createRequestCache }  from '../utils/requestCache.js';
import { pickPrimaryAttr }     from '../utils/attributes.js';

// ⚠ ONE range request per reading, not one per CARD. Every temperature card
// mounts its own copy of this control, so a list of seventeen sensors used to
// open seventeen websocket round trips on every mount — and again on every
// navigation back to it. The cache is module-level (shared by all copies) and
// keyed by target_cid, so the card and the detail page share one answer too.
//
// 15 minutes: the source is an HOURLY rollup, so asking more often cannot see
// fresher data, and a newly-landed bucket still shows up without waiting out a
// full hour. A stale bound is harmless anyway — the current reading is folded
// into the range below, so a fresh extreme can never overflow the gauge.
const RANGE_TTL_MS = 15 * 60_000;
const fetchRange   = createRequestCache(RANGE_TTL_MS);

// ⚠ AS `style`, NEVER AS fill=/stroke=. A CSS variable is substituted in a style
// DECLARATION; browsers do not reliably substitute one inside an SVG presentation
// attribute, and an unresolved paint falls back to BLACK rather than to nothing.
const HOT   = 'var(--palette-artwork-hot)';    // mercury + bulb glow
const GLASS = 'var(--palette-artwork-fill)';   // tube body
const LINE  = 'var(--palette-icon)';           // tube outline + scale ticks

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
    const [range, setRange] = useState(null);   // { lo, hi } in °C, or null until loaded

    const isDetail = variant !== 'card';
    const attrs    = service.primary_attrs ?? [];
    // The headline — the type's temperature (TemperatureMeasurement), never
    // found by name: every measurement cluster calls its value MeasuredValue,
    // and an endpoint that also measured light would have charted lux.
    const attr  = pickPrimaryAttr(attrs);
    const target_cid = attr ? `${attr.cluster_cid}.${attr.attribute_id}` : null;

    // Pull this service's recorded 30-day low/high once the target is known.
    // Re-fetch if the underlying reading changes identity (new service mounted).
    useEffect(() => {
        let live = true;
        if (!send || !target_cid) { setRange(null); return; }
        fetchRange(target_cid, () => send(COMMANDS.TELEMETRY_GET_RANGE, { target_cid }))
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
                        <stop offset="0%"   style={{ stopColor: HOT }} stopOpacity="0.7" />
                        <stop offset="60%"  style={{ stopColor: HOT }} stopOpacity="0.2" />
                        <stop offset="100%" style={{ stopColor: HOT }} stopOpacity="0" />
                    </radialGradient>
                </defs>

                {/* Tube outline */}
                <path
                    d="M 193 91 A 15 15 0 0 1 223 91 L 223 208 A 26 26 0 1 1 193 208 Z"
                    style={{ fill: GLASS, stroke: LINE }} strokeWidth="2.67768" strokeLinejoin="round"
                />
                {/* Bulb glow */}
                <ellipse cx="208" cy="214" rx="34" ry="38" fill="url(#tsDotG)" />
                {/* Mercury — the one dynamic element */}
                <path d={mercuryPath(topY)} style={{ fill: HOT }} filter="url(#tsGlow)" />

                {/* Scale ticks */}
                {[
                    [210, 96, 221], [214, 108, 218], [210, 120, 221], [214, 132, 218],
                    [210, 144, 221], [214, 156, 218], [210, 168, 221], [214, 180, 218],
                    [210, 192, 221], [214, 204, 218],
                ].map(([x1, y, x2], i) => (
                    <line key={i} x1={x1} y1={y} x2={x2} y2={y}
                          style={{ stroke: LINE }} strokeWidth="1.6" strokeLinecap="round" />
                ))}
            </svg>

            {/* What sits under the picture is the service's placement, the
                same chip as under any picture (PictureChip). */}
            <PictureChip svc={service} online={online} variant={variant} />
        </div>
    );
}
