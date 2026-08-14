// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageAlerts.jsx
// ============================================================================
// Full-screen alert manager — lists alerts as summary cards. Tapping a card (or
// the + button) opens the full-screen editor (pageAlertEdit.jsx) via onOpenEdit.
// Mirrors pageRoutines.jsx: this page owns the list; all editing lives in the
// editor page. Reloads on open so it reflects edits made on return.

import { useState, useEffect }   from 'react';
import { COMMANDS }              from '../../../shared/Shared.js';
import Page                      from './_page.jsx';
import CardAlert                 from './cardAlert.jsx';
import ModalConfirm              from './_modalConfirm.jsx';
import { LEVEL } from '../../../shared/Severity.js';
import { useT }                  from '../context/I18nContext.jsx';

export default function AlertsPage({ open, active = true, send, onClose, onOpenEdit }) {
    const { t } = useT();
    const [alerts,      setAlerts]      = useState([]);
    const [listLoading, setListLoading] = useState(false);
    const [listError,   setListError]   = useState(null);

    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [deleteTarget,      setDeleteTarget]      = useState(null);

    // Reload whenever this page becomes the active top — on first open and on
    // returning from the editor — so edits made there are reflected. The pane
    // stays mounted while covered, so the old list (and scroll) persist during
    // the refetch. (loadAll patches rather than emptying first.)
    useEffect(() => {
        if (!active) return;
        loadAll();
    }, [active]); // eslint-disable-line

    // ── Data loading ──────────────────────────────────────────────────────────

    async function loadAll() {
        setListLoading(true); setListError(null);
        try {
            const alrtRes = await send(COMMANDS.ALERT_LIST);
            const withActions = await Promise.all(
                (alrtRes.alerts || []).map(async alert => {
                    const { actions } = await send(COMMANDS.ALERT_GET, { alert_id: alert.alert_id });
                    return { ...alert, actions };
                })
            );
            setAlerts(withActions);
        } catch (e) {
            setListError(e.message);
        } finally {
            setListLoading(false);
        }
    }

    // ── List management ───────────────────────────────────────────────────────

    function handleCreate() {
        onOpenEdit({
            alert_id: null,
            name: '', description: null, level: LEVEL.SERIOUS,
            enabled: 1, is_system: 0, actions: [],
        });
    }

    function handleDeletePress(alert) {
        setDeleteTarget(alert);
        setDeleteConfirmOpen(true);
    }

    async function handleDeleteConfirm() {
        setDeleteConfirmOpen(false);
        try {
            await send(COMMANDS.ALERT_DELETE, { alert_id: deleteTarget.alert_id });
            setAlerts(prev => prev.filter(a => a.alert_id !== deleteTarget.alert_id));
        } catch { }
        setDeleteTarget(null);
    }

    // ── Render ────────────────────────────────────────────────────────────────

    function renderList() {
        if (listLoading && alerts.length === 0) return <p className="status-loading">{t('common.loading')}</p>;
        if (listError)                          return <p className="status-error">{listError}</p>;
        if (alerts.length === 0)                return <p className="status-loading">{t('alerts.none')}</p>;

        return alerts.map(alert => (
            <div key={alert.alert_id} className="card">
                <CardAlert
                    alert={alert}
                    send={send}
                    onOpenEdit={onOpenEdit}
                    onDelete={alert_id => { const a = alerts.find(x => x.alert_id === alert_id); if (a) handleDeletePress(a); }}
                    onDuplicate={dup => setAlerts(prev => [...prev, dup])}
                    onUpdate={updated => setAlerts(prev => prev.map(a => a.alert_id === updated.alert_id ? { ...a, ...updated } : a))}
                />
            </div>
        ));
    }

    return (
        <Page open={open} title={t('nav.alerts')} onClose={onClose} onAdd={handleCreate}>
            <main className="card-grid">
                {renderList()}
            </main>

            <ModalConfirm
                open={deleteConfirmOpen}
                title={t('alerts.delete_title')}
                body={<p>{t('alerts.delete_q1')}<strong>{deleteTarget?.name}</strong>{t('alerts.delete_q2')}</p>}
                confirmLabel={t('common.delete')}
                danger
                onConfirm={handleDeleteConfirm}
                onCancel={() => { setDeleteConfirmOpen(false); setDeleteTarget(null); }}
            />
        </Page>
    );
}
