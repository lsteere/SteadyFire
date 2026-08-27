// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _modeBar.jsx
// ============================================================================
// Home-screen mode bar with an inline edit mode (replaces the old Modes page).
//
//   Normal:  long-press a button = activate/deactivate · pencil = edit mode
//            a mode whose switch is still running its routines pulses; the
//            mode it is replacing stays the active one until they finish
//   Edit:    tap a button = open its editor (pushes the Mode editor page) ·
//            drag = reorder · ⊖ badge = delete · ＋ = add · Done = exit
//
// The bar owns activate/reorder/delete; create/rename + linked actions live in
// the pushed Mode editor page (pageModeEdit).

import { useState, useEffect, useRef } from 'react';
import { COMMANDS }          from '../../../shared/Shared.js';
import { useDragReorder2D }  from '../hooks/useDragReorder2D.js';
import { useLongPress }      from '../hooks/useLongPress.js';
import { getModeIcon, EditIcon, AddIcon, SaveIcon, LogsIcon } from '../utils/Icons.jsx';
import ModalConfirm from './modalConfirm.jsx';
import BottomSheet from './bottomSheet.jsx';
import { EventLogList } from './eventLogSection.jsx';
import { WatchImpacts } from './editorFooter.jsx';
import Gate         from './gate.jsx';
import styles       from './modeBar.module.css';
import { useT }     from '../context/I18nContext.jsx';

// ── ModeButton ───────────────────────────────────────────────────────────────
// Normal mode: long-press activates/deactivates (edit mode via the pencil button).
// Edit mode:   a single tap opens the editor.

function ModeButton({ mode, isActive, isChanging, editMode, onActivate, onDeactivate, onEnterEdit, onOpenEditor }) {
    const icon        = getModeIcon(mode.icon || mode.name);
    const longPress   = useLongPress(() => { isActive ? onDeactivate?.() : onActivate?.(mode.mode_cid); });
    const cls         = `mode-btn${isActive ? ' active' : ''}${isChanging ? ' changing' : ''}`;

    const inner = (
        <>
            {icon && <span className="mode-btn-icon" style={{ '--mode-icon-url': `url("${icon}")` }} aria-hidden="true" />}
            {mode.name}
        </>
    );

    if (editMode) {
        return <button className={cls} onClick={onOpenEditor}>{inner}</button>;
    }
    return <button className={cls} {...longPress}>{inner}</button>;
}

// ── ModeBar ──────────────────────────────────────────────────────────────────

export default function ModeBar({
    modes, activeModeCid, changingModeCid, onModeActivate, onModeDeactivate, onModesChange, send, onOpenModeEdit,
}) {
    const { t } = useT();
    const [editMode,     setEditMode]     = useState(false);
    const [orderedModes, setOrderedModes] = useState(modes || []);

    // The switch log covers EVERY mode at once — one chronology, because the
    // question is "when did the house change, and what changed it", which no
    // single mode can answer on its own. The union is just every mode's cid:
    // events.get already orders a multi-subject query by time.
    const [logOpen, setLogOpen] = useState(false);
    const modeCids = (modes || []).map(m => m.mode_cid).filter(Boolean);

    const [deleteTarget,      setDeleteTarget]      = useState(null);
    const [deleteImpacts,     setDeleteImpacts]     = useState({});
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const deleteProbingRef = useRef(false);

    useEffect(() => { setOrderedModes(modes || []); }, [modes]);

    // Drag-reorder (edit mode only). Long-press a button to lift it, then drag;
    // a quick horizontal swipe just scrolls the bar so off-screen modes stay
    // reachable, and a plain tap opens the editor.
    const dnd = useDragReorder2D('mode-edit-row', (from, to) => {
        setOrderedModes(prev => {
            const arr = [...prev];
            const [moved] = arr.splice(from, 1);
            arr.splice(to, 0, moved);
            const orders = arr.filter(m => m.mode_cid).map((m, idx) => ({ mode_cid: m.mode_cid, sort: idx + 1 }));
            send(COMMANDS.MODE_SAVE_ORDER, { orders })
                .then(() => {
                    const ordered = orders.slice().sort((a, b) => a.sort - b.sort)
                        .map(o => modes.find(m => m.mode_cid === o.mode_cid)).filter(Boolean);
                    onModesChange?.(ordered);
                })
                .catch(() => {});
            return arr;
        });
    });

    // ── CRUD ──────────────────────────────────────────────────────────────────
    // Create/rename + linked actions live in the mode editor page (pageModeEdit);
    // the bar owns only activate/reorder/delete.

    async function handleDeletePress(mode) {
        if (deleteProbingRef.current) return;
        deleteProbingRef.current = true;
        setDeleteTarget(mode);
        try {
            setDeleteImpacts(await send(COMMANDS.MODE_DELETE, { mode_cid: mode.mode_cid, force: false }));
        } catch {
            setDeleteImpacts({ watches: [] });
        } finally {
            deleteProbingRef.current = false;
            setDeleteConfirmOpen(true);
        }
    }

    async function handleDeleteConfirm() {
        setDeleteConfirmOpen(false);
        try {
            await send(COMMANDS.MODE_DELETE, { mode_cid: deleteTarget.mode_cid, force: true });
            onModesChange?.(modes.filter(m => m.mode_cid !== deleteTarget.mode_cid));
        } catch {}
        setDeleteTarget(null);
    }

    // ── Render ──────────────────────────────────────────────────────────────────

    return (
        <>
        {editMode && (
            <div className="font-sm dim" style={{ gridColumn: '1 / -1', columnSpan: 'all', padding: 'var(--space-xs) 0 0' }}>
                long-press to sort
            </div>
        )}
        <div className="mode-bar">
            <span className="mode-bar-label font-md dim">{t('modebar.label')}</span>

            <div className="mode-bar-scroll">
                {orderedModes.map((m, index) => (
                    <div
                        key={m.mode_cid}
                        data-mode-edit-row={index}
                        className={styles.modeSlot}
                        style={editMode ? dnd.getRowStyle(index) : undefined}
                        onPointerDown={editMode ? e => dnd.onPointerDown(e, index) : undefined}
                        onPointerMove={editMode ? dnd.onPointerMove : undefined}
                        onPointerUp={editMode ? dnd.onPointerUp : undefined}
                        onPointerCancel={editMode ? dnd.onPointerCancel : undefined}
                    >
                        {editMode && (
                            <button
                                className={styles.deleteBadge}
                                title={`Delete ${m.name}`}
                                onPointerDown={e => e.stopPropagation()}
                                onClick={e => { e.stopPropagation(); handleDeletePress(m); }}
                            >−</button>
                        )}
                        <ModeButton
                            mode={m}
                            isActive={m.mode_cid === activeModeCid}
                            isChanging={m.mode_cid === changingModeCid}
                            editMode={editMode}
                            onActivate={onModeActivate}
                            onDeactivate={onModeDeactivate}
                            onEnterEdit={() => setEditMode(true)}
                            onOpenEditor={() => onOpenModeEdit(m)}
                        />
                    </div>
                ))}

            </div>

            {/* Trailing controls — fixed (never shrink or scroll away). In edit
                mode the Add button stacks directly above Done. */}
            <div className="col gap-sm shrink-0">
                {editMode && (
                    <button
                        className="btn btn-icon"
                        title={t('modebar.add_mode')}
                        onClick={() => onOpenModeEdit(null)}
                    ><AddIcon /></button>
                )}

                {/* Entering edit mode (reorder/delete/add/open editor) is a step
                    beyond activating — gate it on the editing command in case
                    policy ever splits mode.set from mode.update. */}
                <Gate run={COMMANDS.MODE_UPDATE}>
                    <button
                        className="btn btn-icon"
                        title={editMode ? t('common.done') : t('modebar.edit_modes')}
                        onClick={() => setEditMode(e => !e)}
                    >
                        {editMode ? <SaveIcon /> : <EditIcon />}
                    </button>
                </Gate>

                {/* The switch log. Reading history is a `read`, not an edit, so
                    it is gated on the command that fetches it rather than on
                    the one that changes a mode. */}
                <Gate run={COMMANDS.EVENTS_GET}>
                    <button
                        className="btn btn-icon"
                        title={t('modebar.mode_log')}
                        onClick={() => setLogOpen(true)}
                    ><LogsIcon /></button>
                </Gate>
            </div>

            {/* Content-mode sheet: the same list the device card renders, with
                no card frame — opening it IS the expand.
                ⚠ THE SHEET BODY HAS NO SIDE PADDING, deliberately: a picklist row
                carries its own so its tap highlight can span the full width. Content
                brings its own instead — the same --space-lg the help sheet uses, so
                the two content sheets sit on one margin rather than each picking a
                number. Without it the rows run to the screen edge. */}
            <BottomSheet open={logOpen} title={t('modebar.mode_log')} onClose={() => setLogOpen(false)}>
                <div className="px-lg pb-lg">
                    <EventLogList send={send} cids={modeCids} />
                </div>
            </BottomSheet>

            <ModalConfirm
                open={deleteConfirmOpen}
                title={t('modebar.delete_title')}
                body={
                    <>
                        <p>{t('modebar.delete_q1')}<strong>{deleteTarget?.name}</strong>{t('modebar.delete_q2')}</p>
                        <WatchImpacts
                            watches={deleteImpacts.watches}
                            soleHeading={t('modebar.impact_sole')}
                            sharedHeading={t('modebar.impact_shared')}
                        />
                    </>
                }
                confirmLabel={t('common.delete')}
                danger
                onConfirm={handleDeleteConfirm}
                onCancel={() => { setDeleteConfirmOpen(false); setDeleteTarget(null); }}
            />
        </div>
        </>
    );
}
