// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardNotifications.jsx
// ============================================================================
// The in-app notification inbox on the home page: every unacked notification
// with its own Ack button, plus Ack-all in the section header. A system alert
// carries a SYSTEM tag — the server has already filtered those to admins, so
// reaching this list is the whole permission check.
//
// A notice that repeats while it waits is ONE line: a pill says how many times
// it has arrived, and the time shown is the latest, with the first beside it.
//
// A tap opens what the notice is about: the device, group or routine it names
// (`target_cid`), or the part of the server it is about (`subsystem`, through
// utils/subsystemRoutes.js).
//
// Renders NOTHING when the list is empty — the section header goes with it, so
// an account with nothing waiting sees no trace of the section rather than an
// empty box asking to be looked at.
// ============================================================================

import { useT }           from '../context/I18nContext.jsx';
import { useUser }        from '../context/UserContext.js';
import { formatDateTime } from '../utils/display.js';
import { hasSubsystemRoute } from '../utils/subsystemRoutes.js';
import { EVENT_TYPE }     from '../../../shared/Shared.js';

export default function NotificationsCard({ notifications, onAck, onAckAll, onOpen, onOpenSubsystem }) {
    const { t } = useT();
    const { settings, user } = useUser();
    if (!notifications || notifications.length === 0) return null;

    // What a tap does, or null where there is nothing to open. A part of the
    // server with no place of its own opens System Maintenance.
    const opener = (n) => {
        if (n.target_cid) return onOpen ? () => onOpen(n.target_cid) : null;
        const key = n.subsystem && [n.subsystem, 'system'].find(k => hasSubsystemRoute(k, user));
        return key && onOpenSubsystem ? () => onOpenSubsystem(key) : null;
    };

    return (
        <>
            <div className="grid-section-header font-lg row">
                <span>{t('home.notifications')}</span>
                <span className="count-badge">{notifications.length}</span>
                <button
                    className="btn btn-secondary font-sm ml-auto py-xs px-sm"
                    onClick={onAckAll}
                >
                    {t('home.ack_all')}
                </button>
            </div>
            <div className="card">
                {notifications.map(n => {
                    const open    = opener(n);
                    const canOpen = !!open;
                    return (
                    <div key={n.log_id} className="drawer-item drawer-item--spread">
                        <div
                            style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, overflowWrap: 'anywhere', cursor: canOpen ? 'pointer' : 'default' }}
                            role={canOpen ? 'button' : undefined}
                            tabIndex={canOpen ? 0 : undefined}
                            title={canOpen ? t('home.notification_open') : undefined}
                            onClick={open ?? undefined}
                            onKeyDown={canOpen ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } : undefined}
                        >
                            <span className="row">
                                <span className="font-md">
                                    {n.event_type === EVENT_TYPE.SYSTEM && (
                                        <span className="font-xs text-attention mr-sm">{t('home.system_tag')}</span>
                                    )}
                                    {n.title}
                                    {canOpen && <span className="font-xs dim ml-sm" aria-hidden="true">›</span>}
                                </span>
                                {n.seen_count > 1 && (
                                    <span className="count-badge" role="img"
                                        title={t('home.notification_times', { count: n.seen_count })}
                                        aria-label={t('home.notification_times', { count: n.seen_count })}
                                    >
                                        ×{n.seen_count}
                                    </span>
                                )}
                            </span>
                            {n.message && <span className="font-sm dim">{n.message}</span>}
                            {n.sent_at && (
                                <span className="font-xs dim">
                                    {n.first_at
                                        ? t('home.notification_last_first', {
                                            last:  formatDateTime(n.sent_at, settings),
                                            first: formatDateTime(n.first_at, settings) })
                                        : formatDateTime(n.sent_at, settings)}
                                </span>
                            )}
                        </div>
                        <button
                            className="btn btn-secondary font-sm py-xs px-md"
                            onClick={() => onAck(n.log_id)}
                        >
                            {t('home.ack')}
                        </button>
                    </div>
                    );
                })}
            </div>
        </>
    );
}
