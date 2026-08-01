// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _subsystemStatusStrip.jsx
// ============================================================================
// The System Monitor, shown on the Server Config page and — per-user, opt-in —
// on Home. Two halves under one header:
//
//   • the ICON ROW — one icon per connectivity subsystem (Network, Database,
//     Bluetooth, Matter, Thread border router, YoLink), each with a corner
//     status pip. Display order is the server's: HealthMonitor.SUBSYSTEMS is the
//     ordered registry and we render what arrives, unsorted.
//   • the INVENTORY — expandable counts of what is offline and what the user has
//     switched off, each row linking to the record's own page.
//
// The whole is the "System Monitor"; the individual items in the icon row are
// still subsystems, which is why only the monitor was renamed and the states
// (situation.subsystem.*) were not — those keys are a persisted data contract.
//
// Identity vs state are split across two channels so neither depends on the
// other:
//   • the ICON says WHICH subsystem (brand logo for Matter/YoLink/Thread, a
//     monochrome glyph for the rest) — never recolored by state, so brand marks
//     stay intact.
//   • the PIP says its STATE — a fixed color PLUS a distinct glyph (✓/✕/!/–).
//
// Accessibility: the owner is red/green color impaired, so state is never
// carried by hue alone — the pip's glyph disambiguates Degraded (amber !) from
// Down (red ✕), the pair color vision can't separate. The pip ring is the page
// background, so each disc reads as a cutout over its icon on either theme.
//
// Data source: SYSTEM_STATUS → { subsystems: [{ key, state }] }, computed by the
// server-side HealthMonitor (single source of truth — the same debounce that
// fires offline alerts). We poll while the page is open; states change on a
// ~30s server cadence, so a light client poll is plenty live.
//
// Deep links: the subsystems that have somewhere to go (Bluetooth, Matter,
// Thread, YoLink) are tappable and call onOpenSubsystem(key). The strip only
// says WHICH subsystem was tapped — where that lands is the host page's call,
// since Server Config configures Bluetooth itself but pushes the rest.
//
// Props:
//   open            — whether the parent page is visible (gates polling)
//   send            — WebSocket send function
//   onOpenSubsystem — (key) => void; omit to render the icons inert
//   subsystems      — optional pre-fetched rows. Home already polls SYSTEM_STATUS
//                     to fold infrastructure into its severity rollup (a dead
//                     border router must not leave the home badge reading
//                     nominal), so it hands the result down rather than making
//                     this component poll for the same thing a second time.
//                     Omitted elsewhere (Server Config), where we self-poll.
//   inventory       — { disabled, offline } from the same response, handed down
//                     for the same reason. Omitted where we self-poll.
//   onOpenCid       — (cid) => void; the app's navigateToCid. Every inventory row
//                     links to its record's OWNER page (a switched-off routine
//                     step opens the routine), so no sub-row needs its own page.

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useT }     from '../context/I18nContext.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';
import {
    ProtoBadge, ThreadBadge, WifiIcon,
    BluetoothIcon, DatabaseIcon, NetworkIcon,
    ICON_SIZE_LG,
} from '../utils/Icons.jsx';

const POLL_MS = 12000;

// Fixed, theme-independent palette + redundant glyph per state, from the shared
// --status-* tokens in index.css (same hues as the Thread badge). Colors are the
// owner's locked scheme: Sage green=Up, Red=Down, Amber=Degraded, Dark gray=Not
// configured. The ✓/✕ glyphs carry Up/Down redundantly so the green pip never
// depends on hue (owner is red/green color impaired). `ink` is the glyph color
// drawn on the colored pip.
const STATES = {
    up:             { color: 'var(--status-up)',       ink: 'var(--status-ink-dark)', glyph: '✓' },
    down:           { color: 'var(--status-down)',     ink: 'var(--text-on-accent)',  glyph: '✕' },
    degraded:       { color: 'var(--status-degraded)', ink: 'var(--status-ink-dark)', glyph: '!' },
    not_configured: { color: 'var(--status-off)',      ink: 'var(--status-ink-mut)',  glyph: '–' },
};

// Subsystem icons render at the large token — all glyphs now, sized by the
// size prop off the shared ICON_SIZE_LG constant.
const ICON_PX = ICON_SIZE_LG;

// Subsystem identity icon. Every one is a line-art glyph sized to the large
// token and coloured through currentColor (--icon-color), so the protocol badges
// sit uniformly beside the generic ones.
//
// Network is the one subsystem whose icon depends on live detail. The probe is a
// gateway ping, which passes over either medium, so a fixed icon would imply a
// link type nobody verified. On WiFi it shows the actual signal — reusing the
// same banded WifiIcon the device rows use, so one RSSI scale covers the app —
// and on wired (or when the medium/RSSI can't be read) it falls back to the
// neutral network glyph. Its title is suppressed because the row labels itself.
function SubsystemIcon({ subKey, detail }) {
    switch (subKey) {
        case 'network':
            return detail?.link === 'wifi' && detail.rssi != null
                ? <WifiIcon rssi={detail.rssi} size={ICON_PX} title={null} />
                : <NetworkIcon size={ICON_PX} />;
        case 'database':      return <DatabaseIcon  size={ICON_PX} />;
        case 'bluetooth':     return <BluetoothIcon size={ICON_PX} />;
        case 'matter':        return <ProtoBadge protocol="Matter" size={ICON_PX} />;
        case 'border_router': return <ThreadBadge isThread size={ICON_PX} />;
        case 'yolink':        return <ProtoBadge protocol="YoLink" size={ICON_PX} />;
        default:              return null;
    }
}

export default function SubsystemStatusStrip({
    open, send, onOpenSubsystem, subsystems: provided = null,
    inventory: providedInventory = null, onOpenCid = null,
}) {
    const { t } = useT();
    // Severity comes from the SHARED resolver, given the importance the server
    // shipped — never stamped server-side — so an offline device reads the same
    // level in this list as on its own card.
    const { forDevice: severityOfDevice } = useSeverity();
    const [fetched, setFetched] = useState(null); // null = not loaded yet
    const [fetchedInv, setFetchedInv] = useState(null);
    const subsystems = provided ?? fetched;
    const inventory  = providedInventory ?? fetchedInv;

    // Which inventory group is expanded, and the rows fetched for it. One at a
    // time: the detail is a per-group request, and keeping several open would
    // mean holding several responses that each go stale on their own.
    const [expanded, setExpanded] = useState(null);   // "function:level" | "offline"
    const [detail,   setDetail]   = useState([]);

    // Alive flag so a late poll response after unmount/close can't setState.
    const aliveRef = useRef(false);

    useEffect(() => {
        if (!open || provided) return;   // caller supplied the rows — don't double-poll
        aliveRef.current = true;

        const fetchStatus = () => {
            send(COMMANDS.SYSTEM_STATUS)
                .then(res => {
                    if (!aliveRef.current) return;
                    setFetched(res.subsystems || []);
                    // Counts ride the same response the pips do — one poll, two
                    // readings of system health.
                    setFetchedInv({ disabled: res.disabled || [], offline: res.offline || null });
                })
                .catch(() => { /* keep last-known states on a transient failure */ });
        };

        fetchStatus();
        const id = setInterval(fetchStatus, POLL_MS);
        return () => { aliveRef.current = false; clearInterval(id); };
    }, [open, send, provided]);

    // Collapse the expanded group when the strip closes, so re-opening the page
    // doesn't show a list fetched from a state the system has since left.
    useEffect(() => { if (!open) { setExpanded(null); setDetail([]); } }, [open]);

    // Expand a group: fetch its rows on demand. Deliberately NOT part of the
    // 12s poll — a list of every switched-off record has no business on that
    // loop, and it only matters while somebody is looking at it.
    async function toggleGroup(key, fn, level) {
        if (expanded === key) { setExpanded(null); setDetail([]); return; }
        setExpanded(key);
        setDetail([]);
        if (key === 'offline') return;   // rows come from the devices list
        try {
            const res = await send(COMMANDS.SYSTEM_DISABLED_LIST, { function: fn, level });
            setDetail(res.items || []);
        } catch { setDetail([]); }
    }

    // Screen-reader name per subsystem key, and whether it deep-links. Matter/
    // YoLink are brand names (not translated); the rest use i18n. Network and
    // Database have no settings page of their own, so they stay inert.
    const META = {
        network:       { name: t('serverconfig.sub_network')             },
        database:      { name: t('serverconfig.sub_database')            },
        bluetooth:     { name: 'Bluetooth',                  link: true },
        matter:        { name: 'Matter',                     link: true },
        border_router: { name: t('serverconfig.sub_thread'), link: true },
        yolink:        { name: 'YoLink',                     link: true },
    };

    // Network names the medium it actually measured, and its strength on WiFi,
    // so the label answers "what is this checking?" rather than leaving it to
    // the icon. Everything else is a fixed name. Falls back to the generic
    // "Network" until the first probe reports, or if the medium is unreadable.
    const nameOf = (key, detail) => {
        if (key !== 'network') return META[key]?.name ?? key;
        if (detail?.link === 'wired') return t('serverconfig.sub_wired');
        if (detail?.link === 'wifi') {
            const wifi = t('serverconfig.sub_wifi');
            return detail.rssi == null ? wifi : `${wifi} ${detail.rssi} dBm`;
        }
        return META.network.name;
    };

    return (
        <>
            {/* Section header — same treatment as the page's other headers. */}
            <div className="grid-section-header font-lg">
                {t('serverconfig.subsystems_title')}
            </div>

            {/* Icons placed directly on the page (no card), like the mode buttons. */}
            <div className="subsystem-icons" aria-label={t('serverconfig.subsystems_title')}>
                {subsystems === null && (
                    <span className="dim font-sm">{t('common.loading')}</span>
                )}

                {subsystems?.map(({ key, state, detail }) => {
                    const meta = META[key] ?? { name: key };
                    const name = nameOf(key, detail);
                    const s    = STATES[state] ?? STATES.not_configured;
                    const clickable = !!meta.link && typeof onOpenSubsystem === 'function';
                    const openIt = () => onOpenSubsystem(key);
                    return (
                        <span
                            key={key}
                            role={clickable ? 'button' : undefined}
                            tabIndex={clickable ? 0 : undefined}
                            onClick={clickable ? openIt : undefined}
                            onKeyDown={clickable ? (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openIt(); } }) : undefined}
                            aria-label={`${name}: ${t(`serverconfig.state_${state}`)}`}
                            title={`${name} — ${t(`serverconfig.state_${state}`)}`}
                            style={{
                                position: 'relative',
                                display: 'inline-flex',
                                width: ICON_PX + 4, height: ICON_PX + 4,
                                alignItems: 'center', justifyContent: 'center',
                                cursor: clickable ? 'pointer' : 'default',
                            }}
                        >
                            <SubsystemIcon subKey={key} detail={detail} />
                            <span
                                aria-hidden="true"
                                className="status-pip"
                                // Geometry lives in .status-pip (shared with the
                                // Thread repeater badge); only the per-state
                                // colours are set here. The ring defaults to the
                                // page background, so the pip reads as a cutout
                                // over the icon on any theme.
                                style={{ '--pip-bg': s.color, color: s.ink }}
                            >
                                {s.glyph}
                            </span>
                        </span>
                    );
                })}
            </div>

            {/* ── Inventory ──────────────────────────────────────────────────
                What is dark, and what the user switched off — the two standing
                facts about this system that no other screen keeps.

                The offline row is UNFILTERED by acknowledgement on purpose. Home's
                Current Issues is the alarm and goes quiet when acked; this is the
                inventory and stays until the device actually returns. Ack-filter it
                and it becomes a second ack. The acked SUBSET is shown instead, so a
                benign device that is always dark can't train the eye to skip a
                never-zero count.

                Both rows disappear entirely at zero: an inventory of nothing is
                noise, and their absence is itself the good news. */}
            {inventory && (
                <div className="monitor-inventory">
                    {inventory.offline?.count > 0 && (
                        <InventoryGroup
                            // Two counts on ONE line — "Devices offline 3 : Ack'd 1"
                            // — rather than a count plus a note underneath. The
                            // acked figure is a reading of the same number, not a
                            // remark about it, so it belongs beside it.
                            parts={[
                                { label: t('monitor.offline_devices'), count: inventory.offline.count },
                                { label: t('monitor.offline_ackd'),    count: inventory.offline.acked ?? 0 },
                            ]}
                            expanded={expanded === 'offline'}
                            onToggle={() => toggleGroup('offline')}
                            // Names come from the server (cidName), because a node
                            // cid is depth 3 and the client's deviceFromCid only
                            // resolves from depth 4 up — every client-side attempt
                            // printed the raw cid. A cid must never reach the
                            // screen as a name.
                            //
                            // `severity` is resolved through the shared resolver from
                            // the importance the server shipped, so a device reads the
                            // same level here as on its own card.
                            rows={(inventory.offline.items || []).map(it => ({
                                id: it.cid, owner: it.cid, label: it.name,
                                severity: severityOfDevice({ status: 2, importance: it.importance }).level,
                            }))}
                            onOpenCid={onOpenCid}
                            t={t}
                        />
                    )}

                    {(inventory.disabled || []).map(({ function: fn, level, count }) => {
                        const key = `${fn}:${level}`;
                        return (
                            <InventoryGroup
                                key={key}
                                // Function and level are named in the PRODUCT's
                                // words — "Watch → When", not `watch_source` —
                                // because whoever reads this list is the person
                                // who has to go and find the thing.
                                parts={[{ label: `${t(`monitor.fn_${fn}`)} · ${t(`monitor.lvl_${level}`)}`, count }]}
                                expanded={expanded === key}
                                onToggle={() => toggleGroup(key, fn, level)}
                                rows={detail}
                                onOpenCid={onOpenCid}
                                t={t}
                            />
                        );
                    })}
                </div>
            )}
        </>
    );
}

// One inventory group: a count line that expands into its rows, each row a link
// to the record's OWNER page. Sub-rows have no page of their own — a switched-off
// routine step lives in the routine editor — so the link target is always the
// owner cid, which is why nothing here needed a cid of its own.
// `parts` is a list of { label, count } rendered inline, each number in the same
// .count-badge pip the location cards use for their device counts — one visual
// grammar for "how many are in here" across the app. Most groups pass one part;
// the offline row passes two ("Devices offline 3 : Ack'd 1").
function InventoryGroup({ parts, expanded, onToggle, rows, onOpenCid, t }) {
    return (
        <div className="monitor-inventory-group">
            <button
                type="button"
                className="monitor-inventory-row"
                aria-expanded={expanded}
                onClick={onToggle}
            >
                <span className="monitor-inventory-caret" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                <span className="grow row-inline gap-xs">
                    {parts.map((part, i) => (
                        <span key={part.label} className="row-inline gap-xs">
                            {i > 0 && <span className="dim monitor-inventory-sep">:</span>}
                            <span>{part.label}</span>
                            <span className="count-badge">{part.count}</span>
                        </span>
                    ))}
                </span>
            </button>

            {expanded && (
                <div className="monitor-inventory-detail">
                    {rows.length === 0 && (
                        <span className="dim font-sm">{t('common.loading')}</span>
                    )}
                    {rows.map((row, i) => (
                        <button
                            key={`${row.id}-${i}`}
                            type="button"
                            className="monitor-inventory-item"
                            // Level 0 is "Ignore", whose pip token is literally
                            // `transparent` — setting it here would paint the name
                            // invisible. Absent attribute = the ordinary link
                            // colour, which is what "no level applies" should look
                            // like anyway.
                            data-severity={row.severity ? row.severity : undefined}
                            onClick={onOpenCid ? () => onOpenCid(row.owner) : undefined}
                            disabled={!onOpenCid}
                        >
                            {row.label || row.owner}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
