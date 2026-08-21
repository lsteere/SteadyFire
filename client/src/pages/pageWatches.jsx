// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageWatches.jsx
// ============================================================================
// Full-screen overlay for managing watches. Each card is a summary that opens
// the full-screen editor page (pageWatchEdit.jsx) via onOpenWatchEdit.

import { useState, useEffect } from 'react';
import { COMMANDS }          from '../../../shared/Shared.js';
import Page            from '../parts/_page.jsx';
import CardWatch   from '../cards/cardWatch.jsx';
import ModalConfirm    from '../parts/_modalConfirm.jsx';
import IssueCard       from '../parts/_issueCard.jsx';
import { useT }        from '../context/I18nContext.jsx';
import { watchFireMode } from '../utils/behavior.js';

export default function WatchManagerPage({ open, onClose, send, devices, routines, initialWatches, onWatchesChange, onOpenWatchEdit }) {

    const { t } = useT();
    // Controlled over App's watch list: App loads it at startup and keeps it
    // fresh (the editor's onSaved upserts into it), so the cards reflect edits on
    // return without a reload. NavViewport keeps this page mounted behind the
    // editor with `open` permanently true, so a disconnected local copy would
    // never see those edits.
    const allWatches = initialWatches || [];
    // Do schedules (all schedule-fired) now live on the Schedules page (the "Do"
    // group); the Watches page is condition-only. We still keep the full list
    // for delete/update bookkeeping, but only render the condition watches.
    const watches = allWatches.filter(tr => watchFireMode(tr) !== 'schedule_do');
    const [listLoading, setListLoading] = useState(false);
    const [listError,   setListError]   = useState(null);

    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [deleteImpacts,     setDeleteImpacts]     = useState({});
    const [deleteTarget,      setDeleteTarget]      = useState(null);
    const [deleteProbing,     setDeleteProbing]     = useState(false);

    function updateWatches(updater) {
        const next = typeof updater === 'function' ? updater(allWatches) : updater;
        onWatchesChange?.(next);
    }

    // Refresh from the server when the page mounts (each navigation here is a
    // fresh mount under NavViewport), in case watches changed server-side.
    useEffect(() => {
        if (open) loadWatches();
    }, [open]); // eslint-disable-line

    async function loadWatches() {
        setListLoading(true);
        setListError(null);
        try {
            const result = await send(COMMANDS.WATCH_GET_ALL);
            onWatchesChange?.(result.watches || []);
        } catch (e) {
            setListError(e.message);
        } finally {
            setListLoading(false);
        }
    }

    async function handleDeletePress(watch) {
        if (deleteProbing) return;
        setDeleteTarget(watch);
        setDeleteProbing(true);
        try {
            const result = await send(COMMANDS.WATCH_DELETE, { watch_cid: watch.watch_cid, force: false });
            setDeleteImpacts(result);
            setDeleteConfirmOpen(true);
        } catch {
            setDeleteImpacts({ routines: [] });
            setDeleteConfirmOpen(true);
        } finally {
            setDeleteProbing(false);
        }
    }

    async function handleDeleteConfirm() {
        setDeleteConfirmOpen(false);
        try {
            await send(COMMANDS.WATCH_DELETE, { watch_cid: deleteTarget.watch_cid, force: true });
            updateWatches(prev => prev.filter(t => t.watch_cid !== deleteTarget.watch_cid));
        } catch {}
        setDeleteTarget(null);
    }

    function renderList() {
        if (listLoading && watches.length === 0) return <p className="status-loading">{t('common.loading')}</p>;
        if (listError)   return <p className="status-error">{listError}</p>;

        return (
            <>
                {watches.length === 0 && (
                    <p className="status-loading">{t('watches.none')}</p>
                )}

                {watches.map((watch, i) => {
                    const key = watch._key ?? watch.watch_cid ?? `t-${i}`;
                    return (
                        <IssueCard key={key} record={watch} devices={devices} routines={routines}>
                            <CardWatch
                                watch={watch}
                                send={send}
                                devices={devices}
                                routines={routines}
                                onOpenEdit={() => onOpenWatchEdit({ watch })}
                                onDelete={cid => { const t = allWatches.find(x => x.watch_cid === cid); if (t) handleDeletePress(t); }}
                                onUpdate={updated => updateWatches(prev => prev.map(t =>
                                    t.watch_cid === updated.watch_cid ? { ...updated, _key: t._key ?? updated.watch_cid } : t
                                ))}
                                onDuplicate={copy => updateWatches(prev => [...prev, copy])}
                            />
                        </IssueCard>
                    );
                })}
            </>
        );
    }

    return (
        <Page open={open} title={t('nav.watches')} onClose={onClose} onAdd={() => onOpenWatchEdit({ intent: 'condition' })}>
            <main className="card-grid">
                {renderList()}
            </main>

            <ModalConfirm
                open={deleteConfirmOpen}
                title={t('watches.delete_title')}
                body={(() => {
                    const impactStyle = { marginTop: 'var(--space-md)', fontSize: 'var(--font-size-md)', color: 'var(--text-muted)' };
                    return (
                        <>
                            <p>{t('common.delete_q1')}<strong>{deleteTarget?.name}</strong>{t('common.delete_q2')}</p>
                            {deleteImpacts.routines?.length > 0 && (
                                <div style={impactStyle}>
                                    <p><strong>{t('watches.routines_wont_fire')}</strong></p>
                                    <ul>{deleteImpacts.routines.map(r => <li key={r.routine_cid}>{r.name}</li>)}</ul>
                                </div>
                            )}
                        </>
                    );
                })()}
                confirmLabel={t('common.delete')}
                danger={true}
                onConfirm={handleDeleteConfirm}
                onCancel={() => { setDeleteConfirmOpen(false); setDeleteTarget(null); }}
            />
        </Page>
    );
}
