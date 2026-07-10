// ============================================================================
// _subsystemStatusStrip.jsx
// ============================================================================
// Live health strip pinned to the top of the Server Config page. Shows one icon
// per connectivity subsystem (Matter, YoLink, Thread border router, Bluetooth,
// Network, Database) with a small corner status pip.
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
// Down (red ✕), the pair color vision can't separate. The strip also sits on a
// fixed black panel that ignores the light/dark theme so the white "Up" pip is
// always visible.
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

// Fixed, theme-independent palette + redundant glyph per state. Colors are the
// owner's locked scheme: White=Up, Red=Down, Amber=Degraded, Dark gray=Not
// configured. `ink` is the glyph color drawn on the colored pip.
const STATES = {
    up:             { color: '#ffffff', ink: '#101316', glyph: '✓' },
    down:           { color: '#e5484d', ink: '#ffffff', glyph: '✕' },
    degraded:       { color: '#f5a524', ink: '#101316', glyph: '!' },
    not_configured: { color: '#5a6169', ink: '#cfd3d6', glyph: '–' },
};

// Subsystem icons render at the large token; the brand-logo <img>s are sized to
// the matching --icon-size-lg CSS var, so JS and CSS stay on one value.
const ICON_PX = ICON_SIZE_LG;
// Status pip = a corner badge, the canonical use of the small token.
const PIP_PX  = ICON_SIZE_SM;

// Subsystem identity icon. Brand logos render as <img> (multicolor, not
// tintable); the generic ones are monochrome glyphs that inherit the strip's
// near-white text color via currentColor.
function SubsystemIcon({ subKey }) {
    switch (subKey) {
        case 'matter':        return <ProtoBadge protocol="Matter" className="subsystem-icon-img" />;
        case 'yolink':        return <ProtoBadge protocol="YoLink" className="subsystem-icon-img" />;
        case 'border_router': return <ThreadBadge isThread className="subsystem-icon-img" />;
        case 'bluetooth':     return <BluetoothIcon size={ICON_PX} />;
        case 'network':       return <NetworkIcon   size={ICON_PX} />;
        case 'database':      return <DatabaseIcon  size={ICON_PX} />;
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
        matter:        { name: 'Matter',                      onClick: onOpenMatter },
        yolink:        { name: 'YoLink',                       onClick: onOpenYoLink },
        border_router: { name: t('serverconfig.sub_thread')                         },
        bluetooth:     { name: 'Bluetooth'                                          },
        network:       { name: t('serverconfig.sub_network')                        },
        database:      { name: t('serverconfig.sub_database')                        },
    };

    return (
        <section
            className="subsystem-strip"
            aria-label={t('serverconfig.subsystems_title')}
            style={{
                background: '#101316',
                color: '#eceef0',
                borderRadius: 10,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
            }}
        >
            {/* font-lg matches the page's card headers (1rem/600); the color is
                explicit because the fixed black panel can't use the theme-coupled
                .dim / font-lg color vars (they go dark-on-black in light theme). */}
            <span className="font-lg" style={{ color: '#9aa0a6' }}>
                {t('serverconfig.subsystems_title')}
            </span>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px 20px' }}>
                {subsystems === null && (
                    <span style={{ fontSize: '0.85rem', color: '#9aa0a6' }}>{t('common.loading')}</span>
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
                                    width: PIP_PX, height: PIP_PX, borderRadius: '50%',
                                    background: s.color, color: s.ink,
                                    border: '2px solid #101316',
                                    fontSize: '0.66rem', fontWeight: 700, lineHeight: 1,
                                }}
                            >
                                {s.glyph}
                            </span>
                        </span>
                    );
                })}
            </div>
        </section>
    );
}
