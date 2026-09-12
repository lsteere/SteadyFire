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

import { useState, useEffect, useMemo } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import IssueCard from '../parts/issueCard.jsx';
import Page            from '../parts/page.jsx';
// Shared tab-strip styles (same reuse as pageDevices / pageDeviceCatalog).
import CardRoutine from '../cards/cardRoutine.jsx';
import { useDeleteConfirm, ImpactList } from '../parts/editorFooter.jsx';
import { useRoutineRun } from '../parts/routineValue.jsx';
import { useT }        from '../context/I18nContext.jsx';
import { isSystemRoutine } from '../utils/behavior.js';
import { useUser } from '../context/UserContext.js';

// ── Component ─────────────────────────────────────────────────────────────────

export default function RoutineManagerPage({ open, onClose, send, devices, routines = [], onRoutinesChange, onOpenRoutineEdit, showToast }) {
    const { t } = useT();
    const { user } = useUser();
    const setRoutines = onRoutinesChange ?? (() => {});
    const [listLoading, setListLoading] = useState(false);
    const [listError,   setListError]   = useState(null);
    const [watches,    setWatches]    = useState([]);

    // Probe → confirm → delete, shared with every other surface that deletes a
    // record (useDeleteConfirm owns the refused-probe rule this page wrote).
    const { requestDelete, confirmModal } = useDeleteConfirm({
        send,
        resolve: auto => ({ command: COMMANDS.ROUTINE_DELETE, idParams: { routine_cid: auto.routine_cid } }),
        title:   t('routines.delete_title'),
        onError: showToast,
        onDeleted: auto => setRoutines(prev => prev.filter(r => r.routine_cid !== auto.routine_cid)),
        renderImpacts: impacts => (
            <>
                <ImpactList heading={t('routines.fired_by_watches')}
                            items={impacts.watches}  keyOf={x => x.watch_cid} />
                <ImpactList heading={t('routines.run_by_modes')}
                            items={impacts.modes}    keyOf={x => x.mode_cid} />
                <ImpactList heading={t('routines.called_by')}
                            items={impacts.routines} keyOf={x => x.routine_cid} />
            </>
        ),
    });

    useEffect(() => {
        if (!open) {
            setListError(null);
        } else {
            loadRoutines();
            // This page is open to every signed-in user, but watch.getAll needs
            // watch.author — without the gate a read-only session asks on every
            // open and has the refusal swallowed. The list only feeds the "fired
            // by" line, which such a user cannot act on anyway.
            if (canRun(user, COMMANDS.WATCH_GET_ALL)) {
                send(COMMANDS.WATCH_GET_ALL).then(r => setWatches(r.watches || [])).catch(() => {});
            }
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

    // Asks for the routine's value first when it has one, runs it, and reports
    // the outcome through the toast; `runPrompt` is the modal that does the
    // asking and is rendered below.
    const { runRoutine, prompt: runPrompt } = useRoutineRun(send, routines, showToast);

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
                {/* ★ SYSTEM ROUTINES ARE NOT THINGS ANYONE HAND-AUTHORED. Migration
                    2036 converted the eighteen alerts, so fourteen routines
                    named by HealthMonitor and SyncService now sit in this list
                    beside the ones the user wrote — a page that was twelve
                    entries became thirty overnight. The tab is what keeps
                    "the things I made" findable.

                    system_key is the whole test, and it is the same field that
                    makes them undeletable: what the server reaches by name is
                    exactly what the user did not create. */}
                <div className="tab-bar" role="tablist">
                    {['user', 'system'].map(k => (
                        <button key={k} role="tab" aria-selected={tab === k}
                            className={`tab tab-lg ${tab === k ? 'tab-active' : ''}`}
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
                                onDelete={cid => { const r = routines.find(x => x.routine_cid === cid); if (r) requestDelete(r); }}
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

            {confirmModal}

            {/* Running a parameterized routine by hand asks its question first,
                with the same control every other caller gets. */}
            {runPrompt}
        </Page>
    );
}
