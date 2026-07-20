// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageUserAdmin.jsx
// ============================================================================
// Admin-only manager for user accounts. Lists users as summary cards; tapping a
// card (or the + button) opens the full-screen editor (pageUserEdit.jsx) via
// onOpenEdit. Mirrors pageAlerts.jsx: this page owns the list, all editing lives
// in the editor page, and it reloads on open so it reflects edits on return.
//
// Admins can also delete a user — swipe the card left, then confirm
// (USER_DELETE). An admin cannot delete their own account or the last remaining
// admin (guarded on the server; self-delete swipe is disabled on the card).
//
// Props:
//   open            — whether the page is visible
//   onClose         — called when the page is dismissed
//   send            — WebSocket send function
//   onOpenEdit      — open the editor page for a user (null = new invite)
//   showToast       — App-level transient toast

import { useState, useEffect } from 'react';
import { COMMANDS }            from '../../../shared/Shared.js';
import Page                    from './_page.jsx';
import CardUser                from './cardUser.jsx';
import ModalConfirm            from './_modalConfirm.jsx';
import { useT }                from '../context/I18nContext.jsx';

export default function UserAdminPage({ open, active = true, onClose, send, onOpenEdit, showToast }) {
    const { t } = useT();
    const [users,   setUsers]   = useState([]);
    const [roles,   setRoles]   = useState([]);   // assignable roles, policy-driven (authz_role)
    const [loading, setLoading] = useState(false);
    const [loadErr, setLoadErr] = useState(null);

    const [pendingDelete, setPendingDelete] = useState(null);

    // Reload whenever this page becomes the active top — on first open and on
    // returning from the editor — so invites/edits are reflected. The pane stays
    // mounted while covered, so the existing list persists during the refetch.
    useEffect(() => {
        if (!active) return;
        setLoading(true);
        setLoadErr(null);
        send(COMMANDS.USER_GET_ALL)
            .then(result => { setUsers(result.users || []); setRoles(result.roles || []); })
            .catch(() => setLoadErr(t('useradmin.load_failed')))
            .finally(() => setLoading(false));
    }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

    async function confirmDelete() {
        const account = pendingDelete;
        try {
            await send(COMMANDS.USER_DELETE, { user_id: account.user_id });
            setUsers(prev => prev.filter(u => u.user_id !== account.user_id));
            showToast?.(t('useradmin.deleted', { name: account.email || account.display_name || t('useradmin.fallback_user') }));
        } catch (err) {
            showToast?.(err.message || t('useradmin.delete_failed'));
        } finally {
            setPendingDelete(null);
        }
    }

    return (
        <Page open={open} title={t('nav.user_admin')} onClose={onClose} onAdd={() => onOpenEdit(null, roles)}>

            <main className="card-grid">

                {/* Keep any existing list visible during a refetch (reveal-reload)
                    so the list and its scroll position persist. */}
                {loading && users.length === 0 && (
                    <div className="dim" style={{ padding: 'var(--space-24) 0', textAlign: 'center' }}>{t('common.loading')}</div>
                )}

                {loadErr && (
                    <div style={{ padding: 'var(--space-24) 0', textAlign: 'center', color: 'var(--danger)' }}>{loadErr}</div>
                )}

                {!loading && !loadErr && users.length === 0 && (
                    <div className="dim" style={{ padding: 'var(--space-24) 0', textAlign: 'center' }}>{t('useradmin.none')}</div>
                )}

                {users.map(account => (
                    <div key={account.user_id} className="card">
                        <CardUser
                            account={account}
                            onOpenEdit={acct => onOpenEdit(acct, roles)}
                            onDelete={setPendingDelete}
                        />
                    </div>
                ))}

            </main>

            <ModalConfirm
                open={!!pendingDelete}
                title={t('useradmin.delete_title')}
                body={pendingDelete
                    ? t('useradmin.delete_body', { name: pendingDelete.email || pendingDelete.display_name || t('useradmin.fallback_this_user') })
                    : ''}
                confirmLabel={t('common.delete')}
                danger
                onConfirm={confirmDelete}
                onCancel={() => setPendingDelete(null)}
            />
        </Page>
    );
}
