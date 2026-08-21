// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardNotificationPrefs.jsx
// ============================================================================
// Per-user notification preference matrix, rendered as a collapsible settings
// card (embedded in the User Settings page).
//
// Rows = event types, columns = channels. Each cell is a simple on/off toggle
// (opt-out: on unless explicitly turned off). Changes save immediately via
// NOTIFICATION_PREF_SET. Emergency alerts are never suppressed.
//
// Props:
//   open — whether the host settings page is visible (drives the data load)
//   send — WebSocket send function

import { useState, useEffect } from 'react';
import { COMMANDS, EVENT_TYPE, LIVE_EVENT_TYPES } from '../../../../shared/Shared.js';
import { useUser }             from '../../context/UserContext.js';
import CollapseCard            from '../_collapseCard.jsx';
import { useT }                from '../../context/I18nContext.jsx';

// ★ THE KEYS COME FROM shared/Shared.js, NOT FROM HERE. This list used to own
// them outright, which meant the server — which cannot import a .jsx — spelled
// its own set privately and drifted: it defaulted notifications to an 'alert'
// event_type that this matrix never offered, so those rows were governed by no
// switch on this screen at all. Only the LABELS are a presentation choice; which
// keys exist is a data contract, and it is declared once now.
//
// `live: false` marks an event type the server doesn't emit yet — the row shows
// disabled ("coming soon") so the toggle promises nothing it can't deliver. That
// too is a fact about the server (LIVE_EVENT_TYPES), not a styling decision.
const _LABELS = {
    [EVENT_TYPE.SYSTEM]:      { labelKey: 'notifprefs.system_label',      descKey: 'notifprefs.system_desc'      },
    [EVENT_TYPE.ROUTINE]:     { labelKey: 'notifprefs.routine_label',     descKey: 'notifprefs.routine_desc'     },
    [EVENT_TYPE.REMINDER]:    { labelKey: 'notifprefs.reminder_label',    descKey: 'notifprefs.reminder_desc'    },
    [EVENT_TYPE.MODE_CHANGE]: { labelKey: 'notifprefs.mode_change_label', descKey: 'notifprefs.mode_change_desc' },
};

const EVENT_TYPES = Object.values(EVENT_TYPE).map(key => ({
    key,
    ..._LABELS[key],
    live: LIVE_EVENT_TYPES.includes(key),
}));

const CHANNELS = [
    { key: 'email', labelKey: 'notifprefs.channel_email' },
];

function cellKey(event_type, channel_type) {
    return `${event_type}:${channel_type}`;
}

function defaultCell() {
    return { is_active: 1 };   // opt-out: on unless explicitly turned off
}

export default function NotificationPrefsCard({ open, send }) {
    const { user } = useUser();
    const { t } = useT();

    const [matrix,    setMatrix]    = useState({});
    const [saving,    setSaving]    = useState({});   // cellKey → true
    const [ticked,    setTicked]    = useState({});   // cellKey → true (brief success flash)
    const [loadError, setLoadError] = useState(null);

    useEffect(() => {
        if (!open || !user) return;
        setLoadError(null);
        send(COMMANDS.NOTIFICATION_PREF_LIST, { user_id: user.user_id })
            .then(result => {
                const m = {};
                for (const pref of (result.prefs || [])) {
                    m[cellKey(pref.event_type, pref.channel_type)] = { is_active: pref.is_active };
                }
                setMatrix(m);
            })
            .catch(e => setLoadError(e.message));
    }, [open, user]); // eslint-disable-line react-hooks/exhaustive-deps

    async function savePref(event_type, channel_type, patch) {
        const key  = cellKey(event_type, channel_type);
        const prev = matrix[key] ?? defaultCell();
        const next = { ...prev, ...patch };

        setMatrix(m => ({ ...m, [key]: next }));
        setSaving(s => ({ ...s, [key]: true }));

        try {
            await send(COMMANDS.NOTIFICATION_PREF_SET, {
                user_id:      user.user_id,
                event_type,
                channel_type,
                is_active:    next.is_active,
            });
            setTicked(t => ({ ...t, [key]: true }));
            setTimeout(() => setTicked(t => { const n = { ...t }; delete n[key]; return n; }), 1200);
        } catch {
            setMatrix(m => ({ ...m, [key]: prev }));
        } finally {
            setSaving(s => { const n = { ...s }; delete n[key]; return n; });
        }
    }

    return (
        <CollapseCard title={t('notifprefs.title')} persistKey="settings-prefs">
            {loadError && (
                <div className="drawer-item font-md text-danger">
                    {loadError}
                </div>
            )}

            {/* ── Column headers ──────────────────────────────── */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: `1fr repeat(${CHANNELS.length}, 100px)`,
                padding: 'var(--space-sm) var(--space-lg) var(--space-xs)',
                gap: 'var(--space-sm)',
            }}>
                <span />
                {CHANNELS.map(ch => (
                    <span key={ch.key} className="font-md dim fw-semibold text-center">
                        {t(ch.labelKey)}
                    </span>
                ))}
            </div>

            <div className="drawer-divider" />

            {/* ── Rows ────────────────────────────────────────── */}
            {EVENT_TYPES.map((evt, ei) => (
                <div key={evt.key}>
                    {ei > 0 && <div className="drawer-divider" />}
                    <div style={{
                        display: 'grid',
                        gridTemplateColumns: `1fr repeat(${CHANNELS.length}, 100px)`,
                        padding: 'var(--space-md) var(--space-lg)',
                        gap: 'var(--space-sm)',
                        alignItems: 'start',
                        // Dim event types the server can't notify on yet.
                        opacity: evt.live ? 1 : 0.5,
                    }}>
                        {/* Row label + description */}
                        <div className="col gap-xs min-w-0 pt-xs">
                            <span className="font-md">
                                {t(evt.labelKey)}
                                {!evt.live && <span className="font-sm dim"> · {t('notifprefs.coming_soon')}</span>}
                            </span>
                            <span className="font-sm dim">{t(evt.descKey)}</span>
                        </div>

                        {/* Cells */}
                        {CHANNELS.map(ch => {
                            const key  = cellKey(evt.key, ch.key);
                            const cell = matrix[key] ?? defaultCell();
                            const busy = !!saving[key];
                            const ok   = !!ticked[key];

                            return (
                                <div key={ch.key} className="col items-center gap-sm">
                                    {/* Active toggle — disabled for not-yet-live event types */}
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 0 }}>
                                        <span className="toggle-switch">
                                            <input
                                                type="checkbox"
                                                checked={!!cell.is_active}
                                                disabled={busy || !evt.live}
                                                onChange={e => savePref(evt.key, ch.key, { is_active: e.target.checked ? 1 : 0 })}
                                            />
                                            <span className="toggle-slider" />
                                        </span>
                                    </label>

                                    {/* Brief success tick */}
                                    {ok && (
                                        <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--primary-value)' }}>✓</span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            ))}

            <div className="drawer-divider" />
            <div className="font-md dim py-sm px-lg">
                Off = this kind of notification is suppressed on this channel.
                Emergency alerts are never suppressed.
            </div>
        </CollapseCard>
    );
}
