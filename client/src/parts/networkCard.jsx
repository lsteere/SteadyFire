// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// networkCard.jsx — the System Monitor's Network card
// ============================================================================
// Every device, placed under what it reaches this server through: the Thread
// mesh, the Wi-Fi access point, a bridge, or a hub by way of a vendor's cloud
// (the server's NetworkMap.js). Filters hide a protocol or a connection.
// Thread comes from the last walk the server took (the telemetry poller walks
// every pass); Map Now walks again. Everything else is read as it stands.
//
// ★ SIGNAL IS NEVER CARRIED BY COLOUR. A line's strength band is its THICKNESS
// and DASH, and the list under the map gives its dBm and says it again in
// words. The dBm is NOT printed on the line — a figure on every line cluttered
// the map (user decision). The owner is red/green colour impaired, and a
// heat-coloured mesh would be a picture of nothing.
//
// ★ A DEVICE WEARS ITS CARD'S PICTURE, AT REST — the primary service's COLD
// image, through useServiceImage (the one resolution every card uses). Cold for
// every device, whatever it is doing: the map is about how things connect, and
// a lit-up picture would read as something to look at (user decision). So
// the role a dot's size used to carry is a RING: a plain ring round anything
// that carries other devices (repeater, hub, bridge), dashed when it is not
// answering. Sleeping is said in the tooltip and the link list — a third ring
// style would be too close to the other two to read.
//
// ★ NOT MEASURED IS NOT WEAK. Most connections have no signal reading — a
// wire, a bridge, the internet. Those draw as a thin plain line, never in a
// weak band's dash, or the map would call a wired device a bad link.
//
// ★ A LINE SHOWS ITS WEAKER END. Two Thread repeaters each report how well
// they hear the other, and the figures differ by a few dB. A link is only as
// good as the direction that hears worse, so that is the band the line is
// drawn in and the figure the list leads with; both ends are in the list. A
// device and its parent carry one reading only — the parent's — because asking
// a sleeping device would wake it.
// ============================================================================

import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useUser } from '../context/UserContext.js';
import { formatTime } from '../utils/display.js';
import { loadFilters, saveFilters } from '../utils/localPrefs.js';
import { rssiQuality } from '../utils/Icons.jsx';
import { useServiceImage } from './deviceComponents.jsx';
import BottomSheet, { CLEAR_FILTERS_VALUE, clearFiltersOption } from './bottomSheet.jsx';
import FilterButton from './filterButton.jsx';
import CollapseCard from './collapseCard.jsx';
import HelpButton, { HelpBody, HelpItem } from './helpBody.jsx';
import { layoutNetwork, visibleNetwork } from './networkLayout.js';

// localStorage: this person's filter (see utils/localPrefs.js).
const FILTERS_KEY = 'network-map-filters';

// A device picture's side, in viewBox units.
const IMAGE = 40;

// One unit of the map's viewBox, in CSS pixels. Fixed rather than fitted, so a
// big house gives a bigger map to scroll and its names stay readable.
const SCALE = 0.8;

// Line style per quality band (0–3). Thickness and dash, never hue. `null` is
// a Thread link whose margin nobody reported; UNMEASURED is a connection that
// has no signal at all.
const BAND = {
    3:    { width: 4,   dash: null },
    2:    { width: 2.5, dash: null },
    1:    { width: 2.5, dash: '8 6' },
    0:    { width: 2,   dash: '2 6' },
    null: { width: 1.5, dash: '2 6' },
};
const UNMEASURED = { width: 1.25, dash: null, opacity: 0.35 };

// The quality a link is drawn at: Thread's own link quality, or a Wi-Fi /
// LoRa reading put in the same band its device's badge shows.
const qualityOf = L => (L.radio === 'Thread' ? L.quality : rssiQuality(L.rssi, L.radio));
const lineOf = L => (L.measured ? { ...BAND[qualityOf(L) ?? 'null'], opacity: 0.6 } : UNMEASURED);

// Filter chip order — the connections, nearest the server first.
const CONNECTION_ORDER = ['built_in', 'ethernet', 'wifi', 'ip', 'thread', 'bridged', 'lora'];

// SVG text does not wrap, so a name is broken into lines here: at spaces,
// LINE_CHARS to a line, and a word longer than a line is split. Past
// MAX_LINES the last line ends in "…" — the full name is the tooltip and is
// spelled out in the list below. Three lines fit the room networkLayout leaves
// under the lowest node (PAD).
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

export default function NetworkCard({ send, onOpenCid, devices = null, t }) {
    const { settings } = useUser();
    const [result, setResult] = useState(null);   // { nodes, links, mesh_captured_at, errors }
    const [busy,   setBusy]   = useState(false);
    const [error,  setError]  = useState(null);
    const [filters, setFilters] = useState(() => loadFilters(FILTERS_KEY));

    const aliveRef = useRef(true);
    useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);

    // Opens on what the server has — Thread from its last walk, no walk started.
    useEffect(() => {
        send(COMMANDS.SYSTEM_MESH_TOPOLOGY, { cached: true })
            .then(res => { if (aliveRef.current && res?.nodes) setResult(prev => prev ?? res); })
            .catch(err => { if (aliveRef.current) setError(t('mesh.map_failed', { error: err.message })); });
    }, []);   // eslint-disable-line react-hooks/exhaustive-deps

    async function mapNow() {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            const res = await send(COMMANDS.SYSTEM_MESH_TOPOLOGY, {});
            if (aliveRef.current) setResult(res);
        } catch (err) {
            // The last map stays up: a failed refresh is not an empty network.
            if (aliveRef.current) setError(t('mesh.map_failed', { error: err.message }));
        } finally {
            if (aliveRef.current) setBusy(false);
        }
    }

    // The Devices page's filter, the same way round: ticking narrows to what
    // is ticked, and nothing ticked in a section means all of it.
    function selectFilter(value) {
        const next = value === CLEAR_FILTERS_VALUE ? []
            : filters.includes(value) ? filters.filter(k => k !== value) : [...filters, value];
        setFilters(next);
        saveFilters(FILTERS_KEY, next);
    }

    return (
        <CollapseCard
            title={t('network.title')}
            persistKey="monitor-mesh"
            summaryBelow
            summary={<span className="dim font-sm">{t('network.summary')}</span>}
            help={
                <HelpButton title={t('network.title')}>
                    <HelpBody lead={t('help.network.lead')}>
                        <HelpItem term={t('mesh.legend_lines')}      desc={t('help.network.lines')} />
                        <HelpItem term={t('network.not_measured')}   desc={t('help.network.not_measured')} />
                        <HelpItem term={t('network.role_cloud_any')} desc={t('help.network.cloud')} />
                        <HelpItem term={t('mesh.role_router')}       desc={t('help.mesh.repeater')} />
                        <HelpItem term={t('mesh.weaker_end')}        desc={t('help.mesh.weaker_end')} />
                        <HelpItem term={t('network.filters')}        desc={t('help.network.filters')} />
                    </HelpBody>
                </HelpButton>
            }
        >
            {error && <div className="text-warning font-sm">{error}</div>}
            {(result?.errors ?? []).map(E => (
                <div key={E.protocol} className="text-warning font-sm">
                    {t('network.mesh_unreadable', { protocol: E.protocol, error: E.error })}
                </div>
            ))}

            {!result && !error && <span className="dim font-sm">{t('network.loading')}</span>}

            {result && (
                <NetworkView Network={result} filters={filters} onSelectFilter={selectFilter}
                             devices={devices} onOpenCid={onOpenCid} t={t} />
            )}

            <div className="row-inline gap-sm wrap pt-sm">
                <button className="btn btn-secondary" disabled={busy} onClick={mapNow}>
                    {busy ? t('mesh.mapping') : t('mesh.map_now')}
                </button>
                {result?.mesh_captured_at && !busy && (
                    <span className="dim font-sm">
                        {t('network.mesh_mapped_at', { when: formatTime(result.mesh_captured_at, settings) })}
                    </span>
                )}
            </div>
        </CollapseCard>
    );
}

// The filters, the map, its key, and the measured links in words.
function NetworkView({ Network, filters, onSelectFilter, devices, onOpenCid, t }) {
    const [filterOpen, setFilterOpen] = useState(false);
    const connectionLabel = c => (c ? t(`matter.connection_${c}`) : t('network.connection_unknown'));

    // Offered for what this house actually has.
    const Devices_ = Network.nodes.filter(N => !N.infra);
    const protocols = [...new Set(Devices_.map(N => N.protocol).filter(Boolean))].sort();
    const connections = [...new Set(Devices_.map(N => N.connection))]
        .sort((a, b) => CONNECTION_ORDER.indexOf(a) - CONNECTION_ORDER.indexOf(b));
    const filterOptions = [
        ...clearFiltersOption(filters.length > 0),
        { header: true, label: t('network.filter_protocol') },
        ...protocols.map(p => ({ value: `p:${p}`, label: p })),
        { header: true, label: t('network.filter_connection') },
        ...connections.map(c => ({ value: `c:${c}`, label: connectionLabel(c) })),
    ];

    // The card's own picture for each device: its primary service.
    const serviceOf = new Map((devices ?? []).map(D => [D.device_cid,
        (D.services ?? []).find(S => S.endpoint_cid === D.primary_endpoint_cid) ?? D.services?.[0] ?? null,
    ]));

    const Shown = visibleNetwork(Network, filters);
    const byId = new Map(Shown.nodes.map(N => [N.id, N]));

    // Equipment and radios that are not ours are named by what they are.
    const nameOf = id => {
        const N = byId.get(id);
        if (!N) return id;
        if (N.role === 'server')       return t('network.role_server');
        if (N.role === 'access_point') return t('network.role_access_point');
        if (N.role === 'cloud')        return t('network.role_cloud', { name: N.name });
        return N.name ?? t(`mesh.unknown_${N.role}`);
    };

    const { positions, box } = layoutNetwork({
        devices: Shown.nodes.map(N => ({ ...N, name: nameOf(N.id) })),
        links:   Shown.links,
    });

    // A map wider than the card opens with the server in view, not its left
    // edge — the server is what every line leads back to.
    const scrollRef = useRef(null);
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (el) el.scrollLeft = -box.x * SCALE - el.clientWidth / 2;
    }, [box.x, box.width]);

    // Weakest first: the list exists to answer "which link is the problem".
    const Measured_ = Shown.links.filter(L => L.measured)
        .sort((a, b) => (qualityOf(a) ?? -1) - (qualityOf(b) ?? -1) || (a.rssi ?? 1) - (b.rssi ?? 1));
    const offline = Shown.nodes.filter(N => !N.infra && !N.online).length;

    return (
        <div className="col gap-sm pt-sm">
            <span className="row-inline">
                <FilterButton count={filters.length} className={`drawer-toggle${filters.length > 0 ? ' active' : ''}`}
                              onClick={() => setFilterOpen(true)} />
            </span>
            <BottomSheet
                open={filterOpen}
                title={t('common.filter')}
                options={filterOptions}
                multiSelect
                values={filters}
                onSelect={onSelectFilter}
                onClose={() => setFilterOpen(false)}
                showCancel={false}
            />

            <div ref={scrollRef} style={{ overflowX: 'auto' }}>
                <svg viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
                     role="img" aria-label={t('network.map_label')}
                     style={{ width: `${Math.round(box.width * SCALE)}px`, maxWidth: 'none', display: 'block', margin: '0 auto', color: 'var(--text)' }}>

                    {Shown.links.map(L => {
                        const A = positions.get(L.from), B = positions.get(L.to);
                        if (!A || !B) return null;
                        const { width, dash, opacity } = lineOf(L);
                        return (
                            <line key={`${L.from}-${L.to}`} x1={A.x} y1={A.y} x2={B.x} y2={B.y}
                                  stroke="currentColor" strokeOpacity={opacity}
                                  strokeWidth={width} strokeDasharray={dash ?? undefined} />
                        );
                    })}

                    {Shown.nodes.map(N => {
                        const P = positions.get(N.id);
                        if (!P) return null;
                        const name = nameOf(N.id);
                        const open = N.open_cid && onOpenCid ? () => onOpenCid(N.open_cid) : null;
                        const what = [
                            name,
                            N.connection && !N.infra ? connectionLabel(N.connection) : null,
                            N.detail,
                            N.sleepy ? t('mesh.role_sleepy') : null,
                            N.online === false ? t('network.not_answering') : null,
                        ].filter(Boolean).join(' — ');
                        return (
                            <g key={N.id}
                               role={open ? 'button' : undefined}
                               tabIndex={open ? 0 : undefined}
                               aria-label={open ? name : undefined}
                               onClick={open ?? undefined}
                               onKeyDown={open ? (e => {
                                   if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
                               }) : undefined}
                               style={{ cursor: open ? 'pointer' : 'default' }}>
                                <title>{what}</title>
                                <NodeMark role={N.role} silent={N.online === false} x={P.x} y={P.y}
                                          svc={serviceOf.get(N.id) ?? null} />
                                <text x={P.x} y={P.y + 38} fontSize="15" textAnchor="middle"
                                      fill="currentColor" stroke="var(--card-bg)" strokeWidth="5" paintOrder="stroke">
                                    {wrapName(name).map((line, i) => (
                                        <tspan key={i} x={P.x} dy={i === 0 ? 0 : LINE_HEIGHT}>{line}</tspan>
                                    ))}
                                </text>
                            </g>
                        );
                    })}
                </svg>
            </div>

            <Legend t={t} />

            {offline > 0 && (
                <span className="text-warning font-sm">{t('network.offline', { count: offline })}</span>
            )}

            <div className="col gap-xs">
                {Measured_.map(L => (
                    <div key={`l-${L.from}-${L.to}`} className="col pt-xs">
                        <span className="font-sm">{`${nameOf(L.from)} ↔ ${nameOf(L.to)}`}</span>
                        <span className="dim font-sm">
                            {L.rssi == null
                                ? t('mesh.no_reading')
                                : t('mesh.link_line', { rssi: L.rssi, quality: t(`mesh.quality_${qualityOf(L) ?? 'none'}`) })}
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

// A node's mark. Equipment is a shape; a device wears its card's picture, or
// a dot when it has none. A plain ring is something that carries other
// devices; a dashed one is not answering. Never hue.
const RELAYS = new Set(['router', 'hub', 'bridge']);
function NodeMark({ role, silent, x, y, svc = null }) {
    const outline = {
        style: { fill: 'var(--accent)', stroke: 'var(--accent)' },
        strokeWidth: 3,
        strokeDasharray: silent ? '4 3' : undefined,
    };
    if (role === 'server') return <rect x={x - 20} y={y - 20} width="40" height="40" rx="7" {...outline} />;
    if (role === 'cloud')  return <ellipse cx={x} cy={y} rx="24" ry="15" {...outline} />;
    if (role === 'border_router' || role === 'access_point') {
        return <rect x={x - 16} y={y - 16} width="32" height="32" rx="6" {...outline} />;
    }

    const relay = RELAYS.has(role);
    const dot = <circle cx={x} cy={y} r={relay ? 13 : 9} {...outline} />;
    return svc
        ? <DevicePicture svc={svc} x={x} y={y} relay={relay} silent={silent} fallback={dot} />
        : dot;
}

// The device's cold picture, resolved exactly as its card resolves it — asked
// for as not-online, which is the one input pickImageState answers with 'cold'
// before reading any rule. A disc of card colour behind it keeps the lines from
// showing through the artwork.
function DevicePicture({ svc, x, y, relay, silent, fallback }) {
    const { src, onError } = useServiceImage(svc, false);
    if (!src) return fallback;
    const r = IMAGE / 2;
    return (
        <>
            <circle cx={x} cy={y} r={r + 4} style={{ fill: 'var(--card-bg)' }} />
            <image href={src} x={x - r} y={y - r} width={IMAGE} height={IMAGE} onError={onError} />
            {(relay || silent) && (
                <circle cx={x} cy={y} r={r + 6} fill="none" stroke="var(--accent)" strokeWidth="2.5"
                        strokeDasharray={silent ? '5 4' : undefined} />
            )}
        </>
    );
}

// One key for both questions a reader has: what the shapes are and what the
// lines mean.
function Legend({ t }) {
    const swatch = (key, { width, dash, opacity }, label) => (
        <span key={key} className="row-inline gap-xs">
            <svg viewBox="0 0 28 10" width="28" height="10" aria-hidden="true" style={{ color: 'var(--text)' }}>
                <line x1="0" y1="5" x2="28" y2="5" stroke="currentColor" strokeOpacity={opacity}
                      strokeWidth={width} strokeDasharray={dash ?? undefined} />
            </svg>
            {label}
        </span>
    );
    const mark = (key, label, node) => (
        <span key={key} className="row-inline gap-xs">
            <svg viewBox="-26 -26 52 52" width="20" height="20" aria-hidden="true">{node}</svg>
            {label}
        </span>
    );
    const ring = dash => (
        <circle cx="0" cy="0" r="22" fill="none" stroke="var(--accent)" strokeWidth="3.5" strokeDasharray={dash} />
    );
    return (
        <div className="col gap-xs dim font-sm">
            <span className="row-inline gap-md wrap">
                {mark('server', t('network.role_server'),    <NodeMark role="server"       x={0} y={0} />)}
                {mark('equip',  t('network.role_equipment'), <NodeMark role="access_point" x={0} y={0} />)}
                {mark('cloud',  t('network.role_cloud_any'), <NodeMark role="cloud"        x={0} y={0} />)}
                {mark('relay',  t('network.role_relay'),     ring(undefined))}
                {mark('silent', t('network.legend_not_answering'), ring('7 5'))}
            </span>
            <span className="row-inline gap-md wrap">
                {swatch('q3', { ...BAND[3], opacity: 0.6 }, t('mesh.quality_3'))}
                {swatch('q2', { ...BAND[2], opacity: 0.6 }, t('mesh.quality_2'))}
                {swatch('q1', { ...BAND[1], opacity: 0.6 }, t('mesh.quality_1'))}
                {swatch('q0', { ...BAND[0], opacity: 0.6 }, t('mesh.quality_0'))}
                {swatch('un', UNMEASURED, t('network.not_measured'))}
            </span>
        </div>
    );
}
