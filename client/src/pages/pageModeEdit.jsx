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
// actions — and SHOWS, read-only, everything that uses the mode (Used By). That
// list is the server's (mode.getUsedBy), the same reader the delete confirm
// asks, so the two can never disagree about what a mode is holding up.
//
// Props:
//   open           — whether the page is visible
//   mode           — mode summary to edit (mode_cid null for a new draft)
//   active         — pane-active flag (drives the RoutineList "＋ New …" return)
//   send           — server comms function
//   routines — picker context for the action lists
//   onSaved(mode)  — persist callback; upserts the mode into the parent list
//   onClose()      — dismiss the page (pop the nav stack)
//   navGuardRef    — ref the page populates while dirty so back-navigation prompts
//   showToast      — App toast ("Saved", or why a Save was refused)
//   onCreateRoutine/newRoutineId/onConsumeNewRoutine — RoutineList
//                    "＋ New routine / alert…" flow (from App)
//   onOpenItem     — tap a linked row to open what it runs in its own editor
//                    (from App; routes on the row's kind)
//   watches/devices — for the Used By rows: a watch opens with its record, and
//                    its icon is read from its first source's service
//   onOpenCid      — tap a Used By row (App's navigateToCid)

import { useState, useRef, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import SaveButton from '../parts/buttonSave.jsx';
import Page         from '../parts/page.jsx';
import NameInput    from '../parts/inputName.jsx';
import IconPicker   from '../parts/pickerIcon.jsx';
import RoutineList from '../parts/routineList.jsx';
import LinkRow     from '../parts/rowLink.jsx';
import { getWatchIcon, watchImageMaps } from '../parts/deviceComponents.jsx';
import { ChosenIcon, ModeIcon, RunIcon } from '../utils/Icons.jsx';
import { KIND_LABEL_KEY } from '../utils/behavior.js';
import { routineDisplayName } from '../../../shared/RoutineParam.js';
import { linkedFromAction, linkedSig } from '../parts/routineLink.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { enabledFlag } from '../../../shared/Utils.js';

export default function ModeEditPage({
    open, mode, active, send, routines = [], watches = [], devices = [],
    onSaved, onClose, navGuardRef, showToast,
    onCreateRoutine, newRoutineId,
    onConsumeNewRoutine, onOpenItem, onOpenCid,
}) {
    const { t } = useT();
    const editing = mode ?? { mode_cid: null };
    const cid     = editing.mode_cid;
    const isNew   = !cid;

    // ── Editor state ──────────────────────────────────────────────────────────
    const [nameValue, setNameValue] = useState(editing.name || '');
    const [descValue, setDescValue] = useState(editing.description || '');
    const [iconValue, setIconValue] = useState(editing.icon || null);

    // Linked actions per event (routines are held in the unified `action`
    // table). orig* is the as-loaded snapshot, diffed against on save.
    const [selectActions,   setSelectActions]   = useState([]);
    const [deselectActions, setDeselectActions] = useState([]);
    const [origSelect,      setOrigSelect]      = useState([]);
    const [origDeselect,    setOrigDeselect]    = useState([]);

    const [saving, setSaving] = useState(false);
    const [loaded, setLoaded] = useState(false);

    // MODE_GET_ACTIONS row → RoutineList item. Every action_cid is a 'Rout.…'
    // now, so the prefix no longer decides anything. linkedFromAction mints _key.
    function toLinkedItem(r) {
        return { ...linkedFromAction(r), enabled: enabledFlag(r.enabled) };
    }

    const actionCidOf = (it) => it.routine_cid;

    // Dirty signature — a stable snapshot of every editable field, the parked
    // flag included: switching one entry off is the whole edit in that case, and
    // a signature blind to it leaves Save greyed out.
    const sigOf = (name, desc, icon, sel, desel) => JSON.stringify({
        name:  (name || '').trim(),
        desc:  (desc || '').trim(),
        icon:  icon || null,
        sel:   linkedSig(sel),
        desel: linkedSig(desel),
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

    // ── Used By (read-only) ───────────────────────────────────────────────────
    // Fetched again whenever the page comes back to the top: a row opens the
    // record that uses this mode, and the edit made there may have changed the
    // answer. null = not known (new draft, or the read failed), which hides the
    // section rather than claiming nothing uses the mode.
    const [usedBy, setUsedBy] = useState(null);
    useEffect(() => {
        if (!open || !active || !cid) return;
        let cancelled = false;
        send(COMMANDS.MODE_GET_USED_BY, { mode_cid: cid })
            .then(result => { if (!cancelled) setUsedBy(result); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [open, active, cid]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Save (memory-only edits committed here) ───────────────────────────────
    // Commit one event's linked actions against the as-loaded snapshot: drop what
    // the user removed, then write every row that survives.
    //
    // MODE_ADD_ACTION is an upsert, so the second pass covers new links, moved
    // ones and parked ones alike — the editor no longer has to sort rows into
    // new-vs-existing, nor route order down a command of its own. That split was
    // what left "switched off" with nowhere to go: it is neither an add nor a
    // remove, and a third category would have needed a fourth command.
    async function saveActionDiff(on_event, original, current, mode_cid) {
        const currCids = new Set(current.map(actionCidOf));

        for (const it of original) {
            const action_cid = actionCidOf(it);
            if (!currCids.has(action_cid)) {
                await send(COMMANDS.MODE_REMOVE_ACTION, { mode_cid, action_cid, on_event });
            }
        }
        for (const it of current) {
            await send(COMMANDS.MODE_ADD_ACTION, {
                mode_cid, action_cid: actionCidOf(it), on_event,
                execution_order: it.execution_order,
                enabled:         enabledFlag(it.enabled),
                answer:          it.answer,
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
            saved();
        } catch (e) {
            // Refused: stay, and say why.
            showToast?.(e?.message || t('common.save_failed'));
        }
        finally { setSaving(false); }
    }

    // ── Dirty tracking + unsaved-changes guard ────────────────────────────────
    const currentSig = sigOf(nameValue, descValue, iconValue, selectActions, deselectActions);
    const isDirty = open && loaded && !!nameValue.trim() && currentSig !== loadedSig.current;


    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal, saved } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        showToast, closeOnSave: true,
        bodyKey: 'modeedit.discard_body',
    });


    if (!open) return null;

    // Everything both action lists share: the picker's "＋ New routine / alert…"
    // wiring and the tap that opens an already-linked row.
    const actionListProps = {
        active, onOpenItem,
        onCreateRoutine, newRoutineId,
        onConsumeNewRoutine,
    };

    // A row is tappable only when the client holds the record, since that is
    // what opens it — a watch list this user may not read yields plain rows.
    const { groupImageByCid, serviceImageByEp } = watchImageMaps(devices);
    const watchRow = row => {
        const watch = watches.find(w => w.watch_cid === row.watch_cid);
        return (
            <LinkRow key={row.watch_cid} name={watch?.name ?? row.name}
                icon={getWatchIcon(watch, groupImageByCid, serviceImageByEp)}
                labelKey={KIND_LABEL_KEY[row.kind] ?? KIND_LABEL_KEY.watch}
                onOpen={watch ? () => onOpenCid?.(row.watch_cid) : null} />
        );
    };
    // A routine that ASKS which mode is listed under every mode, its name
    // carrying the "?" that says this mode is one it can be given.
    const routineRow = row => {
        const routine = routines.find(r => r.routine_cid === row.owner_cid);
        const name    = routine?.name ?? row.name;
        return (
            <LinkRow key={row.owner_cid} name={row.asks ? routineDisplayName(name, true) : name}
                icon={routine?.icon ? <ChosenIcon icon={routine.icon} /> : <RunIcon />}
                labelKey={KIND_LABEL_KEY.routine}
                onOpen={routine ? () => onOpenCid?.(row.owner_cid) : null} />
        );
    };
    // A watch or a mode answering "which mode?" with this one switches to it
    // through the routine it runs; the server says which (`kind`).
    const switchRow = row => row.kind === 'watch' || row.kind === 'schedule_do'
        ? watchRow({ watch_cid: row.owner_cid, name: row.name, kind: row.kind })
        : row.kind === 'mode'
            ? <LinkRow key={row.owner_cid} name={row.name} icon={<ModeIcon />}
                  labelKey={KIND_LABEL_KEY.mode} onOpen={null} />
            : routineRow(row);
    const modeName = nameValue.trim() || editing.name || '';
    const usedByGroups = usedBy ? [
        { key: 'watches',  heading: t('modeedit.used_by_watches',  { name: modeName }), rows: usedBy.watches  ?? [], row: watchRow },
        { key: 'switches', heading: t('modeedit.used_by_switches', { name: modeName }), rows: usedBy.switches ?? [], row: switchRow },
        { key: 'checks',   heading: t('modeedit.used_by_checks',   { name: modeName }), rows: usedBy.checks   ?? [], row: routineRow },
        { key: 'others',   heading: t('modeedit.used_by_others'),                       rows: usedBy.others   ?? [], row: routineRow },
    ].filter(group => group.rows.length > 0) : [];

    return (
        <Page open={open} title={isNew ? t('modeedit.title_new') : t('modeedit.title_edit')} onClose={onClose}
            actions={
                <SaveButton onSave={saveEditor} ready={isDirty} saving={saving} />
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

                    {/* Linked actions — the routines, one ordered list per event.
                        `holdable`: these are `action` rows like the watch editor's Run
                        list, so an entry can be parked instead of unlinked and retyped. */}
                    <RoutineList
                        routines={routines}
                        linked={selectActions}
                        label={t('modeedit.on_select')}
                        holdable
                        onChange={setSelectActions}
                        send={send}
                        {...actionListProps}
                    />
                    <RoutineList
                        routines={routines}
                        linked={deselectActions}
                        label={t('modeedit.on_deselect')}
                        holdable
                        onChange={setDeselectActions}
                        send={send}
                        {...actionListProps}
                    />

                    {usedBy && (
                        <div className="separator-line">
                            <div className="section-header">
                                <div className="name font-lg dim">{t('modeedit.used_by')}</div>
                            </div>
                            {usedByGroups.length === 0 && (
                                <p className="detail-empty">{t('modeedit.used_by_none')}</p>
                            )}
                            {usedByGroups.map(group => (
                                <div key={group.key}>
                                    <div className="font-sm dim mt-md">{group.heading}</div>
                                    {group.rows.map(group.row)}
                                </div>
                            ))}
                        </div>
                    )}

                </div>
            </main>

            {dirtyModal}
        </Page>
    );
}
