// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _notificationEmail.jsx
// ============================================================================
// The email delivery address for the current user, rendered as a single row to
// sit inside the Notifications settings card (above Quiet Hours).
//
// There is no per-channel "active" toggle: saving an address keeps the channel
// active (is_active = 1). What actually gets delivered is governed by the
// Notification Preferences matrix and Quiet Hours, not a channel on/off switch.
//
// Explicit Save button, shown only while the field is dirty.
//
// Props:
//   open — whether the host settings page is visible (drives the data load)
//   send — WebSocket send function

import { useState, useEffect } from 'react';
import { COMMANDS }            from '../../../shared/Shared.js';
import { useUser }             from '../context/UserContext.js';
import { useT }                from '../context/I18nContext.jsx';

export default function NotificationEmail({ open, send }) {
    const { user } = useUser();
    const { t } = useT();

    const [address,   setAddress]   = useState('');   // last saved address
    const [draft,     setDraft]     = useState('');   // pending edit
    const [saving,    setSaving]    = useState(false);
    const [loadError, setLoadError] = useState(null);

    // Load the saved email address each time the host page opens.
    useEffect(() => {
        if (!open || !user) return;
        setLoadError(null);
        send(COMMANDS.NOTIFICATION_CHANNEL_LIST, { user_id: user.user_id })
            .then(result => {
                const email = (result.channels || []).find(c => c.channel_type === 'email');
                const addr  = email?.address ?? '';
                setAddress(addr);
                setDraft(addr);
            })
            .catch(e => setLoadError(e.message));
    }, [open, user]); // eslint-disable-line react-hooks/exhaustive-deps

    const dirty = draft.trim() !== address;

    async function save() {
        const addr = draft.trim();
        if (!addr) return;
        setSaving(true);
        try {
            await send(COMMANDS.NOTIFICATION_CHANNEL_SET, {
                user_id:      user.user_id,
                channel_type: 'email',
                address:      addr,
                is_active:    1,
            });
            setAddress(addr);
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="drawer-item" style={{
            alignItems:    'flex-start',
            flexDirection: 'column',
            gap:           8,
            paddingTop:    '0.75rem',
            paddingBottom: 'var(--space-12)',
        }}>
            <span className="dim font-sm">{t('notifemail.label')}</span>
            {loadError && (
                <span style={{ color: 'var(--danger)', fontSize: 'var(--font-size-md)' }}>{loadError}</span>
            )}
            <span style={{ display: 'flex', gap: 'var(--space-8)', width: '100%', alignItems: 'center' }}>
                <input
                    type="email"
                    value={draft}
                    placeholder={t('login.email_placeholder')}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && dirty && draft.trim()) save(); }}
                    style={{ flex: 1, minWidth: 0 }}
                />
                {dirty && (
                    <button
                        className="btn btn-primary"
                        style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)', flexShrink: 0 }}
                        onClick={save}
                        disabled={saving || !draft.trim()}
                    >
                        {saving ? '…' : t('common.save')}
                    </button>
                )}
            </span>
        </div>
    );
}
