// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _activeTimerCard.jsx
// ============================================================================
// Shared "Active Timers" dashboard card. Renders active adhoc/override timers,
// hold-watch countdowns, and manual (toggle) holds as one list with cancel/
// release actions. Used on the home page (all devices) and on the service
// detail page (filtered to one device). The card is data-driven — callers pass
// the already-built (and optionally filtered) timer/hold lists.

import { useState, useEffect } from 'react';
import { useT } from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useUser } from '../context/UserContext.js';
import { formatElapsedSince } from '../utils/helpers.js';
import { parseId } from '../../../shared/cid.js';
import { COMMANDS, canRun } from '../../../shared/Shared.js';

// ── formatCountdown ─────────────────────────────────────────────────────────
// fire_at may be an epoch-ms number or an ISO/Date string.
export function formatCountdown(fire_at, t) {
    if (!fire_at) return '';
    const ms = (typeof fire_at === 'number' ? fire_at : new Date(fire_at).getTime()) - Date.now();
    if (ms <= 0) return t('home.firing');
    const totalSecs = Math.ceil(ms / 1000);
    const hrs  = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;
    if (hrs > 0)  return `${hrs}h ${mins}m`;
    if (mins > 0) return `${mins}m ${secs}s`;
    return `${secs}s`;
}

// ── buildHoldCountdowns ──────────────────────────────────────────────────────
// Flattens watches' active hold-source countdowns into a flat list. Each row
// names the routine(s) the watch will run, not the watch itself.
export function buildHoldCountdowns(watches, routines) {
    const routineNameByCid = new Map((routines || []).map(r => [r.routine_cid, r.name]));
    const out = [];
    for (const tg of (watches || [])) {
        // Any watch with running hold-source countdowns contributes; a watch
        // without active_holds simply adds nothing (no type check needed).
        const routineNames = (tg.routine_cids || [])
            .map(rc => routineNameByCid.get(rc))
            .filter(Boolean)
            .join(', ');
        for (const h of (tg.active_holds || [])) {
            out.push({
                watch_cid:        tg.watch_cid,
                member_cluster_cid: h.member_cluster_cid,
                fire_at:            h.fire_at,
                name:               routineNames || tg.name,
            });
        }
    }
    return out;
}

// ── ActiveTimerCard ──────────────────────────────────────────────────────────
// Renders the active timer dashboard card. Receives the timer list and
// callbacks for cancel and navigation.

export default function ActiveTimerCard({ timers, holds, manualHolds, devices, groups, onCancel, onCancelHold, onReleaseHold, onNavigate }) {
    const { t } = useT();
    const { fromCid } = useLabel();
    const { user } = useUser();
    // Tick once per second to keep countdowns live.
    const [, setTick] = useState(0);
    useEffect(() => {
        const id = setInterval(() => setTick(t => t + 1), 1000);
        return () => clearInterval(id);
    }, []);

    function resolveTargetName(target_cid, target_type) {
        if (target_type === 'group') {
            return groups?.find(g => g.cluster_group_cid === target_cid)?.name ?? target_cid;
        }
        return fromCid(target_cid).qualified;
    }

    const navDeviceForEndpoint = (endpoint_cid) =>
        devices?.find(d => d.services?.some(s => s.endpoint_cid === endpoint_cid));

    // Unify adhoc timers and hold-watch countdowns into one row list.
    const items = [
        ...(timers || []).map(tm => {
            const endpoint_cid = tm.target_type === 'endpoint'
                ? tm.target_cid
                : parseId(tm.target_cid).endpoint_cid;
            const navDevice = navDeviceForEndpoint(endpoint_cid);
            // An override window holds the user's manual state against routines —
            // it isn't a pending action, so it gets its own "routines paused" label.
            const isOverride = tm.timer_type === 'override';
            return {
                key:      tm.timer_cid,
                title:    resolveTargetName(tm.target_cid, tm.target_type),
                subtitle: isOverride
                    ? t('home.override_holding', { action: tm.action, time: formatCountdown(tm.fire_at, t) })
                    : t('home.timer_turns',     { action: tm.action, time: formatCountdown(tm.fire_at, t) }),
                navCid:   (tm.target_type !== 'group' && navDevice) ? navDevice.node_cid : null,
                onCancel: () => onCancel(tm.timer_cid),
                command:  COMMANDS.TIMER_CANCEL,
            };
        }),
        ...(holds || []).map(hd => {
            const endpoint_cid = hd.member_cluster_cid ? parseId(hd.member_cluster_cid).endpoint_cid : undefined;
            const navDevice    = endpoint_cid ? navDeviceForEndpoint(endpoint_cid) : null;
            const deviceName   = hd.member_cluster_cid ? fromCid(hd.member_cluster_cid).qualified : null;
            return {
                key:      `${hd.watch_cid}:${hd.member_cluster_cid}`,
                title:    deviceName || hd.name,
                subtitle: t('home.hold_subtitle', { name: hd.name, time: formatCountdown(hd.fire_at, t) }),
                navCid:   navDevice ? navDevice.node_cid : null,
                onCancel: () => onCancelHold(hd.watch_cid, hd.member_cluster_cid),
                command:  COMMANDS.WATCH_HOLD_CANCEL,
            };
        }),
        // Manual (toggle) holds: indefinite, so they count UP from when engaged
        // rather than down to a fire time, and the button releases the hold.
        ...(manualHolds || []).map(mh => {
            const navDevice = navDeviceForEndpoint(mh.endpoint_cid);
            return {
                key:         `hold:${mh.cluster_cid}`,
                title:       fromCid(mh.cluster_cid).qualified,
                subtitle:    t('home.manual_hold', { state: mh.held_state, time: formatElapsedSince(mh.held_since) }),
                navCid:      navDevice ? navDevice.node_cid : null,
                onCancel:    () => onReleaseHold(mh.cluster_cid),
                cancelLabel: 'home.release',
                command:     COMMANDS.OVERRIDE_HOLD_RELEASE,
            };
        }),
    ];

    if (items.length === 0) return null;

    return (
        <>
            <div className="grid-section-header font-lg" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                <span>{t('home.active_timers')}</span>
                <span className="count-badge">{items.length}</span>
            </div>
            <div className="card">
                {items.map(item => (
                    <div
                        key={item.key}
                        className="drawer-item drawer-item--spread"
                        style={{ cursor: item.navCid ? 'pointer' : 'default' }}
                        onClick={() => item.navCid && onNavigate(item.navCid)}
                    >
                        <div style={{ minWidth: 0 }}>
                            <div className="name font-lg">{item.title}</div>
                            <div className="font-sm dim" style={{ whiteSpace: 'normal' }}>{item.subtitle}</div>
                        </div>
                        {/* Cancel/release is policy-gated per row — the three row
                            kinds route to different commands (timer.cancel /
                            watch.hold.cancel / override.hold.release), so e.g. a
                            plain user can release their own manual hold but not
                            cancel a watch hold. */}
                        {canRun(user, item.command) && (
                            <button
                                className="btn btn-secondary"
                                style={{ fontSize: 'var(--font-size-sm)', padding: 'var(--space-2) var(--space-10)', flexShrink: 0 }}
                                onClick={e => { e.stopPropagation(); item.onCancel(); }}
                            >
                                {t(item.cancelLabel || 'common.cancel')}
                            </button>
                        )}
                    </div>
                ))}
            </div>
        </>
    );
}
