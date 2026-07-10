// ============================================================================
// _subsystemStatusStrip.jsx
// ============================================================================
// Live health strip pinned to the top of the Server Config page. Shows one chip
// per connectivity subsystem (Matter, YoLink, Thread border router, Network,
// Database) with an at-a-glance state.
//
// Accessibility: the owner is red/green color impaired, so state is NEVER
// carried by hue alone — each state pairs a fixed color with a distinct glyph
// (✓ / ✕ / ! / –) and an aria-label state word. The strip also sits on a fixed
// black panel that ignores the light/dark theme, so the white "Up" dot is always
// visible.
//
// Data source: SYSTEM_STATUS → { subsystems: [{ key, state }] }, computed by the
// server-side HealthMonitor (single source of truth — the same debounce that
// fires offline alerts). We poll while the page is open; the states change on a
// ~30s cadence server-side, so a light client poll is plenty live.
//
// Props:
//   open         — whether the parent page is visible (gates polling)
//   send         — WebSocket send function
//   onOpenMatter — deep-link for the Matter chip
//   onOpenYoLink — deep-link for the YoLink chip

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useT }     from '../context/I18nContext.jsx';

const POLL_MS = 12000;

// Fixed, theme-independent palette + redundant glyph per state. Colors are the
// owner's locked scheme: White=Up, Red=Down, Amber=Degraded, Dark gray=Not
// configured. `ink` is the glyph color drawn on the colored dot.
const STATES = {
    up:             { color: '#ffffff', ink: '#101316', glyph: '✓' },
    down:           { color: '#e5484d', ink: '#ffffff', glyph: '✕' },
    degraded:       { color: '#f5a524', ink: '#101316', glyph: '!' },
    not_configured: { color: '#5a6169', ink: '#cfd3d6', glyph: '–' },
};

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

    // Human label + optional deep-link per subsystem key. Matter/YoLink are brand
    // names (not translated); the rest use i18n.
    const META = {
        matter:        { label: 'Matter',                       onClick: onOpenMatter },
        yolink:        { label: 'YoLink',                       onClick: onOpenYoLink },
        border_router: { label: t('serverconfig.sub_thread')                          },
        bluetooth:     { label: 'Bluetooth'                                            },
        network:       { label: t('serverconfig.sub_network')                         },
        database:      { label: t('serverconfig.sub_database')                        },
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
            <span style={{ fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.04em',
                           textTransform: 'uppercase', color: '#9aa0a6' }}>
                {t('serverconfig.subsystems_title')}
            </span>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 14px' }}>
                {subsystems === null && (
                    <span style={{ fontSize: '0.85rem', color: '#9aa0a6' }}>{t('common.loading')}</span>
                )}

                {subsystems?.map(({ key, state }) => {
                    const meta = META[key] ?? { label: key };
                    const s    = STATES[state] ?? STATES.not_configured;
                    const clickable = typeof meta.onClick === 'function';
                    return (
                        <span
                            key={key}
                            role={clickable ? 'button' : undefined}
                            tabIndex={clickable ? 0 : undefined}
                            onClick={clickable ? meta.onClick : undefined}
                            onKeyDown={clickable ? (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); meta.onClick(); } }) : undefined}
                            aria-label={`${meta.label}: ${t(`serverconfig.state_${state}`)}`}
                            title={t(`serverconfig.state_${state}`)}
                            style={{
                                display: 'inline-flex', alignItems: 'center', gap: 7,
                                fontSize: '0.9rem',
                                cursor: clickable ? 'pointer' : 'default',
                            }}
                        >
                            <span
                                aria-hidden="true"
                                style={{
                                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                    width: 16, height: 16, borderRadius: '50%',
                                    background: s.color, color: s.ink,
                                    fontSize: '0.7rem', fontWeight: 800, lineHeight: 1, flexShrink: 0,
                                }}
                            >
                                {s.glyph}
                            </span>
                            <span>{meta.label}</span>
                            {clickable && <span aria-hidden="true" style={{ color: '#9aa0a6' }}>›</span>}
                        </span>
                    );
                })}
            </div>
        </section>
    );
}
