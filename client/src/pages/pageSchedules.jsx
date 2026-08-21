// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSchedules.jsx
// ============================================================================
// The home of everything time-based, split into the three roles time can play:
//   • Do         — proactive "timed actions" (a Do schedule = an all-schedule
//                  Watch that fires routines at set times). Rendered with CardWatch.
//   • Allow      — reusable time "windows" that other watches require as a gate.
//                  Rendered with CardScheduleAllow.
//   • Time-Curve — reusable "value that follows the clock" definitions a
//                  level-capable service can be assigned. Rendered with CardCurve.
//
// All three are one scroll rather than tabs: the three roles are easy to
// confuse, and seeing them side by side with their hints is what teaches the
// difference. Each card opens its own full-screen editor; "+ New" forks three ways.

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import IssueCard    from '../parts/issueCard.jsx';
import Page         from '../parts/page.jsx';
import CardCurve    from '../cards/cardCurve.jsx';
import CardScheduleAllow from '../cards/cardScheduleAllow.jsx';
import CardWatch    from '../cards/cardWatch.jsx';
import BottomSheet  from '../parts/bottomSheet.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import { WatchImpacts } from '../parts/editorFooter.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { watchFireMode } from '../utils/behavior.js';

// One delete flow serves all three kinds — only the command and the cid column
// differ. The impact copy in the modal is the only place they diverge further.
const DELETE_SPEC = {
    do:    { command: COMMANDS.WATCH_DELETE,          cid_field: 'watch_cid' },
    allow: { command: COMMANDS.SCHEDULE_ALLOW_DELETE, cid_field: 'schedule_allow_cid' },
    curve: { command: COMMANDS.CURVE_DELETE,          cid_field: 'curve_cid' },
};

export default function ScheduleManagerPage({
    open, active = true, onClose, send, devices = [], routines = [],
    watches = [], onWatchesChange,
    onOpenScheduleEdit, onOpenWatchEdit, onOpenCurveEdit, openCid = null,
}) {
    const { t } = useT();
    const [scheduleAllows, setScheduleAllows] = useState([]);
    const [curves,         setCurves]         = useState([]);
    const [listLoading, setListLoading] = useState(false);
    const [listError,   setListError]   = useState(null);

    const [chooserOpen, setChooserOpen] = useState(false);

    // One delete modal serves all three kinds; `deleteKind` picks the command
    // (via DELETE_SPEC) and the impact copy.
    const [deleteKind,        setDeleteKind]        = useState(null); // 'do' | 'allow' | 'curve'
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [deleteImpacts,     setDeleteImpacts]     = useState({});
    const [deleteTarget,      setDeleteTarget]      = useState(null);
    const [deleteProbing,     setDeleteProbing]     = useState(false);

    // A deep link from the System Monitor's Broken inventory names a curve this
    // page has not loaded yet, so the editor can only be opened once the list
    // arrives. Fired ONCE — the page reloads every time it becomes active
    // again, and without this latch closing the editor would immediately
    // reopen it.
    const openedCidRef = useRef(null);

    // The "Do" group is the schedule-fired watches; they live in the
    // App-owned watch list (kept fresh by the editor's onSaved), like pageWatches.
    const doSchedules = watches.filter(tr => watchFireMode(tr) === 'schedule_do');

    // Reload whenever this page becomes the active (top) pane — covers the
    // initial open and returning from an editor. The page stays mounted while
    // covered so the nav slide transition has both panes to animate.
    useEffect(() => {
        if (active) loadLists();
    }, [active]); // eslint-disable-line

    useEffect(() => {
        if (!openCid || openedCidRef.current === openCid) return;
        const curve = curves.find(c => c.curve_cid === openCid);
        if (!curve) return;                 // not loaded yet, or since deleted
        openedCidRef.current = openCid;
        onOpenCurveEdit?.({ curve });
    }, [openCid, curves]); // eslint-disable-line

    async function loadLists() {
        setListLoading(true);
        setListError(null);
        try {
            const [allow_result, curve_result] = await Promise.all([
                send(COMMANDS.SCHEDULE_ALLOW_GET_ALL),
                send(COMMANDS.CURVE_GET_ALL),
            ]);
            setScheduleAllows(allow_result.schedule_allows || []);
            setCurves(curve_result.curves || []);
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
        if (kind === 'do')    onOpenWatchEdit?.({ intent: 'do' });
        if (kind === 'allow') onOpenScheduleEdit(null);
        if (kind === 'curve') onOpenCurveEdit?.(null);
    }

    async function probeDelete(kind, record) {
        if (deleteProbing) return;
        const spec = DELETE_SPEC[kind];
        setDeleteKind(kind);
        setDeleteTarget(record);
        setDeleteProbing(true);
        try {
            const result = await send(spec.command, {
                [spec.cid_field]: record[spec.cid_field],
                force: false,
            });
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
        const kind = deleteKind;
        const spec = DELETE_SPEC[kind];
        const cid  = deleteTarget?.[spec.cid_field];
        try {
            await send(spec.command, { [spec.cid_field]: cid, force: true });
            if (kind === 'do') {
                updateWatches(prev => prev.filter(tr => tr.watch_cid !== cid));
            } else if (kind === 'allow') {
                setScheduleAllows(prev => prev.filter(s => s.schedule_allow_cid !== cid));
            } else {
                setCurves(prev => prev.filter(c => c.curve_cid !== cid));
            }
        } catch {}
        setDeleteTarget(null);
        setDeleteKind(null);
    }

    // Shared empty/loading/error line for the two fetched lists.
    function listStatus(rows, empty_key) {
        if (listLoading && rows.length === 0) return <p className="status-loading">{t('common.loading')}</p>;
        if (listError)        return <p className="status-error">{listError}</p>;
        if (rows.length === 0) return <p className="status-loading">{t(empty_key)}</p>;
        return null;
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
        const status = listStatus(scheduleAllows, 'schedules.none_allow');
        if (status) return status;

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

    function renderCurves() {
        const status = listStatus(curves, 'schedules.none_curve');
        if (status) return status;

        return curves.map(curve => {
            const key = curve._local_key ?? curve.curve_cid;
            return (
                <div key={key} className="card">
                    <CardCurve
                        curve={curve}
                        send={send}
                        onOpenEdit={c => onOpenCurveEdit({ curve: c })}
                        onDelete={() => probeDelete('curve', curve)}
                        onDuplicate={dup => setCurves(prev => [...prev, dup])}
                    />
                </div>
            );
        });
    }

    function sectionHeader(header_key, hint_key) {
        return (
            <div className="grid-section-header font-lg">
                {t(header_key)}
                <span className="font-sm dim" style={{ display: 'block', fontWeight: 'var(--font-weight-normal)' }}>{t(hint_key)}</span>
            </div>
        );
    }

    return (
        <Page open={open} title={t('nav.schedules')} onClose={onClose} onAdd={() => setChooserOpen(true)}>
            <main className="card-grid">
                {/* ── Do — proactive timed actions ── */}
                {sectionHeader('schedules.do_header', 'schedules.do_hint')}
                {renderDoSchedules()}

                {/* ── Allow — reusable time windows ── */}
                {sectionHeader('schedules.allow_header', 'schedules.allow_hint')}
                {renderWindows()}

                {/* ── Time-Curve — reusable value-by-clock definitions ── */}
                {sectionHeader('schedules.curve_header', 'schedules.curve_hint')}
                {renderCurves()}
            </main>

            {/* New-schedule fork: the three roles time can play */}
            <BottomSheet
                open={chooserOpen}
                title={t('schedules.new_title')}
                options={['do', 'allow', 'curve'].map(kind => ({
                    value: kind,
                    label: (
                        <span className="col gap-xs text-left">
                            <span>{t(`schedules.new_${kind}`)}</span>
                            <span className="font-sm dim">{t(`schedules.new_${kind}_desc`)}</span>
                        </span>
                    ),
                }))}
                onSelect={chooseNew}
                onClose={() => setChooserOpen(false)}
            />

            <ModalConfirm
                open={deleteConfirmOpen}
                title={deleteKind === 'do'    ? t('watches.delete_title')
                     : deleteKind === 'curve' ? t('curves.delete_title')
                     :                          t('schedules.delete_title')}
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
                            {deleteKind === 'curve' && deleteImpacts.services?.length > 0 && (
                                <div style={impactStyle}>
                                    <p><strong>{t('curves.used_by')}</strong></p>
                                    <p>{t('curves.used_by_count', { count: deleteImpacts.services.length })}</p>
                                </div>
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
