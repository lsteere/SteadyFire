// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageRoutines.jsx
// ============================================================================
// Full-screen overlay for managing routines. Each card is a summary that opens
// the full-screen editor page (pageRoutineEdit.jsx) via onOpenRoutineEdit.
//
// Two tabs: User Created / System. A system routine is one carrying a
// system_key — the fourteen that migration 2036 converted from alerts and that
// HealthMonitor, SyncService and the fault handler reach BY NAME. They are the
// same set the server refuses to delete, for the same reason.

import { useState, useEffect, useRef, useMemo } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import IssueCard from '../parts/_issueCard.jsx';
import Page            from '../parts/_page.jsx';
import styles          from './pageRoutines.module.css';
// Shared tab-strip styles (same reuse as pageDevices / pageDeviceCatalog).
import tabStyles       from './pageServiceDetail.module.css';
import CardRoutine from '../cards/cardRoutine.jsx';
import ModalConfirm    from '../parts/_modalConfirm.jsx';
import { useRoutineRun } from '../parts/_routineValue.jsx';
import { useT }        from '../context/I18nContext.jsx';
import { isSystemRoutine } from '../utils/behavior.js';

// ── Component ─────────────────────────────────────────────────────────────────

export default function RoutineManagerPage({ open, onClose, send, devices, routines = [], onRoutinesChange, onOpenRoutineEdit }) {
    const { t, tError } = useT();
    const setRoutines = onRoutinesChange ?? (() => {});
    const [listLoading, setListLoading] = useState(false);
    const [listError,   setListError]   = useState(null);
    const [watches,    setWatches]    = useState([]);

    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [deleteImpacts,     setDeleteImpacts]     = useState({});
    const [deleteTarget,      setDeleteTarget]      = useState(null);
    const [deleteProbing,     setDeleteProbing]     = useState(false);

    const [runMsg, setRunMsg] = useState(null);
    const runMsgTimerRef = useRef(null);

    // Auto-dismiss run message after 4 s (but not while still "Running…")
    useEffect(() => {
        if (!runMsg || runMsg.endsWith('…')) return;
        clearTimeout(runMsgTimerRef.current);
        runMsgTimerRef.current = setTimeout(() => setRunMsg(null), 4000);
        return () => clearTimeout(runMsgTimerRef.current);
    }, [runMsg]);

    useEffect(() => {
        if (!open) {
            setListError(null);
            setRunMsg(null);
        } else {
            loadRoutines();
            send(COMMANDS.WATCH_GET_ALL).then(r => setWatches(r.watches || [])).catch(() => {});
        }
    }, [open]); // eslint-disable-line

    // ── Data loading ─────────────────────────────────────────────────────────

    async function loadRoutines() {
        setListLoading(true);
        setListError(null);
        try {
            const result = await send(COMMANDS.ROUTINE_GET_ALL);
            setRoutines(result.routines || []);
        } catch (e) {
            setListError(e.message);
        } finally {
            setListLoading(false);
        }
    }

    // ── List routines ─────────────────────────────────────────────────────────

    // ⚠ A REFUSED PROBE MUST NOT OPEN THE CONFIRM. Both halves of this flow used
    // to swallow every error: the probe caught the refusal and opened an
    // ordinary "Delete this routine?" dialog with an empty impact list, and the
    // confirmed delete caught the SAME refusal and said nothing. A system
    // routine could therefore be swiped, confirmed, and left exactly where it
    // was, with no message anywhere — the gesture looked like it worked.
    //
    // The card no longer offers the gesture at all, which is the real fix. This
    // is the second line: a client running older code, or any other reason the
    // server says no, now produces a sentence instead of a shrug. The probe is
    // what learns whether the delete is possible, so a probe that fails is an
    // answer — never a reason to ask the question anyway.
    function reportError(err) {
        setRunMsg(err?.code ? tError(err) : t('common.error', { error: err?.message ?? '' }));
    }

    async function handleDeletePress(auto) {
        if (deleteProbing) return;
        setDeleteProbing(true);
        try {
            const result = await send(COMMANDS.ROUTINE_DELETE, { routine_cid: auto.routine_cid, force: false });
            setDeleteTarget(auto);
            setDeleteImpacts(result);
            setDeleteConfirmOpen(true);
        } catch (err) {
            reportError(err);
        } finally {
            setDeleteProbing(false);
        }
    }

    async function handleDeleteConfirm() {
        setDeleteConfirmOpen(false);
        try {
            await send(COMMANDS.ROUTINE_DELETE, { routine_cid: deleteTarget.routine_cid, force: true });
            setRoutines(prev => prev.filter(r => r.routine_cid !== deleteTarget.routine_cid));
        } catch (err) {
            reportError(err);
        }
        setDeleteTarget(null);
    }

    async function doRun(routine_cid, dryRun, value) {
        setRunMsg(dryRun ? t('routines.running_dry') : t('routines.running'));
        try {
            await send(dryRun ? COMMANDS.ROUTINE_DRY_RUN : COMMANDS.ROUTINE_RUN,
                       value === undefined ? { routine_cid } : { routine_cid, value });
            setRunMsg(dryRun ? t('routines.dry_started') : t('routines.started'));
        } catch (err) {
            setRunMsg(t('common.error', { error: err.message }));
        }
    }

    // Asks for the routine's value first when it has one; `runPrompt` is the
    // modal that does the asking and is rendered below.
    const { runRoutine, prompt: runPrompt } = useRoutineRun(send, routines, doRun);

    // ── User Created / System ────────────────────────────────────────────────
    // Defaults to 'user': the list belongs to the person, and the fourteen
    // system routines are reference material they can adjust, not their work.
    const [tab, setTab] = useState('user');
    const visibleRoutines = useMemo(
        () => routines.filter(r => (tab === 'system') === isSystemRoutine(r)),
        [routines, tab]);

    // ── Render ────────────────────────────────────────────────────────────────

    function renderList() {
        if (listLoading && routines.length === 0) return <p className="status-loading">{t('common.loading')}</p>;
        if (listError)   return <p className="status-error">{listError}</p>;

        return (
            <>
                {runMsg && (
                    <div className={styles.runMsg}>
                        {runMsg}
                        <button className={styles.runMsgDismiss} onClick={() => setRunMsg(null)}>✕</button>
                    </div>
                )}

                {/* ★ SYSTEM ROUTINES ARE NOT THINGS ANYONE HAND-AUTHORED. Migration
                    2036 converted the eighteen alerts, so fourteen routines
                    named by HealthMonitor and SyncService now sit in this list
                    beside the ones the user wrote — a page that was twelve
                    entries became thirty overnight. The tab is what keeps
                    "the things I made" findable.

                    system_key is the whole test, and it is the same field that
                    makes them undeletable: what the server reaches by name is
                    exactly what the user did not create. Reuses the shared tab
                    strip, like pageDevices — no new classes. */}
                <div className={tabStyles.tabBar} role="tablist">
                    {['user', 'system'].map(k => (
                        <button key={k} role="tab" aria-selected={tab === k}
                            className={`${tabStyles.tab} ${tabStyles.tabLg} ${tab === k ? 'tab-active' : ''}`}
                            onClick={() => setTab(k)}>
                            {t(`routines.tab_${k}`)}
                        </button>
                    ))}
                </div>

                {visibleRoutines.length === 0 && (
                    <p className="status-loading">
                        {routines.length === 0 ? t('routines.none') : t(`routines.none_${tab}`)}
                    </p>
                )}

                {visibleRoutines.map((auto) => {
                    const key = auto._local_key ?? auto.routine_cid;
                    return (
                        <IssueCard key={key} record={auto} devices={devices} routines={routines}>
                            <CardRoutine
                                auto={auto}
                                send={send}
                                watches={watches}
                                onOpenEdit={onOpenRoutineEdit}
                                onDelete={cid => { const r = routines.find(x => x.routine_cid === cid); if (r) handleDeletePress(r); }}
                                onRun={(cid, dryRun) => runRoutine(cid, dryRun)}
                                onDuplicate={dup => setRoutines(prev => [...prev, dup])}
                                onUpdate={updated => setRoutines(prev => prev.map(r =>
                                    r === auto || r.routine_cid === updated.routine_cid
                                        ? { ...updated, _local_key: r._local_key ?? updated.routine_cid } : r
                                ))}
                            />
                        </IssueCard>
                    );
                })}
            </>
        );
    }

    return (
        <Page open={open} title={t('nav.routines')} onClose={onClose} onAdd={() => onOpenRoutineEdit(null)}>
            <main className="card-grid">
                {renderList()}
            </main>

            <ModalConfirm
                open={deleteConfirmOpen}
                title={t('routines.delete_title')}
                body={(() => {
                    const impactStyle = { marginTop: 'var(--space-md)', fontSize: 'var(--font-size-md)', color: 'var(--text-muted)' };
                    return (
                        <>
                            <p>{t('common.delete_q1')}<strong>{deleteTarget?.name}</strong>{t('common.delete_q2')}</p>
                            {deleteImpacts.watches?.length > 0 && (
                                <div style={impactStyle}>
                                    <p><strong>{t('routines.fired_by_watches')}</strong></p>
                                    <ul>{deleteImpacts.watches.map(tr => <li key={tr.watch_cid}>{tr.name}</li>)}</ul>
                                </div>
                            )}
                            {deleteImpacts.routines?.length > 0 && (
                                <div style={impactStyle}>
                                    <p><strong>{t('routines.called_by')}</strong></p>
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

            {/* Running a parameterized routine by hand asks its question first,
                with the same control every other caller gets. */}
            {runPrompt}
        </Page>
    );
}
