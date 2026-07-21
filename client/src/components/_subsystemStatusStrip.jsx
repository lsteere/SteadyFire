// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _subsystemStatusStrip.jsx
// ============================================================================
// Live health monitor on the Home page. Renders a "Subsystem Monitor" section
// header (matching the page's other headers) followed by one icon per
// connectivity subsystem (Matter, YoLink, Thread border router, Bluetooth,
// Network, Database) placed directly on the page — like the mode buttons — each
// with a small corner status pip.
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
// Props:
//   open         — whether the parent page is visible (gates polling)
//   send         — WebSocket send function
//   onOpenMatter — deep-link for the Matter icon
//   onOpenYoLink — deep-link for the YoLink icon

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useT }     from '../context/I18nContext.jsx';
import {
    ProtoBadge, ThreadBadge,
    BluetoothIcon, DatabaseIcon, NetworkIcon,
    ICON_SIZE_LG, ICON_SIZE_SM,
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
// Status pip = a corner badge, the canonical use of the small token.
const PIP_PX  = ICON_SIZE_SM;

// Subsystem identity icon. Every one is now a line-art glyph sized to the large
// token and coloured through currentColor (--icon-color), so the protocol badges
// sit uniformly beside the generic ones.
function SubsystemIcon({ subKey }) {
    switch (subKey) {
        case 'network':       return <NetworkIcon   size={ICON_PX} />;
        case 'database':      return <DatabaseIcon  size={ICON_PX} />;
        case 'bluetooth':     return <BluetoothIcon size={ICON_PX} />;
        case 'matter':        return <ProtoBadge protocol="Matter" size={ICON_PX} />;
        case 'border_router': return <ThreadBadge isThread size={ICON_PX} />;
        case 'yolink':        return <ProtoBadge protocol="YoLink" size={ICON_PX} />;
        default:              return null;
    }
}

export default function SubsystemStatusStrip({ open, send, onOpenMatter, onOpenYoLink }) {
    const { t } = useT();
    const [subsystems, setSubsystems] = useState(null); // null = not loaded yet

    // Alive flag so a late poll response after unmount/close can't setState.
    const aliveRef = useRef(false);

    useEffect(() => {
        if (!open) return;
        aliveRef.current = true;

        const fetchStatus = () => {
            send(COMMANDS.SYSTEM_STATUS)
                .then(res => { if (aliveRef.current) setSubsystems(res.subsystems || []); })
                .catch(() => { /* keep last-known states on a transient failure */ });
        };

        fetchStatus();
        const id = setInterval(fetchStatus, POLL_MS);
        return () => { aliveRef.current = false; clearInterval(id); };
    }, [open, send]);

    // Screen-reader name + optional deep-link per subsystem key. Matter/YoLink
    // are brand names (not translated); the rest use i18n.
    const META = {
        network:       { name: t('serverconfig.sub_network')                        },
        database:      { name: t('serverconfig.sub_database')                        },
        bluetooth:     { name: 'Bluetooth'                                          },
        matter:        { name: 'Matter',                      onClick: onOpenMatter },
        border_router: { name: t('serverconfig.sub_thread')                         },
        yolink:        { name: 'YoLink',                       onClick: onOpenYoLink },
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

                {subsystems?.map(({ key, state }) => {
                    const meta = META[key] ?? { name: key };
                    const s    = STATES[state] ?? STATES.not_configured;
                    const clickable = typeof meta.onClick === 'function';
                    return (
                        <span
                            key={key}
                            role={clickable ? 'button' : undefined}
                            tabIndex={clickable ? 0 : undefined}
                            onClick={clickable ? meta.onClick : undefined}
                            onKeyDown={clickable ? (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); meta.onClick(); } }) : undefined}
                            aria-label={`${meta.name}: ${t(`serverconfig.state_${state}`)}`}
                            title={`${meta.name} — ${t(`serverconfig.state_${state}`)}`}
                            style={{
                                position: 'relative',
                                display: 'inline-flex',
                                width: ICON_PX + 4, height: ICON_PX + 4,
                                alignItems: 'center', justifyContent: 'center',
                                cursor: clickable ? 'pointer' : 'default',
                            }}
                        >
                            <SubsystemIcon subKey={key} />
                            <span
                                aria-hidden="true"
                                style={{
                                    position: 'absolute', right: -5, bottom: -5,
                                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                    width: PIP_PX, height: PIP_PX, borderRadius: 'var(--radius-round)',
                                    background: s.color, color: s.ink,
                                    // Ring matches the page background so the pip
                                    // reads as a cutout over the icon on any theme.
                                    border: '2px solid var(--bg)',
                                    fontSize: 'var(--font-size-xs)', fontWeight: 'var(--font-weight-bold)', lineHeight: 1,
                                }}
                            >
                                {s.glyph}
                            </span>
                        </span>
                    );
                })}
            </div>
        </>
    );
}
