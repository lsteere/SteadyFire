// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// meshCard.jsx — the System Monitor's Mesh card
// ============================================================================
// A map of the radio mesh (Thread today): which device relays for which, and
// how well each link hears. It opens on the last walk the server took (the
// telemetry poller walks every pass); Map Now walks again. A map is a live
// walk of the network, so it never rides the status poll.
//
// ★ SIGNAL IS NEVER CARRIED BY COLOUR. A line's strength band is its THICKNESS
// and DASH, and the list under the map gives its dBm and says it again in
// words. The dBm is NOT printed on the line — a figure on every line cluttered
// the map (user decision). The owner is red/green colour impaired, and a heat-coloured mesh
// would be a picture of nothing.
//
// ★ A LINE SHOWS ITS WEAKER END. Two repeaters each report how well they hear
// the other, and the figures differ by a few dB. A link is only as good as the
// direction that hears worse, so that is the band the line is drawn in and
// the figure the list leads with; both ends are in the list. A device and its parent carry one reading only — the parent's —
// because asking a sleeping device would wake it.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useUser } from '../context/UserContext.js';
import { formatTime } from '../utils/display.js';
import CollapseCard from './collapseCard.jsx';
import HelpButton, { HelpBody, HelpItem } from './helpBody.jsx';
import { layoutMesh } from './meshLayout.js';

// Line style per link-quality band (Thread's 0–3). Thickness and dash, never
// hue. `null` is a link whose margin nobody reported.
const BAND = {
    3:    { width: 4,   dash: null },
    2:    { width: 2.5, dash: null },
    1:    { width: 2.5, dash: '8 6' },
    0:    { width: 2,   dash: '2 6' },
    null: { width: 1.5, dash: '2 6' },
};
const band = q => BAND[q ?? 'null'] ?? BAND.null;

// SVG text does not wrap, so a name is broken into lines here: at spaces,
// LINE_CHARS to a line, and a word longer than a line is split. Past
// MAX_LINES the last line ends in "…" — the full name is the tooltip and is
// spelled out in the list below. Three lines fit the room meshLayout leaves
// under the outer ring (MARGIN).
const LINE_CHARS  = 14;
const MAX_LINES   = 3;
const LINE_HEIGHT = 17;
function wrapName(name) {
    const lines = [];
    let line = '';
    for (let word of name.split(/\s+/).filter(Boolean)) {
        while (word.length > LINE_CHARS) {
            if (line) { lines.push(line); line = ''; }
            lines.push(word.slice(0, LINE_CHARS));
            word = word.slice(LINE_CHARS);
        }
        if (!line) line = word;
        else if (line.length + 1 + word.length <= LINE_CHARS) line += ` ${word}`;
        else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    if (lines.length <= MAX_LINES) return lines;
    const kept = lines.slice(0, MAX_LINES);
    kept[MAX_LINES - 1] = `${kept[MAX_LINES - 1].slice(0, LINE_CHARS - 1)}…`;
    return kept;
}

export default function MeshCard({ send, onOpenCid, t }) {
    const { settings } = useUser();
    const [result, setResult] = useState(null);   // { meshes } from the last map
    const [busy,   setBusy]   = useState(false);
    const [error,  setError]  = useState(null);

    const aliveRef = useRef(true);
    useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);

    // The last walk, if the server has one — no walk is started by opening.
    useEffect(() => {
        send(COMMANDS.SYSTEM_MESH_TOPOLOGY, { cached: true })
            .then(res => { if (aliveRef.current && res?.meshes?.length) setResult(prev => prev ?? res); })
            .catch(() => {});   // nothing to show is the not-mapped state already
    }, []);   // eslint-disable-line react-hooks/exhaustive-deps

    async function mapNow() {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            const res = await send(COMMANDS.SYSTEM_MESH_TOPOLOGY, {});
            if (aliveRef.current) setResult(res);
        } catch (err) {
            // The last map stays up: a failed refresh is not an empty mesh.
            if (aliveRef.current) setError(t('mesh.map_failed', { error: err.message }));
        } finally {
            if (aliveRef.current) setBusy(false);
        }
    }

    const Meshes_ = result?.meshes ?? [];
    const captured_at = Meshes_.find(M => M.captured_at)?.captured_at;

    return (
        <CollapseCard
            title={t('mesh.title')}
            persistKey="monitor-mesh"
            summaryBelow
            summary={<span className="dim font-sm">{t('mesh.summary')}</span>}
            help={
                <HelpButton title={t('help.mesh.title')}>
                    <HelpBody lead={t('help.mesh.lead')}>
                        <HelpItem term={t('mesh.legend_lines')} desc={t('help.mesh.lines')} />
                        <HelpItem term={t('mesh.role_router')}  desc={t('help.mesh.repeater')} />
                        <HelpItem term={t('mesh.weaker_end')}   desc={t('help.mesh.weaker_end')} />
                    </HelpBody>
                </HelpButton>
            }
        >
            {error && <div className="text-warning font-sm">{error}</div>}

            {!result && !busy && <span className="dim font-sm">{t('mesh.not_mapped')}</span>}

            {Meshes_.map(Mesh => (
                <MeshView key={Mesh.protocol} Mesh={Mesh} onOpenCid={onOpenCid} t={t} />
            ))}

            <div className="row-inline gap-sm wrap pt-sm">
                <button className="btn btn-secondary" disabled={busy} onClick={mapNow}>
                    {busy ? t('mesh.mapping') : (result ? t('mesh.map_again') : t('mesh.map_now'))}
                </button>
                {captured_at && !busy && (
                    <span className="dim font-sm">
                        {t('mesh.mapped_at', { when: formatTime(captured_at, settings) })}
                    </span>
                )}
            </div>
        </CollapseCard>
    );
}

// One protocol's mesh: the map, its key, and the links in words.
function MeshView({ Mesh, onOpenCid, t }) {
    if (Mesh.error) {
        return <div className="text-warning font-sm">{t('mesh.unreadable', { error: Mesh.error })}</div>;
    }

    const byId = new Map(Mesh.devices.map(D => [D.id, D]));
    // A radio that is not one of our devices (another hub's border router) has
    // no name, so it is named by what it does.
    const nameOf = id => {
        const D = byId.get(id);
        if (!D) return id;
        if (D.name) return D.name;
        return D.node_cid ? id : t(`mesh.unknown_${D.role}`);
    };

    const { positions, size } = layoutMesh({ ...Mesh, devices: Mesh.devices.map(D => ({ ...D, name: nameOf(D.id) })) });
    const half = size / 2;

    // Weakest first: the list exists to answer "which link is the problem".
    const Links_ = [...Mesh.links].sort((a, b) => (a.rssi ?? 1) - (b.rssi ?? 1));
    const silent = Mesh.devices.filter(D => !D.answered).length;

    return (
        <div className="col gap-sm pt-sm">
            <span className="font-md">
                {Mesh.network ? `${Mesh.technology} · ${Mesh.network}` : Mesh.technology}
            </span>

            <svg viewBox={`${-half} ${-half} ${size} ${size}`}
                 role="img" aria-label={t('mesh.map_label', { technology: Mesh.technology })}
                 style={{ width: '100%', maxWidth: '28rem', display: 'block', margin: '0 auto', color: 'var(--text)' }}>

                {Mesh.links.map(L => {
                    const A = positions.get(L.from), B = positions.get(L.to);
                    if (!A || !B) return null;
                    const { width, dash } = band(L.quality);
                    return (
                        <line key={`${L.from}-${L.to}`} x1={A.x} y1={A.y} x2={B.x} y2={B.y}
                              stroke="currentColor" strokeOpacity="0.6"
                              strokeWidth={width} strokeDasharray={dash ?? undefined} />
                    );
                })}

                {Mesh.devices.map(D => {
                    const P = positions.get(D.id);
                    if (!P) return null;
                    const name = nameOf(D.id);
                    const open = D.node_cid && onOpenCid ? () => onOpenCid(D.node_cid) : null;
                    return (
                        <g key={D.id}
                           role={open ? 'button' : undefined}
                           tabIndex={open ? 0 : undefined}
                           aria-label={open ? name : undefined}
                           onClick={open ?? undefined}
                           onKeyDown={open ? (e => {
                               if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
                           }) : undefined}
                           style={{ cursor: open ? 'pointer' : 'default' }}>
                            <title>{`${name} — ${t(`mesh.role_${D.role}`)}`}</title>
                            <DeviceMark role={D.role} sleepy={D.sleepy} silent={!D.answered} x={P.x} y={P.y} />
                            <text x={P.x} y={P.y + 30} fontSize="15" textAnchor="middle"
                                  fill="currentColor" stroke="var(--card-bg)" strokeWidth="5" paintOrder="stroke">
                                {wrapName(name).map((line, i) => (
                                    <tspan key={i} x={P.x} dy={i === 0 ? 0 : LINE_HEIGHT}>{line}</tspan>
                                ))}
                            </text>
                        </g>
                    );
                })}
            </svg>

            <Legend t={t} />

            {silent > 0 && (
                <span className="text-warning font-sm">{t('mesh.unanswered', { count: silent })}</span>
            )}

            <div className="col gap-xs">
                {Links_.map(L => (
                    <div key={`l-${L.from}-${L.to}`} className="col pt-xs">
                        <span className="font-sm">{`${nameOf(L.from)} ↔ ${nameOf(L.to)}`}</span>
                        <span className="dim font-sm">
                            {L.rssi == null
                                ? t('mesh.no_reading')
                                : t('mesh.link_line', { rssi: L.rssi, quality: t(`mesh.quality_${L.quality ?? 'none'}`) })}
                        </span>
                        {L.readings.length > 1 && (
                            <span className="dim font-sm">
                                {L.readings.map(R => t('mesh.hears', { name: nameOf(R.heard_by), rssi: R.average_rssi })).join(' · ')}
                            </span>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}

// The radio's mark. Shape says what it does; hollow says it sleeps; a dashed
// outline says it did not answer. Never hue.
function DeviceMark({ role, sleepy, silent, x, y }) {
    const fill   = sleepy ? 'var(--card-bg)' : 'var(--accent)';
    const common = {
        style: { fill, stroke: 'var(--accent)' },
        strokeWidth: 3,
        strokeDasharray: silent ? '4 3' : undefined,
    };
    if (role === 'border_router') return <rect x={x - 13} y={y - 13} width="26" height="26" rx="5" {...common} />;
    if (role === 'router')        return <circle cx={x} cy={y} r="13" {...common} />;
    return <circle cx={x} cy={y} r="9" {...common} />;
}

// One key for both questions a reader has: what the shapes are and what the
// lines mean.
function Legend({ t }) {
    const swatch = (q, label) => {
        const { width, dash } = band(q);
        return (
            <span key={`q${q}`} className="row-inline gap-xs">
                <svg viewBox="0 0 28 10" width="28" height="10" aria-hidden="true" style={{ color: 'var(--text)' }}>
                    <line x1="0" y1="5" x2="28" y2="5" stroke="currentColor" strokeOpacity="0.6"
                          strokeWidth={width} strokeDasharray={dash ?? undefined} />
                </svg>
                {label}
            </span>
        );
    };
    const mark = (role, sleepy, label) => (
        <span key={`${role}-${sleepy}`} className="row-inline gap-xs">
            <svg viewBox="-16 -16 32 32" width="16" height="16" aria-hidden="true">
                <DeviceMark role={role} sleepy={sleepy} silent={false} x={0} y={0} />
            </svg>
            {label}
        </span>
    );
    return (
        <div className="col gap-xs dim font-sm">
            <span className="row-inline gap-md wrap">
                {mark('border_router', false, t('mesh.role_border_router'))}
                {mark('router',        false, t('mesh.role_router'))}
                {mark('end_device',    false, t('mesh.role_end_device'))}
                {mark('end_device',    true,  t('mesh.role_sleepy'))}
            </span>
            <span className="row-inline gap-md wrap">
                {swatch(3, t('mesh.quality_3'))}
                {swatch(2, t('mesh.quality_2'))}
                {swatch(1, t('mesh.quality_1'))}
                {swatch(0, t('mesh.quality_0'))}
            </span>
        </div>
    );
}
