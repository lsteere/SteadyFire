// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSchedules.jsx
// ============================================================================
// The home of everything time-based, split into the two roles time can play:
//   • Do    — proactive "timed actions" (a Do schedule = an all-schedule Watch that
//             fires routines at set times). Rendered with CardWatch.
//   • Allow — reusable time "windows" that other watches require as a gate.
//             Rendered with CardScheduleAllow.
// (The third role — a value that follows the clock — lives inline on a routine
//  action argument, not here.)
// Each card opens its own full-screen editor; "+ New" offers the Do/Allow fork.

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import IssueCard    from '../parts/_issueCard.jsx';
import Page         from '../parts/_page.jsx';
import CardScheduleAllow from '../cards/cardScheduleAllow.jsx';
import CardWatch    from '../cards/cardWatch.jsx';
import BottomSheet  from '../parts/_bottomSheet.jsx';
import ModalConfirm from '../parts/_modalConfirm.jsx';
import { WatchImpacts } from '../parts/_editorFooter.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { watchFireMode } from '../utils/behavior.js';

export default function ScheduleManagerPage({
    open, active = true, onClose, send, devices = [], routines = [],
    watches = [], onWatchesChange,
    onOpenScheduleEdit, onOpenWatchEdit,
}) {
    const { t } = useT();
    const [scheduleAllows, setScheduleAllows] = useState([]);
    const [listLoading, setListLoading] = useState(false);
    const [listError,   setListError]   = useState(null);

    const [chooserOpen, setChooserOpen] = useState(false);

    // One delete modal serves both kinds; `deleteKind` picks the command + the
    // impact copy. Do deletes via WATCH_DELETE, Allow via SCHEDULE_DELETE.
    const [deleteKind,        setDeleteKind]        = useState(null); // 'do' | 'allow'
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [deleteImpacts,     setDeleteImpacts]     = useState({});
    const [deleteTarget,      setDeleteTarget]      = useState(null);
    const [deleteProbing,     setDeleteProbing]     = useState(false);

    // The "Do" group is the schedule-fired watches; they live in the
    // App-owned watch list (kept fresh by the editor's onSaved), like pageWatches.
    const doSchedules = watches.filter(tr => watchFireMode(tr) === 'schedule_do');

    // Reload whenever this page becomes the active (top) pane — covers the
    // initial open and returning from an editor. The page stays mounted while
    // covered so the nav slide transition has both panes to animate.
    useEffect(() => {
        if (active) loadSchedules();
    }, [active]); // eslint-disable-line

    async function loadSchedules() {
        setListLoading(true);
        setListError(null);
        try {
            const result = await send(COMMANDS.SCHEDULE_ALLOW_GET_ALL);
            setScheduleAllows(result.schedule_allows || []);
        } catch (e) {
            setListError(e.message);
        } finally {
            setListLoading(false);
        }
    }

    function updateWatches(updater) {
        const next = typeof updater === 'function' ? updater(doSchedules) : updater;
        // Splice the Do schedule changes back into the full App watch list.
        const others = watches.filter(tr => watchFireMode(tr) !== 'schedule_do');
        onWatchesChange?.([...others, ...next]);
    }

    function chooseNew(kind) {
        setChooserOpen(false);
        if (kind === 'do')   onOpenWatchEdit?.({ intent: 'do' });
        if (kind === 'allow') onOpenScheduleEdit(null);
    }

    async function probeDelete(kind, record) {
        if (deleteProbing) return;
        setDeleteKind(kind);
        setDeleteTarget(record);
        setDeleteProbing(true);
        try {
            const result = kind === 'do'
                ? await send(COMMANDS.WATCH_DELETE,  { watch_cid: record.watch_cid,   force: false })
                : await send(COMMANDS.SCHEDULE_ALLOW_DELETE, { schedule_allow_cid: record.schedule_allow_cid, force: false });
            setDeleteImpacts(result);
        } catch {
            setDeleteImpacts({});
        } finally {
            setDeleteProbing(false);
            setDeleteConfirmOpen(true);
        }
    }

    async function handleDeleteConfirm() {
        setDeleteConfirmOpen(false);
        try {
            if (deleteKind === 'do') {
                await send(COMMANDS.WATCH_DELETE, { watch_cid: deleteTarget.watch_cid, force: true });
                updateWatches(prev => prev.filter(tr => tr.watch_cid !== deleteTarget.watch_cid));
            } else {
                await send(COMMANDS.SCHEDULE_ALLOW_DELETE, { schedule_allow_cid: deleteTarget.schedule_allow_cid, force: true });
                setScheduleAllows(prev => prev.filter(s => s.schedule_allow_cid !== deleteTarget.schedule_allow_cid));
            }
        } catch {}
        setDeleteTarget(null);
        setDeleteKind(null);
    }

    function renderDoSchedules() {
        if (doSchedules.length === 0) return <p className="status-loading">{t('schedules.none_do')}</p>;
        return doSchedules.map((watch, i) => {
            const key = watch._key ?? watch.watch_cid ?? `p-${i}`;
            return (
                <IssueCard key={key} record={watch} devices={devices} routines={routines}>
                    <CardWatch
                        watch={watch}
                        send={send}
                        devices={devices}
                        routines={routines}
                        tag={t('schedules.do_header')}
                        onOpenEdit={() => onOpenWatchEdit?.({ watch })}
                        onDelete={() => probeDelete('do', watch)}
                        onUpdate={updated => updateWatches(prev => prev.map(tr =>
                            tr.watch_cid === updated.watch_cid ? { ...updated, _key: tr._key ?? updated.watch_cid } : tr
                        ))}
                        onDuplicate={copy => updateWatches(prev => [...prev, copy])}
                    />
                </IssueCard>
            );
        });
    }

    function renderWindows() {
        if (listLoading && scheduleAllows.length === 0) return <p className="status-loading">{t('common.loading')}</p>;
        if (listError)   return <p className="status-error">{listError}</p>;
        if (scheduleAllows.length === 0) return <p className="status-loading">{t('schedules.none_allow')}</p>;

        return scheduleAllows.map((schedule) => {
            const key = schedule._local_key ?? schedule.schedule_allow_cid;
            return (
                <IssueCard key={key} record={schedule} devices={devices} routines={routines}>
                    <CardScheduleAllow
                        schedule={schedule}
                        send={send}
                        tag={t('schedules.allow_header')}
                        onOpenEdit={s => onOpenScheduleEdit({ schedule: s })}
                        onDelete={cid => { const s = scheduleAllows.find(x => x.schedule_allow_cid === cid); if (s) probeDelete('allow', s); }}
                        onDuplicate={dup => setScheduleAllows(prev => [...prev, dup])}
                    />
                </IssueCard>
            );
        });
    }

    return (
        <Page open={open} title={t('nav.schedules')} onClose={onClose} onAdd={() => setChooserOpen(true)}>
            <main className="card-grid">
                {/* ── Do — proactive timed actions ── */}
                <div className="grid-section-header font-lg">
                    {t('schedules.do_header')}
                    <span className="font-sm dim" style={{ display: 'block', fontWeight: 'var(--font-weight-normal)' }}>{t('schedules.do_hint')}</span>
                </div>
                {renderDoSchedules()}

                {/* ── Allow — reusable time windows ── */}
                <div className="grid-section-header font-lg">
                    {t('schedules.allow_header')}
                    <span className="font-sm dim" style={{ display: 'block', fontWeight: 'var(--font-weight-normal)' }}>{t('schedules.allow_hint')}</span>
                </div>
                {renderWindows()}
            </main>

            {/* New-schedule fork: Do (proactive) vs Allow (gatekeeper window) */}
            <BottomSheet
                open={chooserOpen}
                title={t('schedules.new_title')}
                options={[
                    { value: 'do', label: (
                        <span className="col gap-xs text-left">
                            <span>{t('schedules.new_do')}</span>
                            <span className="font-sm dim">{t('schedules.new_do_desc')}</span>
                        </span>
                    ) },
                    { value: 'allow', label: (
                        <span className="col gap-xs text-left">
                            <span>{t('schedules.new_allow')}</span>
                            <span className="font-sm dim">{t('schedules.new_allow_desc')}</span>
                        </span>
                    ) },
                ]}
                onSelect={chooseNew}
                onClose={() => setChooserOpen(false)}
            />

            <ModalConfirm
                open={deleteConfirmOpen}
                title={deleteKind === 'do' ? t('watches.delete_title') : t('schedules.delete_title')}
                body={(() => {
                    const impactStyle = { marginTop: 'var(--space-md)', fontSize: 'var(--font-size-md)', color: 'var(--text-muted)' };
                    return (
                        <>
                            <p>{t('common.delete_q1')}<strong>{deleteTarget?.name}</strong>{t('common.delete_q2')}</p>
                            {deleteKind === 'do' && deleteImpacts.routines?.length > 0 && (
                                <div style={impactStyle}>
                                    <p><strong>{t('watches.routines_wont_fire')}</strong></p>
                                    <ul>{deleteImpacts.routines.map(r => <li key={r.routine_cid}>{r.name}</li>)}</ul>
                                </div>
                            )}
                            {deleteKind === 'allow' && (
                                <WatchImpacts
                                    watches={deleteImpacts.watches}
                                    soleHeading={t('schedules.impact_sole')}
                                    sharedHeading={t('schedules.impact_shared')}
                                />
                            )}
                        </>
                    );
                })()}
                confirmLabel={t('common.delete')}
                danger={true}
                onConfirm={handleDeleteConfirm}
                onCancel={() => { setDeleteConfirmOpen(false); setDeleteTarget(null); setDeleteKind(null); }}
            />
        </Page>
    );
}
