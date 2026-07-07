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
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { ChevyRightIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';
import { useUser }        from '../context/UserContext.js';
import { formatTime, formatAttributeValue } from '../utils/helpers.js';

const RANGES = [
    { key: '24h', label: '24h', ms: 24  * 3600e3 },
    { key: '7d',  label: '7d',  ms: 7   * 24 * 3600e3 },
    { key: '30d', label: '30d', ms: 30  * 24 * 3600e3 },
];

// SVG viewBox geometry (responsive: width 100%, fixed aspect via viewBox).
const W = 600, H = 400;
const PAD = { top: 12, right: 12, bottom: 22, left: 40 };

function fmtTick(iso, rangeKey, settings) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const tz = settings?.timezone ? { timeZone: settings.timezone } : {};
    return rangeKey === '24h'
        ? formatTime(d, settings)
        : d.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric', ...tz });
}

function fmtNum(v) {
    if (v == null) return '';
    return Math.abs(v) >= 100 ? Math.round(v).toString() : (Math.round(v * 10) / 10).toString();
}

function TelemetryChart({ target_cid, unit, type, send }) {
    const { t } = useT();
    const { settings } = useUser();
    const [rangeKey, setRangeKey] = useState('24h');

    // Y-axis labels go through formatAttributeValue (same as the events card),
    // which converts °C→°F per the user's temperature setting. The curve geometry
    // stays in raw values — C→F is affine, so the shape is identical; only the
    // axis labels and unit need to reflect the chosen scale.
    const fmtLabel = v => formatAttributeValue(v, type, settings) ?? fmtNum(v);
    const dispUnit = type === 'temperature'
        ? (settings?.temperature === 'F' ? '°F' : '°C')
        : unit;
    const [data,     setData]     = useState(null);
    const [loading,  setLoading]  = useState(false);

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

    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;
    const x = i => PAD.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const y = v => PAD.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

    // Band polygon: along the max line L→R, back along the min line R→L.
    const bandPath = n
        ? 'M' + series.map((p, i) => `${x(i)},${y(p.max_value)}`).join(' L')
              + ' L' + series.slice().reverse().map((p, i) => `${x(n - 1 - i)},${y(p.min_value)}`).join(' L') + ' Z'
        : '';
    const avgPath = n
        ? 'M' + series.map((p, i) => `${x(i)},${y(p.avg_value)}`).join(' L')
        : '';

    return (
        <div style={{ padding: '8px 4px 4px' }}>
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginBottom: 6 }}>
                {RANGES.map(r => (
                    <button
                        key={r.key}
                        className="btn btn-secondary"
                        style={{ fontSize: '0.72rem', padding: '2px 8px', opacity: rangeKey === r.key ? 1 : 0.55 }}
                        onClick={() => setRangeKey(r.key)}
                    >
                        {r.label}
                    </button>
                ))}
            </div>

            {loading && n === 0 ? (
                <div className="dim font-md" style={{ textAlign: 'center', padding: 24 }}>{t('common.loading')}</div>
            ) : n === 0 ? (
                <div className="dim font-md" style={{ textAlign: 'center', padding: 24 }}>{t('telemetry.no_data')}</div>
            ) : (
                <svg viewBox={`0 0 ${W} ${H}`} width="100%" preserveAspectRatio="none"
                     style={{ display: 'block', overflow: 'visible' }}>
                    {/* Y gridlines + labels (min / max) */}
                    {[yMax, yMin].map((v, i) => (
                        <g key={i}>
                            <line x1={PAD.left} y1={y(v)} x2={W - PAD.right} y2={y(v)}
                                  stroke="currentColor" strokeOpacity="0.12" />
                            <text x={PAD.left - 6} y={y(v) + 3} textAnchor="end"
                                  fontSize="20" fill="currentColor" fillOpacity="0.55">{fmtLabel(v)}</text>
                        </g>
                    ))}
                    {/* min–max band + avg line */}
                    <path d={bandPath} fill="#5b9bd5" fillOpacity="0.22" stroke="none" />
                    <path d={avgPath} fill="none" stroke="#5b9bd5" strokeWidth="1.5" />
                    {/* X endpoints */}
                    <text x={PAD.left} y={H - 6} textAnchor="start"
                          fontSize="20" fill="currentColor" fillOpacity="0.55">
                        {fmtTick(series[0].bucket, rangeKey, settings)}
                    </text>
                    <text x={W - PAD.right} y={H - 6} textAnchor="end"
                          fontSize="20" fill="currentColor" fillOpacity="0.55">
                        {fmtTick(series[n - 1].bucket, rangeKey, settings)}
                    </text>
                </svg>
            )}
            {dispUnit && n > 0 && (
                <div className="dim font-sm" style={{ textAlign: 'right', marginTop: 2 }}>{dispUnit}</div>
            )}
        </div>
    );
}

// Device-page section: one expandable "Sensor History" card that stacks a chart
// for each of the device's telemetry attributes.
export function TelemetrySection({ attrs, send }) {
    const { t } = useT();
    const [open, setOpen] = useState(false);

    if (!attrs || attrs.length === 0) return null;

    return (
        <div className="card">
            <div className="card-header--sticky"
                 style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}
                 onClick={() => setOpen(o => !o)}>
                <button
                    className="btn btn-icon"
                    title={open ? t('common.collapse') : t('common.expand')}
                    onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
                    style={{ flexShrink: 0, transition: 'transform var(--t)', transform: open ? 'rotate(90deg)' : 'none' }}
                ><ChevyRightIcon /></button>
                <span className="font-lg dim">{t('telemetry.sensor_history')}</span>
            </div>

            {open && attrs.map(a => (
                <div key={a.target_cid}
                     style={{
                         marginTop:  16,
                         paddingTop: 16,
                         borderTop:  '1px solid rgba(255,255,255,0.08)',
                     }}>
                    <div className="font-md dim" style={{ marginBottom: 2 }}>{a.label}</div>
                    <TelemetryChart target_cid={a.target_cid} unit={a.unit} type={a.type} send={send} />
                </div>
            ))}
        </div>
    );
}

export default TelemetryChart;
