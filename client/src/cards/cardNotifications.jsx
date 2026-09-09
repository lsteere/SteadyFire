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
// Renders NOTHING when the list is empty — the section header goes with it, so
// an account with nothing waiting sees no trace of the section rather than an
// empty box asking to be looked at.
// ============================================================================

import { useT }           from '../context/I18nContext.jsx';
import { useUser }        from '../context/UserContext.js';
import { formatDateTime } from '../utils/display.js';
import { EVENT_TYPE }     from '../../../shared/Shared.js';

export default function NotificationsCard({ notifications, onAck, onAckAll, onOpen }) {
    const { t } = useT();
    const { settings } = useUser();
    if (!notifications || notifications.length === 0) return null;
    return (
        <>
            <div className="grid-section-header font-lg row">
                <span>{t('home.notifications')}</span>
                <span className="font-md dim">({notifications.length})</span>
                <button
                    className="btn btn-secondary font-sm ml-auto py-xs px-sm"
                    onClick={onAckAll}
                >
                    {t('home.ack_all')}
                </button>
            </div>
            <div className="card">
                {notifications.map(n => {
                    const canOpen = !!n.target_cid && !!onOpen;
                    return (
                    <div key={n.log_id} className="drawer-item drawer-item--spread">
                        <div
                            style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, overflowWrap: 'anywhere', cursor: canOpen ? 'pointer' : 'default' }}
                            role={canOpen ? 'button' : undefined}
                            tabIndex={canOpen ? 0 : undefined}
                            title={canOpen ? t('home.notification_open') : undefined}
                            onClick={canOpen ? () => onOpen(n.target_cid) : undefined}
                            onKeyDown={canOpen ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(n.target_cid); } } : undefined}
                        >
                            <span className="font-md">
                                {n.event_type === EVENT_TYPE.SYSTEM && (
                                    <span className="font-xs text-attention mr-sm">{t('home.system_tag')}</span>
                                )}
                                {n.title}
                                {canOpen && <span className="font-xs dim ml-sm" aria-hidden="true">›</span>}
                            </span>
                            {n.message && <span className="font-sm dim">{n.message}</span>}
                            {n.sent_at && <span className="font-xs dim">{formatDateTime(n.sent_at, settings)}</span>}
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
