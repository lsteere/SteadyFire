// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageNetwork.jsx — the network map, a page of its own
// ============================================================================
// Opened from the System Monitor's Network card (cards/cardNetwork.jsx): a map
// wants the whole screen, and a card in a column of the grid could not give it
// one (user decision). Every device, placed under what it reaches this server
// through: the Thread
// mesh, the Wi-Fi access point, a bridge, or a hub by way of a vendor's cloud
// (the server's NetworkMap.js). A filter narrows it to chosen connections.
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
// ★ A BORDER ROUTER WEARS THE RADIO TOWER, wherever it runs. When that is this
// server, the server's own mark wears it and there is no second node: they are
// one machine (user decision).
//
// ★ ONE LINE PER DEVICE: ITS PATH HOME. Repeaters all hear each other, and a
// line for every pair made a web (user decision). Devices on the mesh that are
// not ours are one mark per repeater with their number in it, on the line of
// the weakest of them.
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
import { useT } from '../context/I18nContext.jsx';
import { formatTime } from '../utils/display.js';
import { loadFilters, saveFilters, loadString, saveString } from '../utils/localPrefs.js';
import { rssiQuality, getGenericServiceIcon, IncreaseIcon, DecreaseIcon, VendorCloudIcon, BorderRouterIcon, RouterIcon } from '../utils/Icons.jsx';
import { useServiceImage } from '../parts/deviceComponents.jsx';
import Sheet, { CLEAR_FILTERS_VALUE, clearFiltersOption } from '../parts/sheet.jsx';
import FilterButton from '../parts/buttonFilter.jsx';
import Page from '../parts/page.jsx';
import { NetworkHelp } from '../cards/cardNetwork.jsx';
import { layoutNetwork, visibleNetwork } from '../parts/networkLayout.js';

// localStorage: this person's filter and zoom (see utils/localPrefs.js). Per
// browser, so a phone and a desktop each keep their own zoom.
const FILTERS_KEY = 'network-map-filters';
const ZOOM_KEY    = 'network-map-zoom';

// A device picture's side, in viewBox units.
const IMAGE = 40;

// The cloud glyph's box, in viewBox units. The artwork fills about 20 × 14 of
// the glyph's 24-unit square, so this draws a cloud about 47 wide — the oval's
// size it replaced. Its stroke is given in the glyph's own units.
const CLOUD = 56;
const GLYPH_UNITS = 24;

// The router glyph's box, in viewBox units.
const ROUTER = 48;

// One unit of the map's viewBox, in CSS pixels, before anyone zooms. Not
// fitted, so a big house gives a bigger map to scroll and its names stay
// readable; Fit is a button, for the person who wants the whole house at once.
// Each − / + multiplies by ZOOM_STEP. The floor is whichever is smaller of
// ZOOM_MIN and the fitted scale, so Fit is always reachable by −.
const SCALE     = 0.8;
const ZOOM_STEP = 1.25;
const ZOOM_MIN  = 0.3;
const ZOOM_MAX  = 2;
const loadZoom = () => {
    const z = Number(loadString(ZOOM_KEY, ''));
    return z > 0 ? Math.min(z, ZOOM_MAX) : SCALE;
};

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

export default function NetworkPage({ open, send, devices = null, onClose, onOpenCid }) {
    const { t } = useT();
    const [result, setResult] = useState(null);   // { nodes, links, mesh_captured_at, errors, no_radio }
    const [busy,   setBusy]   = useState(false);
    const [error,  setError]  = useState(null);
    // Connections only — a protocol filter saved before it was retired is
    // dropped rather than left filtering from a section no one can see.
    const [filters, setFilters] = useState(() => loadFilters(FILTERS_KEY).filter(f => f.startsWith('c:')));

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
        <Page
            open={open}
            title={t('network.title')}
            onClose={onClose}
            needsServer
            actions={<NetworkHelp t={t} />}
        >
            <main className="col gap-sm p-md">
                {error && <div className="text-warning font-sm">{error}</div>}
                {(result?.errors ?? []).map(E => (
                    <div key={E.protocol} className="text-warning font-sm">
                        {t('network.mesh_unreadable', { protocol: E.protocol, error: E.error })}
                    </div>
                ))}
                {(result?.no_radio ?? []).map(M => (
                    <div key={M.protocol} className="dim font-sm">
                        {t('network.mesh_no_radio', { technology: M.technology })}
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
                </div>
            </main>
        </Page>
    );
}

// The filters, the map, its key, and the measured links in words.
function NetworkView({ Network, filters, onSelectFilter, devices, onOpenCid, t }) {
    const { settings } = useUser();
    const [filterOpen, setFilterOpen] = useState(false);
    const connectionLabel = c => (c ? t(`matter.connection_${c}`) : t('network.connection_unknown'));

    // Offered for what this server actually has.
    const Devices_ = Network.nodes.filter(N => !N.infra);
    const connections = [...new Set(Devices_.map(N => N.connection))]
        .sort((a, b) => CONNECTION_ORDER.indexOf(a) - CONNECTION_ORDER.indexOf(b));
    const filterOptions = [
        ...clearFiltersOption(filters.length > 0),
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
        if (N.missing_network)         return t('mesh.border_router_not_found', { network: N.missing_network });
        return N.name ?? t(`mesh.unknown_${N.role}`, { count: N.count ?? 1 });
    };
    // The list under the map names a border router by its mesh too: the map's
    // label stays short to fit under its mark, but a list line has to say
    // WHICH border router once a house has more than one.
    const fullNameOf = id => {
        const N = byId.get(id);
        if (N?.count) return t('mesh.unknown_count', { count: N.count });
        return N?.role === 'border_router' && N.detail ? `${nameOf(id)} · ${N.detail}` : nameOf(id);
    };

    const borderRouterText = BR => (BR.network
        ? t('network.border_router_for', { network: BR.network })
        : t('mesh.unknown_border_router'));

    const { positions, box } = layoutNetwork({
        devices: Shown.nodes.map(N => ({ ...N, name: nameOf(N.id) })),
        links:   Shown.links,
    });

    const scrollRef = useRef(null);
    const [scale, setScale] = useState(loadZoom);
    const fitScale = () => {
        const el = scrollRef.current;
        return el ? Math.min(el.clientWidth / box.width, ZOOM_MAX) : SCALE;
    };
    const minScale = () => Math.min(ZOOM_MIN, fitScale());
    function zoomTo(next) {
        const z = Math.min(Math.max(next, minScale()), ZOOM_MAX);
        setScale(z);
        saveString(ZOOM_KEY, String(z));
    }

    // A map wider than the screen opens with the server in view, not its left
    // edge — the server is what every line leads back to. A zoom on its own
    // keeps whatever is in the middle of the view in the middle; the map grows
    // downward from its top (the page's own scroll is left alone).
    const shownRef = useRef(null);   // { x, width, scale } last laid out
    useLayoutEffect(() => {
        const el = scrollRef.current;
        const was = shownRef.current;
        shownRef.current = { x: box.x, width: box.width, scale };
        if (!el) return;
        if (was && was.x === box.x && was.width === box.width) {
            const centre = (el.scrollLeft + el.clientWidth / 2) / (box.width * was.scale);
            el.scrollLeft = centre * box.width * scale - el.clientWidth / 2;
        } else {
            el.scrollLeft = -box.x * scale - el.clientWidth / 2;
        }
    }, [box.x, box.width, scale]);

    // Weakest first: the list exists to answer "which link is the problem".
    const Measured_ = Shown.links.filter(L => L.measured)
        .sort((a, b) => (qualityOf(a) ?? -1) - (qualityOf(b) ?? -1) || (a.rssi ?? 1) - (b.rssi ?? 1));
    const offline = Shown.nodes.filter(N => !N.infra && !N.online).length;

    return (
        <div className="col gap-sm pt-sm">
            <div className="row gap-md wrap">
                <FilterButton count={filters.length} className={`drawer-toggle${filters.length > 0 ? ' active' : ''}`}
                              onClick={() => setFilterOpen(true)} />
                <button className="drawer-toggle" title={t('network.zoom_out')} aria-label={t('network.zoom_out')}
                        disabled={scale <= minScale() + 0.001} onClick={() => zoomTo(scale / ZOOM_STEP)}>
                    <DecreaseIcon />
                </button>
                <button className="drawer-toggle" title={t('network.zoom_in')} aria-label={t('network.zoom_in')}
                        disabled={scale >= ZOOM_MAX - 0.001} onClick={() => zoomTo(scale * ZOOM_STEP)}>
                    <IncreaseIcon />
                </button>
                <button className="drawer-toggle" title={t('network.zoom_fit_hint')}
                        onClick={() => zoomTo(fitScale())}>
                    {t('network.zoom_fit')}
                </button>
                {Network.mesh_captured_at && (
                    <span className="dim font-sm ml-auto">
                        {t('network.mesh_mapped_at', { when: formatTime(Network.mesh_captured_at, settings) })}
                    </span>
                )}
            </div>
            <Sheet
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
                     style={{ width: `${Math.round(box.width * scale)}px`, maxWidth: 'none', display: 'block', margin: '0 auto', color: 'var(--text)' }}>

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
                            N.count ? fullNameOf(N.id) : name,
                            N.connection && !N.infra ? connectionLabel(N.connection) : null,
                            N.detail,
                            N.role === 'server' && N.border_router ? borderRouterText(N.border_router) : null,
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
                                <NodeMark role={N.role} silent={N.online === false} x={P.x} y={P.y} count={N.count}
                                          borderRouter={!!N.border_router}
                                          svc={serviceOf.get(N.id) ?? null} />
                                <text x={P.x} y={P.y + 38} fontSize="15" textAnchor="middle"
                                      fill="currentColor" stroke="var(--bg)" strokeWidth="5" paintOrder="stroke">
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
                        <span className="font-sm">{`${fullNameOf(L.from)} ↔ ${fullNameOf(L.to)}`}</span>
                        <span className="dim font-sm">
                            {L.rssi == null
                                ? t('mesh.no_reading')
                                : t(byId.get(L.to)?.count > 1 ? 'mesh.link_line_weakest' : 'mesh.link_line', { rssi: L.rssi, quality: t(`mesh.quality_${qualityOf(L) ?? 'none'}`) })}
                        </span>
                        {L.readings.length > 1 && (
                            <span className="dim font-sm">
                                {L.readings.map(R => t('mesh.hears', { name: fullNameOf(R.heard_by), rssi: R.average_rssi })).join(' · ')}
                            </span>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}

// A node's mark. Equipment is a shape; a device wears its card's picture, or
// the generic device picture when its type has none; a radio on the mesh that
// is no service of ours is a dot. A plain ring is something that carries other
// devices; a dashed one is not answering. Never hue.
const RELAYS = new Set(['router', 'hub', 'bridge']);
function NodeMark({ role, silent, x, y, svc = null, count = null, borderRouter = false }) {
    const outline = {
        style: { fill: 'var(--accent)', stroke: 'var(--accent)' },
        strokeWidth: 3,
        strokeDasharray: silent ? '4 3' : undefined,
    };
    if (role === 'server') {
        return (
            <>
                <rect x={x - 20} y={y - 20} width="40" height="40" rx="7" {...outline} />
                {borderRouter && <Tower x={x} y={y} size={28} />}
            </>
        );
    }
    if (role === 'cloud') {
        const per = GLYPH_UNITS / CLOUD;
        return (
            <VendorCloudIcon x={x - CLOUD / 2} y={y - CLOUD / 2} size={CLOUD}
                             style={{ fill: 'var(--map-cloud)', stroke: 'var(--accent)' }}
                             strokeWidth={outline.strokeWidth * per}
                             strokeDasharray={silent ? `${4 * per} ${3 * per}` : undefined} />
        );
    }
    // The router and its Wi-Fi, on a disc of page colour like a device's picture.
    if (role === 'access_point') {
        return (
            <>
                <circle cx={x} cy={y} r={ROUTER / 2} style={{ fill: 'var(--bg)' }} />
                <RouterIcon x={x - ROUTER / 2} y={y - ROUTER / 2} size={ROUTER} style={{ stroke: 'var(--accent)' }} />
            </>
        );
    }
    if (role === 'border_router') {
        return (
            <>
                <rect x={x - 16} y={y - 16} width="32" height="32" rx="6" {...outline} />
                <Tower x={x} y={y} size={23} />
            </>
        );
    }

    // Devices that are not ours, as one: a dot with room for their number.
    if (count) {
        return (
            <>
                <circle cx={x} cy={y} r="16" style={outline.style} />
                <text x={x} y={y} fontSize="16" fontWeight="600" textAnchor="middle" dominantBaseline="central"
                      style={{ fill: 'var(--text-on-accent)' }}>{count}</text>
            </>
        );
    }

    // A dot gets the same ring a picture does, so being a relay never rests
    // on size alone.
    const relay = RELAYS.has(role);
    const dot = (
        <>
            <circle cx={x} cy={y} r="9" style={outline.style} strokeWidth={outline.strokeWidth} />
            <RoleRing x={x} y={y} r={15} relay={relay} silent={silent} />
        </>
    );
    return svc
        ? <DevicePicture svc={svc} x={x} y={y} relay={relay} silent={silent} />
        : dot;
}

// The ring round a device: plain for one that carries others, dashed for one
// not answering, none otherwise. One drawing for a picture and a dot alike.
function RoleRing({ x, y, r, relay, silent }) {
    if (!relay && !silent) return null;
    return (
        <circle cx={x} cy={y} r={r} fill="none" stroke="var(--accent)" strokeWidth="2.5"
                strokeDasharray={silent ? '5 4' : undefined} />
    );
}

// The device's cold picture, resolved exactly as its card resolves it — asked
// for as not-online, which is the one input pickImageState answers with 'cold'
// before reading any rule; the generic picture when its type has no artwork
// (unlike a card, the map has no reading to show in its place). A disc of page
// colour behind it keeps the lines from showing through the artwork.
function DevicePicture({ svc, x, y, relay, silent }) {
    const { src: own, onError } = useServiceImage(svc, false);
    const src = own ?? getGenericServiceIcon('cold');
    const r = IMAGE / 2;
    return (
        <>
            <circle cx={x} cy={y} r={r + 4} style={{ fill: 'var(--bg)' }} />
            <image href={src} x={x - r} y={y - r} width={IMAGE} height={IMAGE} onError={own ? onError : undefined} />
            <RoleRing x={x} y={y} r={r + 6} relay={relay} silent={silent} />
        </>
    );
}

// The mark of a border router, on the square it sits in.
function Tower({ x, y, size }) {
    return <BorderRouterIcon x={x - size / 2} y={y - size / 2} size={size} style={{ stroke: 'var(--text-on-accent)' }} />;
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
                {mark('router', t('network.role_access_point'), <NodeMark role="access_point" x={0} y={0} />)}
                {mark('br',     t('mesh.unknown_border_router'), <NodeMark role="border_router" x={0} y={0} />)}
                {mark('cloud',  t('network.role_cloud_any'), <NodeMark role="cloud"        x={0} y={0} />)}
                {mark('relay',  t('network.role_relay'),     ring(undefined))}
                {mark('unknown', t('mesh.unknown_end_device_plural'), <NodeMark role="end_device" count="#" x={0} y={0} />)}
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
