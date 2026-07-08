// ============================================================================
// pageWatches.jsx
// ============================================================================
// Full-screen overlay for managing watches. Each card is a summary that opens
// the full-screen editor page (pageWatchEdit.jsx) via onOpenWatchEdit.

import { useState, useEffect } from 'react';
import { COMMANDS }          from '../../../shared/Shared.js';
import Page            from './_page.jsx';
import CardWatch   from './cardWatch.jsx';
import ModalConfirm    from './_modalConfirm.jsx';
import IssueCard       from './_issueCard.jsx';
import { useT }        from '../context/I18nContext.jsx';
import { watchFireMode } from '../utils/helpers.js';

export default function WatchManagerPage({ open, onClose, send, devices, routines, initialTriggers, onTriggersChange, onOpenWatchEdit }) {

    const { t } = useT();
    // Controlled over App's trigger list: App loads it at startup and keeps it
    // fresh (the editor's onSaved upserts into it), so the cards reflect edits on
    // return without a reload. NavViewport keeps this page mounted behind the
    // editor with `open` permanently true, so a disconnected local copy would
    // never see those edits.
    const triggers = initialTriggers || [];
    // Programs (all schedule-fired) now live on the Schedules page (the "Do"
    // group); the Watches page is condition-only. We still keep the full list
    // for delete/update bookkeeping, but only render the condition watches.
    const watches = triggers.filter(tr => watchFireMode(tr) !== 'schedule');
    const [listLoading, setListLoading] = useState(false);
    const [listError,   setListError]   = useState(null);

    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [deleteImpacts,     setDeleteImpacts]     = useState({});
    const [deleteTarget,      setDeleteTarget]      = useState(null);
    const [deleteProbing,     setDeleteProbing]     = useState(false);

    function updateTriggers(updater) {
        const next = typeof updater === 'function' ? updater(triggers) : updater;
        onTriggersChange?.(next);
    }

    // Refresh from the server when the page mounts (each navigation here is a
    // fresh mount under NavViewport), in case triggers changed server-side.
    useEffect(() => {
        if (open) loadTriggers();
    }, [open]); // eslint-disable-line

    async function loadTriggers() {
        setListLoading(true);
        setListError(null);
        try {
            const result = await send(COMMANDS.TRIGGER_GET_ALL);
            onTriggersChange?.(result.triggers || []);
        } catch (e) {
            setListError(e.message);
        } finally {
            setListLoading(false);
        }
    }

    async function handleDeletePress(trigger) {
        if (deleteProbing) return;
        setDeleteTarget(trigger);
        setDeleteProbing(true);
        try {
            const result = await send(COMMANDS.TRIGGER_DELETE, { trigger_cid: trigger.trigger_cid, force: false });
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
            await send(COMMANDS.TRIGGER_DELETE, { trigger_cid: deleteTarget.trigger_cid, force: true });
            updateTriggers(prev => prev.filter(t => t.trigger_cid !== deleteTarget.trigger_cid));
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

                {watches.map((trigger, i) => {
                    const key = trigger._key ?? trigger.trigger_cid ?? `t-${i}`;
                    return (
                        <IssueCard key={key} record={trigger} devices={devices} routines={routines}>
                            <CardWatch
                                trigger={trigger}
                                send={send}
                                devices={devices}
                                routines={routines}
                                onOpenEdit={() => onOpenWatchEdit({ trigger })}
                                onDelete={cid => { const t = triggers.find(x => x.trigger_cid === cid); if (t) handleDeletePress(t); }}
                                onUpdate={updated => updateTriggers(prev => prev.map(t =>
                                    t.trigger_cid === updated.trigger_cid ? { ...updated, _key: t._key ?? updated.trigger_cid } : t
                                ))}
                                onDuplicate={copy => updateTriggers(prev => [...prev, copy])}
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
                    const impactStyle = { marginTop: '0.75rem', fontSize: '0.875rem', color: 'var(--text-muted)' };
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
