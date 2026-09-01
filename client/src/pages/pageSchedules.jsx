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
// One TAB per role, drawn with the shared .tab-bar strip (Devices, Routines,
// Device Catalog). The three used to be one scroll on the argument that seeing
// them side by side is what teaches the difference — but three heterogeneous
// card kinds in one balanced multi-column grid put the next role's header
// halfway down a column of the previous one's cards, and the teaching moved to
// where it is actually needed: the ⓘ in the page header, which names all three
// and says what each is for. That is the app's existing explain-this mechanism
// (helpBody.jsx), so this page invents nothing to carry it.
//
// Each card opens its own full-screen editor. "+" creates for the ACTIVE tab —
// the tab has already declared the kind, so there is no fork to make.

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import IssueCard    from '../parts/issueCard.jsx';
import Page         from '../parts/page.jsx';
import CardCurve    from '../cards/cardCurve.jsx';
import CardScheduleAllow from '../cards/cardScheduleAllow.jsx';
import CardWatch    from '../cards/cardWatch.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import { WatchImpacts } from '../parts/editorFooter.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { watchFireMode } from '../utils/behavior.js';
import { SCHEDULE_ICONS, ICON_SIZE_SM } from '../utils/Icons.jsx';

// One delete flow serves all three kinds — only the command and the cid column
// differ. The impact copy in the modal is the only place they diverge further.
const DELETE_SPEC = {
    do:    { command: COMMANDS.WATCH_DELETE,          cid_field: 'watch_cid' },
    allow: { command: COMMANDS.SCHEDULE_ALLOW_DELETE, cid_field: 'schedule_allow_cid' },
    curve: { command: COMMANDS.CURVE_DELETE,          cid_field: 'curve_cid' },
};

// The three roles, in bar order — also the ⓘ item order, and the `kind` every
// per-kind lookup here is keyed by (DELETE_SPEC, the i18n keys, addNew).
const _TABS = ['do', 'allow', 'curve'];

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

    // The active role. Also what "+" creates and what the ⓘ opens against.
    const [tab, setTab] = useState('do');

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
        setTab('curve');                    // land back on the curve, not on Do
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

    // "+" — the active tab names the kind.
    function addNew(kind) {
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

    return (
        <Page
            open={open}
            title={t('nav.schedules')}
            onClose={onClose}
            onAdd={() => addNew(tab)}
            actions={
                // The three roles are genuinely easy to confuse, and the tab
                // names alone can't say why they differ. This is that sentence,
                // in the mechanism the app already uses for it.
                <HelpButton title={t('help.schedules.title')}>
                    <HelpBody lead={t('help.schedules.lead')}>
                        {_TABS.map(kind => (
                            <HelpItem
                                key={kind}
                                term={t(`schedules.${kind}_header`)}
                                desc={t(`schedules.new_${kind}_desc`)}
                            />
                        ))}
                    </HelpBody>
                </HelpButton>
            }
        >
            <div className="tab-bar" role="tablist">
                {_TABS.map(kind => {
                    const Icon = SCHEDULE_ICONS[kind];
                    return (
                        <button key={kind} role="tab" aria-selected={tab === kind}
                            className={`tab tab-lg ${tab === kind ? 'tab-active' : ''}`}
                            onClick={() => setTab(kind)}>
                            {/* A row inside the button: .tab is a COLUMN, so a
                                bare glyph stacks above the word instead of
                                sitting beside it (pageDevices does the same). */}
                            <span className="row gap-xs">
                                <Icon size={ICON_SIZE_SM} />
                                {t(`schedules.${kind}_header`)}
                            </span>
                        </button>
                    );
                })}
            </div>

            {/* ★ One grid element per tab, owned by that tab alone, inactive
                ones `hidden` rather than unmounted — the pageDevices mechanism,
                for the same reason: .card-grid is a balanced multi-column
                layer that does not fully invalidate when its children are
                swapped underneath it, so a shared grid inherits the previous
                tab's column fragments. Hiding destroys the layout box and
                showing builds a fresh one, and each tab keeps its own scroll
                position for free. Do not collapse these back into one <main>. */}
            <main className="card-grid" hidden={tab !== 'do'}>{renderDoSchedules()}</main>
            <main className="card-grid" hidden={tab !== 'allow'}>{renderWindows()}</main>
            <main className="card-grid" hidden={tab !== 'curve'}>{renderCurves()}</main>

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
                                    records={[...(deleteImpacts.watches ?? []),
                                              ...(deleteImpacts.routines ?? [])]}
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
