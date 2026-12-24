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
// ★ A point sits at its TIME, not at its place in the list. Most readings
// report only when they change, so a quiet night is hours with no bucket at
// all; spaced by index, those hours vanished and the day was stretched over
// them. The line still runs across a quiet stretch — no report means the value
// held — so it is never broken there. The same goes for each END: the server
// sends the value already in force when the range began and how far the newest
// one is known to hold (`start`, `end`), so a sensor steady all day draws a
// flat line to now, and an offline one's stops when it went offline.
//
// TelemetryReadings is the same reading as a table: each time the value
// changed AS SHOWN in the range, newest first, with how long it held, a page at
// a time (TELEMETRY_GET_READINGS; the rounding rule is shared/ShownValue.js, so
// the server's "changed" and the printed value agree). The last one listed is
// the value already in force when the range began. Raw readings are kept
// only retention_days.telemetry days, so a longer range lists those and says
// why it stops.
//
// TelemetryHistory is one reading's history with its own chart/table switch
// at its top — each history switches alone (user, 2026-12-14).
//
// TelemetrySection is the device-page integration: an expandable list of the
// device's telemetry attributes, one time frame for the whole card.
//
// A reading that wears a Range draws its band EDGES as dashed rules, each band
// named at the right of its stretch (design/Ranges_Design.md §1.8), converted
// from the Range's unit back to the reading's (shared/Ranges.js). The scale
// widens to take in the nearest edge above and below the data, but only one
// data-span out — far enough to show how close the next band is, never so far
// that the history flattens into a line. In the table, each reading names the
// band its value lies in.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { ChevyRightIcon, SensorHistoryIcon, TableIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';
import { useUser }        from '../context/UserContext.js';
import { useLabel }       from '../context/LabelContext.jsx';
import { qualifyLabel }   from '../utils/labels.js';
import { formatTime, isTemperatureType, tempUnitLabel, durationText } from '../utils/display.js';
import { sortedBands, fromRangeUnit, toRangeUnit, bandForValue, bandById, isTemperatureKind } from '../../../shared/Ranges.js';
import { shownValue } from '../../../shared/ShownValue.js';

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

const rangeOf = (rangeKey) => RANGES.find(r => r.key === rangeKey) ?? RANGES[0];

// The two ways to look at a reading's history.
const VIEWS = [
    { key: 'chart', Icon: SensorHistoryIcon, title: 'telemetry.view_chart' },
    { key: 'table', Icon: TableIcon,         title: 'telemetry.view_table' },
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

// One value as the chart's axis and the table both print it — the shared rule
// the server judges a change by. A temperature is converted to the user's
// °F/°C and wears a degree sign, as formatAttributeValue prints it.
function valueText(v, type, settings) {
    const n = shownValue(v, type, settings?.temperature);
    if (n == null) return '';
    return isTemperatureKind(type) ? `${n.toFixed(1)}°` : String(n);
}

// The unit a reading is shown in: temperature follows the user's °F/°C
// setting; every other type takes the unit the server resolved (already scaled
// to base units by the attribute's multiplier), with the caller's `unit` as an
// override. Server-sourced so no page has to plumb units.
const displayUnit = (type, unit, serverUnit, settings) =>
    isTemperatureType(type) ? tempUnitLabel(settings) : (unit ?? serverUnit ?? null);

function TelemetryChart({ target_cid, unit, type, rangeKey, send, range = null, reading = null }) {
    const { t } = useT();
    const { settings } = useUser();

    // The curve geometry stays in raw values — C→F is affine, so the shape is
    // identical; only the axis labels and unit reflect the chosen scale.
    const fmtLabel = v => valueText(v, type, settings);
    const [data,     setData]     = useState(null);
    const [loading,  setLoading]  = useState(false);

    const dispUnit = displayUnit(type, unit, data?.unit, settings);

    useEffect(() => {
        let cancelled = false;
        const to    = new Date().toISOString();
        const from  = new Date(Date.now() - rangeOf(rangeKey).ms).toISOString();
        setLoading(true);
        send(COMMANDS.TELEMETRY_GET_SERIES, { target_cid, from, to })
            .then(d => { if (!cancelled) setData(d); })
            .catch(() => { if (!cancelled) setData(null); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [target_cid, rangeKey, send]);

    // What is drawn: the buckets, with the value held at each end of the range.
    // A bucket is labelled by its START, so one that already covers `from`
    // leaves the start point nothing to add. The last value is drawn from when
    // it took hold: straight from its hour's average, the line would drift
    // toward it all through the quiet stretch.
    const buckets = (data?.series ?? []).map(p => ({ ...p, time: Date.parse(p.bucket) }));
    const heldAt  = (at, value) => ({ time: Date.parse(at), min_value: value, max_value: value, avg_value: value });
    const { start, end } = data ?? {};
    const series  = [];
    if (start && !(buckets[0]?.time <= Date.parse(start.at))) series.push(heldAt(start.at, start.value));
    series.push(...buckets);
    for (const at of end ? [end.since, end.at] : []) {
        const after = series.at(-1)?.time ?? Date.parse(data.from);
        if (Date.parse(at) > after) series.push(heldAt(at, end.value));
    }
    const n = series.length;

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

    // X domain: the range asked for, in time. The first bucket can begin a
    // little before `from` — widen to it rather than draw it off the left edge.
    const times = series.map(p => p.time);
    let tMin = Math.min(Date.parse(data?.from), times[0]);
    let tMax = Math.max(Date.parse(data?.to),   times[n - 1]);
    if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) { tMin = times[0]; tMax = times[n - 1]; }
    if (!(tMax > tMin)) { tMin -= 1; tMax += 1; }

    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;
    const x = i => PAD.left + ((times[i] - tMin) / (tMax - tMin)) * plotW;
    const y = v => PAD.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

    // 7 evenly spaced ticks per axis (both endpoints + 5 interior labels).
    const TICKS = 7;
    const yTicks = Array.from({ length: TICKS }, (_, i) =>
        yMax - ((yMax - yMin) * i) / (TICKS - 1));
    const xTicks = n
        ? Array.from({ length: TICKS }, (_, i) => {
              const frac = i / (TICKS - 1);
              return { px: PAD.left + frac * plotW, at: new Date(tMin + frac * (tMax - tMin)).toISOString(),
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
                    {/* X labels (7 evenly spaced in time); AM/PM drops to a line below */}
                    {xTicks.map((tick, i) => {
                        const lines = fmtTickLines(tick.at, rangeKey, settings);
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

// The calendar day a reading falls on, in the server's zone: "Today",
// "Yesterday", else the weekday and date (and the year, once it is not this one).
function dayLabel(d, settings, t) {
    const tz  = settings?.timezone ? { timeZone: settings.timezone } : {};
    const ymd = when => when.toLocaleDateString('en-CA', tz);
    const day = ymd(d);
    if (day === ymd(new Date()))                    return t('common.today');
    if (day === ymd(new Date(Date.now() - 864e5)))  return t('common.yesterday');
    const thisYear = day.slice(0, 4) === ymd(new Date()).slice(0, 4);
    return d.toLocaleDateString(undefined, {
        weekday: 'short', month: 'short', day: 'numeric',
        ...(thisYear ? {} : { year: 'numeric' }), ...tz,
    });
}

// A reading's time of day, to the second — a busy sensor reports twice a minute.
function readingTime(d, settings) {
    const tz = settings?.timezone ? { timeZone: settings.timezone } : {};
    return d.toLocaleTimeString(undefined, {
        hour: 'numeric', minute: '2-digit', second: '2-digit',
        hour12: settings?.time_format !== '24h', ...tz,
    });
}

/**
 * One reading's history as a table: each change, newest first, under a heading
 * for each day — its time, the value, how long it held, and the band the value
 * lies in when the reading wears a Range. Older changes load a page at a time.
 *
 * How long a value held runs to the change listed above it; the newest one is
 * still holding, so it reads "so far" (counted when the table was drawn — no
 * ticking clock). Unless the server says when it stopped being known to hold
 * (`held_until`: the device went offline), which is then where it ends.
 *
 * The band is the one the VALUE lies in, by the Range's edges — not a replay
 * of settle and waits, which decide when the live band moved, not where a
 * value sits.
 */
function TelemetryReadings({ target_cid, unit, type, rangeKey, send, range = null, reading = null }) {
    const { t } = useT();
    const { settings } = useUser();
    // A change is judged in the unit the user reads it in.
    const temperature = settings?.temperature;
    // { from, readings, more, unit, kept_days, held_until }
    const [page,    setPage]    = useState(null);
    const [loading, setLoading] = useState(false);

    // A new reading or time frame starts the list again from now.
    useEffect(() => {
        let cancelled = false;
        const from = new Date(Date.now() - rangeOf(rangeKey).ms).toISOString();
        setPage(null);
        setLoading(true);
        send(COMMANDS.TELEMETRY_GET_READINGS, { target_cid, from, type, temperature })
            .then(d => { if (!cancelled) setPage({ ...d, from }); })
            .catch(() => { if (!cancelled) setPage(null); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [target_cid, rangeKey, type, temperature, send]);

    const readings = page?.readings ?? [];

    // The next page ends where this one does. A page that comes back after
    // the time frame changed belongs to a list that is gone: dropped.
    const loadOlder = () => {
        const before = readings[readings.length - 1]?.recorded_at;
        if (!before || loading) return;
        const { from } = page;
        setLoading(true);
        send(COMMANDS.TELEMETRY_GET_READINGS, { target_cid, from, before, type, temperature })
            .then(d => setPage(p => p?.from === from && p.readings.at(-1)?.recorded_at === before
                ? { ...p, more: d.more, readings: [...p.readings, ...d.readings] }
                : p))
            .catch(() => {})
            .finally(() => setLoading(false));
    };

    if (readings.length === 0) {
        return (
            <div className="dim font-md text-center p-xl">
                {loading ? t('common.loading') : t('telemetry.no_data')}
            </div>
        );
    }

    const dispUnit = displayUnit(type, unit, page?.unit, settings);
    const rangeUnit = range ? (range.unit ?? reading?.unit) : null;
    const bandName = v => {
        const band = bandById(range, bandForValue(range, toRangeUnit(v, reading, rangeUnit)));
        return band ? (band.name || `${t('range.level_label')} ${band.level}`) : '—';
    };
    const columns = range ? 4 : 3;
    const drawnAt = Date.now();

    // A range longer than raw readings are kept stops short of its start:
    // say so once the list has run out, or it reads as "nothing happened".
    const keptMs = (page?.kept_days ?? Infinity) * 864e5;
    const cutShort = !page?.more && rangeOf(rangeKey).ms > keptMs;

    const rows = [];
    let lastDay = null;
    readings.forEach((r, i) => {
        const d   = new Date(r.recorded_at);
        const until = i > 0           ? Date.parse(readings[i - 1].recorded_at)
                    : page.held_until ? Date.parse(page.held_until)
                    : drawnAt;
        const held  = until > d.getTime() ? durationText((until - d.getTime()) / 1000, t) : '—';
        const day = dayLabel(d, settings, t);
        if (day !== lastDay) {
            rows.push(
                <tr key={`day-${i}`}>
                    <td colSpan={columns} className="fw-bold pt-sm">{day}</td>
                </tr>
            );
            lastDay = day;
        }
        rows.push(
            <tr key={i}>
                <td>{readingTime(d, settings)}</td>
                <td className="text-right">{valueText(r.value, type, settings)}</td>
                <td className="text-right">{i === 0 && !page.held_until ? t('telemetry.held_so_far', { duration: held }) : held}</td>
                {range && <td className="text-right">{bandName(r.value)}</td>}
            </tr>
        );
    });

    return (
        <div className="pt-sm px-xs pb-xs col gap-sm">
            <table className="w-full font-md">
                <thead>
                    <tr className="dim">
                        <th className="text-left fw-normal">{t('telemetry.col_time')}</th>
                        <th className="text-right fw-normal">
                            {dispUnit ? `${t('common.value')} (${dispUnit})` : t('common.value')}
                        </th>
                        <th className="text-right fw-normal">{t('telemetry.col_held')}</th>
                        {range && <th className="text-right fw-normal">{t('telemetry.col_band')}</th>}
                    </tr>
                </thead>
                <tbody>{rows}</tbody>
            </table>
            {page?.more && (
                <button className="btn btn-secondary" onClick={loadOlder} disabled={loading}>
                    {loading ? t('common.loading') : t('telemetry.show_older')}
                </button>
            )}
            {cutShort && (
                <div className="dim font-sm">{t('telemetry.kept_days', { count: page.kept_days })}</div>
            )}
        </div>
    );
}

// A row of choice buttons, the chosen one at full strength. The time frame
// and the chart/table switch look alike: both pick one of a few.
const _rowStyle    = { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-sm)' };
const _choiceStyle = on => ({
    fontSize: 'var(--font-size-xs)', padding: 'var(--space-xs) var(--space-sm)', opacity: on ? 1 : 0.55,
});

/**
 * One reading's history, as a chart or as a table of its changes, with its
 * own switch at its top. Each history switches alone; the time frame is the
 * caller's, shared by every history it draws.
 */
export function TelemetryHistory(props) {
    const { t } = useT();
    const [view, setView] = useState('chart');
    return (
        <div className="col gap-xs">
            <div style={_rowStyle}>
                {VIEWS.map(v => (
                    <button
                        key={v.key}
                        className="btn btn-secondary"
                        title={t(v.title)}
                        aria-label={t(v.title)}
                        aria-pressed={view === v.key}
                        style={_choiceStyle(view === v.key)}
                        onClick={() => setView(v.key)}
                    ><v.Icon size={ICON_SIZE_SM} /></button>
                ))}
            </div>
            {view === 'table' ? <TelemetryReadings {...props} /> : <TelemetryChart {...props} />}
        </div>
    );
}

// The time-frame row. Shared by Sensor History and the device page's signal
// and battery sheets, so a history offers the same ranges wherever it is drawn.
export function RangeButtons({ rangeKey, onChange }) {
    return (
        <div style={_rowStyle} onClick={e => e.stopPropagation()}>
            {RANGES.map(r => (
                <button
                    key={r.key}
                    className="btn btn-secondary"
                    aria-pressed={rangeKey === r.key}
                    style={_choiceStyle(rangeKey === r.key)}
                    onClick={() => onChange(r.key)}
                >
                    {r.label}
                </button>
            ))}
        </div>
    );
}

// Device-page section: one expandable "Sensor History" card that stacks a
// history for each of the device's telemetry attributes. `nameServices` puts the
// service's name under each title: for a page that covers more than one (a kit,
// a group), where the title alone cannot say whose chart it is.
export function TelemetrySection({ attrs, send, nameServices = false }) {
    const { t } = useT();
    const { fromCid } = useLabel();
    const [open, setOpen] = useState(false);
    // One shared time-frame for every history on the card — hoisted off the
    // individual charts so a multi-chart card ranges as a unit. Chart or table
    // is each history's own.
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
                // second line; its cid would only resolve to itself. A kit page
                // passes the member's own name (`service_name`).
                const { label, location } = fromCid(a.target_cid);
                const svcLine = a.note ?? (nameServices ? qualifyLabel(a.service_name ?? label, location) : null);
                return (
                    <div key={a.target_cid}
                         style={{
                             marginTop:  'var(--space-lg)',
                             paddingTop: 'var(--space-lg)',
                             borderTop:  '1px solid var(--border)',
                         }}>
                        <div className="font-md dim mb-xs">{a.label}</div>
                        {svcLine && <div className="font-sm dim mb-xs">{svcLine}</div>}
                        {/* The Range its band lines come from (pickerRange.jsx
                            withRanges) — chosen in the Readings sheet. */}
                        {a.range_name && (
                            <div className="font-sm dim mb-xs">{t('range.label')} {a.range_name}</div>
                        )}
                        <TelemetryHistory target_cid={a.target_cid} unit={a.unit} type={a.type}
                                          rangeKey={rangeKey} send={send}
                                          range={a.range ?? null} reading={a.reading ?? null} />
                    </div>
                );
            })}
        </div>
    );
}

