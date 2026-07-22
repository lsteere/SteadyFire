// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageModeEdit.jsx
// ============================================================================
// Full-screen mode editor page. Pushed onto the nav stack to add a new mode or
// edit an existing one. Follows the same standalone-editor pattern as the
// routine/watch editors (no card chrome, no Cancel button, a single primary
// Save, and a dirty-guard back-navigation prompt) so the "＋ New routine /
// alert…" flow can push those editors on top and have them cover this page
// cleanly. Replaces the former CardMode-based wrapper.
//
// List management (activate / reorder / delete) stays in ModeBar on Home; this
// page only edits one mode's name, description, and linked select/deselect
// actions.
//
// Props:
//   open           — whether the page is visible
//   mode           — mode summary to edit (mode_cid null for a new draft)
//   active         — pane-active flag (drives the RoutineList "＋ New …" return)
//   send           — server comms function
//   routines, alerts — picker context for the action lists
//   onSaved(mode)  — persist callback; upserts the mode into the parent list
//   onClose()      — dismiss the page (pop the nav stack)
//   navGuardRef    — ref the page populates while dirty so back-navigation prompts
//   onCreateRoutine/onCreateAlert/newRoutineId/newAlertId/onConsume* — RoutineList
//                    "＋ New routine / alert…" flow (from App)

import { useState, useRef, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { parseId, ENTITY }  from '../../../shared/cid.js';
import { SaveIcon } from '../utils/Icons.jsx';
import Page         from './_page.jsx';
import NameInput    from './_nameInput.jsx';
import IconPicker   from './_iconPicker.jsx';
import RoutineList  from './_routineList.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import { useT }     from '../context/I18nContext.jsx';

export default function ModeEditPage({
    open, mode, active, send, routines = [], alerts = [],
    onSaved, onClose, navGuardRef,
    onCreateRoutine, onCreateAlert, newRoutineId, newAlertId,
    onConsumeNewRoutine, onConsumeNewAlert,
}) {
    const { t } = useT();
    const editing = mode ?? { mode_cid: null };
    const cid     = editing.mode_cid;
    const isNew   = !cid;

    // ── Editor state ──────────────────────────────────────────────────────────
    const [nameValue, setNameValue] = useState(editing.name || '');
    const [descValue, setDescValue] = useState(editing.description || '');
    const [iconValue, setIconValue] = useState(editing.icon || null);

    // Linked actions per event (routines + alerts share the unified `action`
    // table). orig* is the as-loaded snapshot, diffed against on save.
    const [selectActions,   setSelectActions]   = useState([]);
    const [deselectActions, setDeselectActions] = useState([]);
    const [origSelect,      setOrigSelect]      = useState([]);
    const [origDeselect,    setOrigDeselect]    = useState([]);

    const [saving, setSaving] = useState(false);
    const [loaded, setLoaded] = useState(false);

    const keyRef  = useRef(0);
    const nextKey = () => `ma-${++keyRef.current}`;

    // MODE_GET_ACTIONS row → kind-tagged RoutineList item. The kind comes from
    // the action_cid prefix (routine vs alert).
    function toLinkedItem(r) {
        const base = { name: r.name, execution_order: r.execution_order, _key: nextKey() };
        return parseId(r.action_cid).type_id === ENTITY.ALERT
            ? { ...base, kind: 'alert',   alert_id:    r.action_cid }
            : { ...base, kind: 'routine', routine_cid: r.action_cid };
    }

    const actionCidOf = (it) => (it.kind === 'alert' ? it.alert_id : it.routine_cid);

    // Dirty signature — a stable snapshot of every editable field.
    const sigOf = (name, desc, icon, sel, desel) => JSON.stringify({
        name:  (name || '').trim(),
        desc:  (desc || '').trim(),
        icon:  icon || null,
        sel:   sel.map(it   => [it.kind ?? 'routine', actionCidOf(it)]),
        desel: desel.map(it => [it.kind ?? 'routine', actionCidOf(it)]),
    });
    const loadedSig = useRef('');

    // ── Load linked actions on open (edit only) ───────────────────────────────
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        (async () => {
            let sel = [], desel = [];
            if (cid) {
                try {
                    const result = await send(COMMANDS.MODE_GET_ACTIONS, { mode_cid: cid });
                    const rows = (result.actions || []).sort((a, b) => a.execution_order - b.execution_order);
                    sel   = rows.filter(r => r.on_event === 'select').map(toLinkedItem);
                    desel = rows.filter(r => r.on_event === 'deselect').map(toLinkedItem);
                } catch {}
            }
            if (cancelled) return;
            setSelectActions(sel);   setOrigSelect(sel);
            setDeselectActions(desel); setOrigDeselect(desel);
            loadedSig.current = sigOf(editing.name || '', editing.description || '', editing.icon || null, sel, desel);
            setLoaded(true);
        })();
        return () => { cancelled = true; };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Save (memory-only edits committed here) ───────────────────────────────
    // Diff linked actions for one event against the as-loaded snapshot. For a
    // brand-new mode, `original` is empty so every item is an add.
    async function saveActionDiff(on_event, original, current, mode_cid) {
        const origMap = new Map(original.map(it => [actionCidOf(it), it]));
        const currMap = new Map(current.map(it  => [actionCidOf(it), it]));

        for (const [action_cid] of origMap) {
            if (!currMap.has(action_cid)) {
                await send(COMMANDS.MODE_REMOVE_ACTION, { mode_cid, action_cid, on_event });
            }
        }
        for (const [action_cid, item] of currMap) {
            if (!origMap.has(action_cid)) {
                await send(COMMANDS.MODE_ADD_ACTION, { mode_cid, action_cid, on_event, execution_order: item.execution_order });
            }
        }
        const reordered = current.filter(it => {
            const orig = origMap.get(actionCidOf(it));
            return orig && orig.execution_order !== it.execution_order;
        });
        if (reordered.length > 0) {
            await send(COMMANDS.MODE_REORDER_ACTIONS, {
                items: current
                    .filter(it => origMap.has(actionCidOf(it)))
                    .map(it => ({ mode_cid, action_cid: actionCidOf(it), on_event, execution_order: it.execution_order })),
            });
        }
    }

    async function saveEditor() {
        const name = nameValue.trim();
        if (!name) return;
        const description = descValue.trim() || null;
        setSaving(true);
        try {
            const result = cid
                ? await send(COMMANDS.MODE_UPDATE, { mode_cid: cid, name, description, icon: iconValue || null })
                : await send(COMMANDS.MODE_CREATE, { name, description, icon: iconValue || null });
            const savedMode = result.mode;
            const savedCid  = savedMode.mode_cid;
            await saveActionDiff('select',   cid ? origSelect   : [], selectActions,   savedCid);
            await saveActionDiff('deselect', cid ? origDeselect : [], deselectActions, savedCid);
            onSaved?.(savedMode);
            if (navGuardRef) navGuardRef.current = null;   // saved — bypass the dirty guard
            onClose();
        } catch { /* leave the editor open on failure */ }
        finally { setSaving(false); }
    }

    // ── Dirty tracking + unsaved-changes guard ────────────────────────────────
    const currentSig = sigOf(nameValue, descValue, iconValue, selectActions, deselectActions);
    const isDirty = open && loaded && !!nameValue.trim() && currentSig !== loadedSig.current;
    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

    const [discardOpen, setDiscardOpen] = useState(false);

    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.
    const pendingNavRef = useRef(null);

    // Gated on `active` (top page), not just `open`: when a sub-editor (e.g.
    // "＋ New …") is pushed on top, this page stays mounted but must release the
    // shared guard so the sub-editor's own back/close works.
    useEffect(() => {
        if (!open || !active || !navGuardRef) return;
        navGuardRef.current = (proceed) => {
            if (!isDirtyRef.current) return true;
            pendingNavRef.current = proceed ?? null;
            setDiscardOpen(true);
            return false;
        };
        const onBeforeUnload = (e) => { if (isDirtyRef.current) { e.preventDefault(); e.returnValue = ''; } };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => { navGuardRef.current = null; window.removeEventListener('beforeunload', onBeforeUnload); };
    }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps

    function confirmDiscard() {
        setDiscardOpen(false);
        if (navGuardRef) navGuardRef.current = null;
        const proceed = pendingNavRef.current;
        pendingNavRef.current = null;
        if (proceed) proceed(); else onClose();
    }

    if (!open) return null;

    // Shared "＋ New routine / alert…" wiring spread into both action lists.
    const newActionProps = {
        alerts, active,
        onCreateRoutine, onCreateAlert, newRoutineId, newAlertId,
        onConsumeNewRoutine, onConsumeNewAlert,
    };

    return (
        <Page open={open} title={isNew ? t('modeedit.title_new') : t('modeedit.title_edit')} onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={saveEditor} disabled={saving || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <main className="card-grid">
                <div className="editor-content">
                    {/* Name + description */}
                    <div className="separator-line">
                        <div className="field">
                            <NameInput value={nameValue} onChange={setNameValue} placeholder={t('modeedit.name_label')} autoFocus={isNew} />
                        </div>
                        <div className="field">
                            <NameInput value={descValue} onChange={setDescValue} size="md" placeholder={t('common.description_optional')} />
                        </div>
                    </div>

                    <IconPicker value={iconValue} onChange={setIconValue} label={t('modeedit.icon_label')} />

                    {/* Linked actions — routines + alerts, one ordered list per event */}
                    <RoutineList
                        routines={routines}
                        linked={selectActions}
                        label={t('modeedit.on_select')}
                        onChange={setSelectActions}
                        {...newActionProps}
                    />
                    <RoutineList
                        routines={routines}
                        linked={deselectActions}
                        label={t('modeedit.on_deselect')}
                        onChange={setDeselectActions}
                        {...newActionProps}
                    />

                </div>
            </main>

            <ModalConfirm
                open={discardOpen}
                title={t('common.discard_title')}
                body={t('modeedit.discard_body')}
                confirmLabel={t('common.discard')}
                danger
                onConfirm={confirmDiscard}
                onCancel={() => { pendingNavRef.current = null; setDiscardOpen(false); }}
            />
        </Page>
    );
}
