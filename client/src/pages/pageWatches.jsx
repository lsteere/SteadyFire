// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageWatches.jsx
// ============================================================================
// Full-screen overlay for managing watches. Each card is a summary that opens
// the full-screen editor page (pageWatchEdit.jsx) via onOpenWatchEdit.

import { useState, useEffect } from 'react';
import { COMMANDS }          from '../../../shared/Shared.js';
import Page            from '../parts/page.jsx';
import CardWatch   from '../cards/cardWatch.jsx';
import { useDeleteConfirm, ImpactList } from '../parts/editorFooter.jsx';
import IssueCard       from '../parts/issueCard.jsx';
import { useT }        from '../context/I18nContext.jsx';
import { watchFireMode } from '../utils/behavior.js';

export default function WatchManagerPage({ open, onClose, send, devices, routines, initialWatches, onWatchesChange, onOpenWatchEdit, showToast }) {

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

    function updateWatches(updater) {
        const next = typeof updater === 'function' ? updater(allWatches) : updater;
        onWatchesChange?.(next);
    }

    const { requestDelete, confirmModal } = useDeleteConfirm({
        send,
        resolve: watch => ({ command: COMMANDS.WATCH_DELETE, idParams: { watch_cid: watch.watch_cid } }),
        title:   t('watches.delete_title'),
        onError: showToast,
        onDeleted: watch => updateWatches(prev => prev.filter(w => w.watch_cid !== watch.watch_cid)),
        renderImpacts: impacts => (
            <ImpactList heading={t('watches.routines_wont_fire')}
                        items={impacts.routines} keyOf={r => r.routine_cid} />
        ),
    });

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
                                onDelete={cid => { const w = allWatches.find(x => x.watch_cid === cid); if (w) requestDelete(w); }}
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

            {confirmModal}
        </Page>
    );
}
