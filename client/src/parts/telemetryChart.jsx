// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// TelemetryChart — inline time-series chart for a numeric sensor attribute.
//
// Reads TELEMETRY_GET_SERIES (hourly rollup, re-aggregated server-side to the
// range's resolution) and draws a min–max band with the avg line through it —
// the band keeps the peaks/troughs that a plain average would smooth away.
// No charting library: a small hand-rolled SVG, sized via viewBox.
//
// TelemetrySection is the device-page integration: an expandable list of the
// device's telemetry attributes, each opening its own chart on demand.
//
// A reading that wears a Range draws its band EDGES as dashed rules, each band
// named at the right of its stretch (design/Ranges_Design.md §1.8), converted
// from the Range's unit back to the reading's (shared/Ranges.js). The scale
// widens to take in the nearest edge above and below the data, but only one
// data-span out — far enough to show how close the next band is, never so far
// that the history flattens into a line.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { ChevyRightIcon, SensorHistoryIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';
import { useUser }        from '../context/UserContext.js';
import { useLabel }       from '../context/LabelContext.jsx';
import { formatTime, formatAttributeValue, isTemperatureType, tempUnitLabel } from '../utils/display.js';
import { sortedBands, fromRangeUnit } from '../../../shared/Ranges.js';

const RANGES = [
    { key: '24h',  label: '24h',  ms: 24   * 3600e3 },
    { key: '7d',   label: '7d',   ms: 7    * 24 * 3600e3 },
    { key: '30d',  label: '30d',  ms: 30   * 24 * 3600e3 },
    { key: '60d',  label: '60d',  ms: 60   * 24 * 3600e3 },
    { key: '90d',  label: '90d',  ms: 90   * 24 * 3600e3 },
    { key: '180d', label: '180d', ms: 180  * 24 * 3600e3 },
    { key: '1yr',  label: '1yr',  ms: 365  * 24 * 3600e3 },
    { key: '2yr',  label: '2yr',  ms: 730  * 24 * 3600e3 },
];

// SVG viewBox geometry (responsive: width 100%, fixed aspect via viewBox).
const W = 600, H = 420;
const PAD = { top: 12, right: 12, bottom: 54, left: 40 };

// Ranges that span across year boundaries — X labels include a 2-digit year so
// a repeated month/day (e.g. "7/8" a year apart) is unambiguous.
const LONG_RANGES = new Set(['180d', '1yr', '2yr']);

function fmtTick(iso, rangeKey, settings) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const tz = settings?.timezone ? { timeZone: settings.timezone } : {};
    if (rangeKey === '24h') return formatTime(d, settings);
    if (LONG_RANGES.has(rangeKey)) {
        // month-year with a dash separator ("7-26") so it reads differently
        // from the month/day labels of the shorter ranges.
        const parts = new Intl.DateTimeFormat(undefined, { month: 'numeric', year: '2-digit', ...tz })
            .formatToParts(d);
        const month = parts.find(p => p.type === 'month')?.value ?? '';
        const year  = parts.find(p => p.type === 'year')?.value ?? '';
        return `${month}-${year}`;
    }
    return d.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric', ...tz });
}

// X-axis label split into lines. For the 24h range with a 12h clock the meridiem
// ("AM"/"PM") drops to a second line below the time; every other case is a single
// line (24h clock has no meridiem, date ranges have no time).
function fmtTickLines(iso, rangeKey, settings) {
    const s = fmtTick(iso, rangeKey, settings);
    if (rangeKey !== '24h') return [s];
    const sp = s.lastIndexOf(' ');
    return sp === -1 ? [s] : [s.slice(0, sp), s.slice(sp + 1)];
}

function fmtNum(v) {
    if (v == null) return '';
    return Math.abs(v) >= 100 ? Math.round(v).toString() : (Math.round(v * 10) / 10).toString();
}

function TelemetryChart({ target_cid, unit, type, rangeKey, send, range = null, reading = null }) {
    const { t } = useT();
    const { settings } = useUser();

    // Y-axis labels go through formatAttributeValue (same as the events card),
    // which converts °C→°F per the user's temperature setting. The curve geometry
    // stays in raw values — C→F is affine, so the shape is identical; only the
    // axis labels and unit need to reflect the chosen scale.
    const fmtLabel = v => formatAttributeValue(v, type, settings) ?? fmtNum(v);
    const [data,     setData]     = useState(null);
    const [loading,  setLoading]  = useState(false);

    // Display unit: temperature follows the user's °F/°C setting; every other
    // type takes the server-resolved unit from the series response (already
    // scaled to base units by the attribute's multiplier), with the optional
    // `unit` prop as an override. Server-sourced so no page has to plumb units.
    const dispUnit = isTemperatureType(type)
        ? tempUnitLabel(settings)
        : (unit ?? data?.unit ?? null);

    useEffect(() => {
        let cancelled = false;
        const range = RANGES.find(r => r.key === rangeKey) ?? RANGES[0];
        const to    = new Date().toISOString();
        const from  = new Date(Date.now() - range.ms).toISOString();
        setLoading(true);
        send(COMMANDS.TELEMETRY_GET_SERIES, { target_cid, from, to })
            .then(d => { if (!cancelled) setData(d); })
            .catch(() => { if (!cancelled) setData(null); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [target_cid, rangeKey, send]);

    const series = data?.series ?? [];
    const n      = series.length;

    // Y domain across the min/max envelope; guard a flat series.
    let yMin = Infinity, yMax = -Infinity;
    for (const p of series) {
        if (p.min_value < yMin) yMin = p.min_value;
        if (p.max_value > yMax) yMax = p.max_value;
    }
    if (!Number.isFinite(yMin)) { yMin = 0; yMax = 1; }
    if (yMin === yMax) { yMax = yMin + 1; }

    // The Range's band edges, in the reading's (system) unit. Each edge is the
    // lower bound of the band above it; the first band has none.
    const bands = range ? sortedBands(range) : [];
    const edges = bands.slice(1)
        .map(b => ({ v: fromRangeUnit(b.lower_bound, reading, range.unit ?? reading?.unit), band: b }))
        .filter(e => Number.isFinite(e.v));
    if (edges.length && n) {
        const span  = yMax - yMin;
        const above = edges.filter(e => e.v > yMax).sort((a, b) => a.v - b.v)[0];
        const below = edges.filter(e => e.v < yMin).sort((a, b) => b.v - a.v)[0];
        if (above && above.v - yMax <= span) yMax = above.v;
        if (below && yMin - below.v <= span) yMin = below.v;
    }

    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;
    const x = i => PAD.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const y = v => PAD.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

    // 7 evenly spaced ticks per axis (both endpoints + 5 interior labels).
    const TICKS = 7;
    const yTicks = Array.from({ length: TICKS }, (_, i) =>
        yMax - ((yMax - yMin) * i) / (TICKS - 1));
    const xTicks = n
        ? Array.from({ length: TICKS }, (_, i) => {
              const frac = i / (TICKS - 1);
              return { px: PAD.left + frac * plotW, bucket: series[Math.round(frac * (n - 1))].bucket,
                       anchor: i === 0 ? 'start' : i === TICKS - 1 ? 'end' : 'middle' };
          })
        : [];

    // Band polygon: along the max line L→R, back along the min line R→L.
    const bandPath = n
        ? 'M' + series.map((p, i) => `${x(i)},${y(p.max_value)}`).join(' L')
              + ' L' + series.slice().reverse().map((p, i) => `${x(n - 1 - i)},${y(p.min_value)}`).join(' L') + ' Z'
        : '';
    const avgPath = n
        ? 'M' + series.map((p, i) => `${x(i)},${y(p.avg_value)}`).join(' L')
        : '';

    return (
        <div className="pt-sm px-xs pb-xs">
            {loading && n === 0 ? (
                <div className="dim font-md text-center p-xl">{t('common.loading')}</div>
            ) : n === 0 ? (
                <div className="dim font-md text-center p-xl">{t('telemetry.no_data')}</div>
            ) : (
                <svg viewBox={`0 0 ${W} ${H}`} width="100%" preserveAspectRatio="none"
                     style={{ display: 'block', overflow: 'visible' }}>
                    {/* Y gridlines + labels (7 evenly spaced) */}
                    {yTicks.map((v, i) => (
                        <g key={i}>
                            <line x1={PAD.left} y1={y(v)} x2={W - PAD.right} y2={y(v)}
                                  stroke="currentColor" strokeOpacity="0.12" />
                            <text x={PAD.left - 6} y={y(v) + 3} textAnchor="end"
                                  fontSize="20" fill="currentColor" fillOpacity="0.55">{fmtLabel(v)}</text>
                        </g>
                    ))}
                    {/* Unit / value type, left-aligned under the bottom of the
                        Y-axis value column. */}
                    {dispUnit && (
                        <text x={0} y={PAD.top + plotH + 40} textAnchor="start"
                              fontSize="18" fill="currentColor" fillOpacity="0.7">{dispUnit}</text>
                    )}
                    {/* The Range's band edges and each band's name, at the
                        right of the stretch it holds on screen (when there is
                        room for the word). */}
                    {edges.filter(e => e.v >= yMin && e.v <= yMax).map(e => (
                        <line key={`edge-${e.band.band_id}`} x1={PAD.left} y1={y(e.v)} x2={W - PAD.right} y2={y(e.v)}
                              stroke="currentColor" strokeOpacity="0.45" strokeDasharray="8 6" />
                    ))}
                    {bands.map((b, i) => {
                        const lo = i === 0 ? -Infinity : edges.find(e => e.band.band_id === b.band_id)?.v;
                        const hi = i + 1 < bands.length ? edges.find(e => e.band.band_id === bands[i + 1].band_id)?.v : Infinity;
                        if (lo == null || hi == null) return null;
                        const top = Math.min(hi, yMax), bottom = Math.max(lo, yMin);
                        if (top <= bottom || y(bottom) - y(top) < 24) return null;
                        return (
                            <text key={`band-${b.band_id}`} x={W - PAD.right - 4} y={y(top) + 20} textAnchor="end"
                                  fontSize="18" fill="currentColor" fillOpacity="0.6">{b.name}</text>
                        );
                    })}
                    {/* min–max band + avg line */}
                    <path d={bandPath} style={{ fill: 'var(--chart-series)' }} fillOpacity="0.22" stroke="none" />
                    <path d={avgPath} fill="none" style={{ stroke: 'var(--chart-series)' }} strokeWidth="1.5" />
                    {/* A lone point has no segment to draw (a 1-point path is
                        invisible), so mark it with a dot so the reading shows. */}
                    {n === 1 && (
                        <circle cx={x(0)} cy={y(series[0].avg_value)} r="4" style={{ fill: 'var(--chart-series)' }} />
                    )}
                    {/* X labels (7 evenly spaced); AM/PM drops to a line below */}
                    {xTicks.map((tick, i) => {
                        const lines = fmtTickLines(tick.bucket, rangeKey, settings);
                        return (
                            <text key={i} x={tick.px} y={H - 6} textAnchor={tick.anchor}
                                  fontSize="20" fill="currentColor" fillOpacity="0.55">
                                {lines.length === 2 ? (
                                    <>
                                        <tspan x={tick.px} dy="-18">{lines[0]}</tspan>
                                        <tspan x={tick.px} dy="18" fontSize="15">{lines[1]}</tspan>
                                    </>
                                ) : lines[0]}
                            </text>
                        );
                    })}
                </svg>
            )}
        </div>
    );
}

// Device-page section: one expandable "Sensor History" card that stacks a chart
// for each of the device's telemetry attributes.
// The time-frame row. Shared by Sensor History and the device page's Wi-Fi
// sheet, so a chart offers the same ranges wherever it is drawn.
export function RangeButtons({ rangeKey, onChange }) {
    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-sm)' }}
             onClick={e => e.stopPropagation()}>
            {RANGES.map(r => (
                <button
                    key={r.key}
                    className="btn btn-secondary"
                    style={{ fontSize: 'var(--font-size-xs)', padding: 'var(--space-xs) var(--space-sm)', opacity: rangeKey === r.key ? 1 : 0.55 }}
                    onClick={() => onChange(r.key)}
                >
                    {r.label}
                </button>
            ))}
        </div>
    );
}

export function TelemetrySection({ attrs, send }) {
    const { t } = useT();
    const { fromCid } = useLabel();
    const [open, setOpen] = useState(false);
    // One shared time-frame for every chart on the card — hoisted off the
    // individual charts so a multi-chart card ranges as a unit.
    const [rangeKey, setRangeKey] = useState('24h');

    if (!attrs || attrs.length === 0) return null;

    return (
        <div className="card">
            <div className="card-header--sticky col gap-sm pointer"
                 onClick={() => setOpen(o => !o)}>
                <div className="row">
                    <button
                        className="btn btn-icon"
                        title={open ? t('common.collapse') : t('common.expand')}
                        onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
                        style={{ flexShrink: 0, transition: 'transform var(--t)', transform: open ? 'rotate(90deg)' : 'none' }}
                    ><ChevyRightIcon /></button>
                    <SensorHistoryIcon />
                    <span className="font-lg dim">{t('telemetry.sensor_history')}</span>
                </div>
                {open && <RangeButtons rangeKey={rangeKey} onChange={setRangeKey} />}
            </div>

            {open && attrs.map(a => {
                // A reading no service owns (a calculated one) carries its own
                // second line; its cid would only resolve to itself.
                const { label, location } = fromCid(a.target_cid);
                const svcLine = a.note ?? (location ? `${label} · ${location}` : label);
                return (
                    <div key={a.target_cid}
                         style={{
                             marginTop:  'var(--space-lg)',
                             paddingTop: 'var(--space-lg)',
                             borderTop:  '1px solid var(--border)',
                         }}>
                        <div className="row mb-xs">
                            <span className="font-md dim flex-1">{a.label}</span>
                            {/* The Range of a reading with no chip is chosen
                                here (rangePicker.jsx withRanges). */}
                            {a.pickRange && (
                                <button className="btn-bare font-sm text-accent" onClick={a.pickRange}>
                                    {t('range.chart_line', { name: a.range_name ?? t('range.none_chosen') })}
                                </button>
                            )}
                        </div>
                        <div className="font-sm dim mb-xs">{svcLine}</div>
                        <TelemetryChart target_cid={a.target_cid} unit={a.unit} type={a.type}
                                        rangeKey={rangeKey} send={send}
                                        range={a.range ?? null} reading={a.reading ?? null} />
                    </div>
                );
            })}
        </div>
    );
}

export default TelemetryChart;
