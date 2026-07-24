// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageRoutineEdit.jsx
// ============================================================================
// Full-screen routine editor page. Pushed onto the nav stack to add a new
// routine or edit an existing one; replaces the old inline card drawer in
// cardRoutine.jsx. Loads the routine (and its watch links) when opened, and
// self-loads the watch/group context the action picker needs.
//
// Props:
//   open             — whether the page is visible
//   auto             — routine summary to edit (routine_cid null = new draft)
//   send             — server comms function
//   devices, endpoints — context for the action service/group picker
//   routines         — full routine list for the run_routine picker
//   favorites, onToggleFavorite — favorite star for the routine
//   onSaved(routine) — persist callback; upserts the routine into the parent list
//   onClose()        — dismiss the page (pop the nav stack)
//   navGuardRef      — ref the page populates while dirty so back-navigation prompts

import { CancelIcon, SaveIcon, DragIcon, FavoriteButton, AddIcon, ModeGlyph } from '../utils/Icons.jsx';
import { deviceOrGroupOption, byDeviceName, ServiceOptionLabel, getWatchIcon } from './_deviceComponents.jsx';
import { useState, useRef, useEffect } from 'react';
import { COMMANDS, formatPascalCase } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { deviceNameFromCid, qualifyLabel } from '../utils/helpers.js';
import { useDragReorder } from '../hooks/useDragReorder.js';
import styles from './pageRoutineEdit.module.css';
import Page         from './_page.jsx';
import NameInput    from './_nameInput.jsx';
import AutoTextarea from './_autoTextarea.jsx';
import BottomSheet, { newItemOption } from './_bottomSheet.jsx';
import ModalConfirm  from './_modalConfirm.jsx';
import EditorFooter, { ImpactList } from './_editorFooter.jsx';
import DisabledBanner  from './_disabledBanner.jsx';
import SwipeRow from './_swipeRow.jsx';
import { useT }      from '../context/I18nContext.jsx';
import { useLabel }  from '../context/LabelContext.jsx';

const { COMMAND_GET_ARG_SCHEMA, ROUTINE_GET_ENDPOINT_ACTIONS, ROUTINE_GET_GROUP_ACTIONS, ROUTINE_GET_WATCHES, WATCH_GET, WATCH_UPDATE } = COMMANDS;

// ── Helpers ───────────────────────────────────────────────────────────────────

// Translation keys for stored action types (resolved with t() at each use).
const ACTION_TYPE_LABEL_KEYS = {
    command:           'routineedit.type_control',
    write_attribute:   'routineedit.type_control',  // same label — kind is the internal fork
    delay:             'routineedit.type_delay',
    run_routine:       'routineedit.type_run_routine',
    alert:             'routineedit.type_alert',
    // set_mode / clear_mode share one "Change Mode" picker entry (value
    // 'set_mode'); the "Clear active mode" sentinel row forks to clear_mode at save.
    set_mode:          'routineedit.type_set_mode',
    clear_mode:        'routineedit.type_set_mode',
};

// Types shown in the action type picker. "Send a Message" was retired — App
// Notification is now a channel of the Alert action.
const ACTION_TYPE_OPTIONS = [
    'command', 'delay', 'run_routine', 'alert', 'set_mode',
];

// Sentinel option values for the "＋ New …" rows in their pickers.
const ADD_WATCH = '__add_watch__';
const ADD_ALERT = '__add_alert__';

// Sentinel mode-picker value: deactivate the current mode with no replacement
// (stored as a clear_mode action rather than set_mode).
const CLEAR_MODE = '__clear_mode__';

function tryParse(json) {
    if (!json) return {};
    try { return JSON.parse(json); } catch { return {}; }
}

// Convert PascalCase / camelCase to readable words: "MoveToLevel" → "Move to Level"
function toWords(str) {
    if (!str) return '';
    return str
        .replace(/([A-Z])/g, ' $1')
        .replace(/^\s/, '')
        .replace(/^(.)/, s => s.toUpperCase());
}


// Options:
//   labelFor    — (target_cid) => useLabel().fromCid() parsed parts; appends the
//                 device's location ("Lamp (Kitchen)") so identical devices in
//                 different rooms stay apart. Falls back to the base name.
//   deviceFirst — put the device before the action ("Lamp (Kitchen) — On"
//                 instead of "On — Lamp (Kitchen)").
function actionSummary(action, devices, routines, groups, alerts, modes, { labelFor = null, deviceFirst = false } = {}, t) {
    function targetLabel() {
        if (action.target_cid?.startsWith('Group.')) {
            return (groups || []).find(g => g.cluster_group_cid === action.target_cid)?.name ?? action.target_cid;
        }
        const parsed   = labelFor?.(action.target_cid);
        const device   = parsed?.label || deviceNameFromCid(action.target_cid, devices);
        return qualifyLabel(device, parsed?.location);
    }

    function compose(verb, detail) {
        const suffix = detail ? ` (${detail})` : '';
        return deviceFirst
            ? `${targetLabel()} — ${verb}${suffix}`
            : `${verb} — ${targetLabel()}${suffix}`;
    }

    switch (action.action_type) {
        case 'write_attribute': {
            const attrName = toWords(action.command || 'Attribute');
            const p        = tryParse(action.params);
            const dispVal  = p.value !== undefined ? String(p.value) : '?';
            return compose(t('routineedit.summary_set', { attr: attrName }), dispVal);
        }
        case 'command': {
            const cmd     = toWords(action.command || '?');
            const p       = tryParse(action.params);
            const entries = Object.entries(p);
            const paramStr = entries.map(([k, v]) => {
                const vStr = (v && typeof v === 'object' && Array.isArray(v.curve)) ? t('curve.mode_by_time') : v;
                return `${toWords(k)}: ${vStr}`;
            }).join(', ');
            return compose(cmd, paramStr);
        }
        case 'delay': {
            const s = (action.delay_ms ?? 0) / 1000;
            return t('routineedit.summary_wait', { count: s });
        }
        case 'run_routine': {
            const target = routines?.find(r => r.routine_cid === action.target_routine_cid);
            return t('routineedit.summary_run', { name: target?.name ?? action.target_routine_cid ?? '?' });
        }
        case 'alert': {
            const p = tryParse(action.params);
            const target = (alerts || []).find(a => a.alert_id === p.alert_id);
            return t('routineedit.summary_alert', { name: target?.name ?? p.alert_id ?? '?' });
        }
        case 'set_mode': {
            const p = tryParse(action.params);
            const target = (modes || []).find(m => m.mode_cid === p.mode_cid);
            return t('routineedit.summary_set_mode', { name: target?.name ?? p.mode_cid ?? '?' });
        }
        case 'clear_mode':
            return t('routineedit.summary_clear_mode');
        default: return action.action_type ?? t('routineedit.unknown_action');
    }
}

// Auto-generated description — rebuilt from the action list on every save so
// it always reflects the current configuration (there is no manual description
// field). Same pattern as the watch editor's buildDescription.
function buildDescription(actions, devices, routines, groups, alerts, modes, t, labelFor = null) {
    if (!actions || actions.length === 0) return null;
    return actions.map(a => actionSummary(a, devices, routines, groups, alerts, modes, { labelFor }, t)).join(' → ');
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function RoutineEditPage({
    open, auto, send, devices, endpoints, routines, favorites, onToggleFavorite, onSaved, onClose, onDeleted, navGuardRef, hideWatches = false,
    // Soft anchor: when a routine is authored from a service's "Control" lens,
    // open the first action pre-targeted to that service (endpoint_cid) so the
    // user only picks the command — the routine then acts on the service, which
    // is what makes it show up under that service's Control lens.
    presetTarget = null,
    // "＋ New …" picker flows. `active` is the pane-active flag from renderPage;
    // the return effects only fire when this page is back on top.
    active,
    onCreateWatch, newWatchId, onConsumeNewWatch,
    onCreateAlert, newAlertId, onConsumeNewAlert,
    // Opens the watch editor — a "Run by" row is a watch, so tapping it edits
    // that watch (not the service the watch happens to listen to).
    onOpenWatchEdit,
    // Saving a "Run by" change edits the WATCHES that run this routine (their
    // routine_cids), so push the refreshed watch list back to App — the
    // behaviors page derives its Controls lens from that shared state and would
    // otherwise stay stale until a full reload.
    onWatchesChange,
}) {
    const { t } = useT();
    const { fromCid, service: labelService } = useLabel();
    const isNew = !auto?.routine_cid;

    // ── Self-loaded picker context ───────────────────────────────────────────
    // Watches (for the "Fired by" picker + name) and groups (for the action
    // device/group picker) load on open.
    const [watches, setWatches] = useState([]);
    const [groups,   setGroups]   = useState([]);
    const [modes,    setModes]    = useState([]);   // for the Change Mode action picker

    // Representative service icon per group, read from the synthetic is_group
    // device DEVICE_GET_ALL emits alongside real devices. Shared by the action
    // picker and the Fired-by watch icons.
    const groupIconByCid = new Map((devices || []).filter(d => d.is_group).map(d => [d.device_cid, d.services?.[0]?.icon_name ?? null]));
    // Service-type icon per endpoint — resolves a watch source's device image.
    const serviceIconByEp = new Map((devices || []).flatMap(d => (d.services || []).map(s => [s.endpoint_cid, s.icon_name ?? null])));

    // Flat action-target list: ONE entry per commandable SERVICE (labelled
    // "Service (Location)" via the shared resolver) plus each commandable group.
    // The picker selects a service directly — no device→service two-step — so every
    // option matches the resolved labels in the action summaries and elsewhere.
    const routineSources = (() => {
        const commandableEpCids = new Set(
            (endpoints || [])
                .filter(ep => ep.has_commands && ep.status !== 3)
                .map(ep => ep.endpoint_cid)
        );
        const out = [];
        for (const d of (devices || [])) {
            if (d.is_bridge || d.is_group || d.is_kit) continue;
            for (const s of (d.services || [])) {
                if (!commandableEpCids.has(s.endpoint_cid)) continue;
                // Picklist rows show the full location path (not the minimal suffix).
                const { label, location } = labelService(s, d, { fullPath: true });
                out.push({ node_cid: d.node_cid, endpoint_cid: s.endpoint_cid, name: label, location, icon_name: s.icon_name ?? null });
            }
        }
        for (const g of (groups || [])) {
            if (!g.has_commands) continue;
            out.push({ is_group: true, cluster_group_cid: g.cluster_group_cid, name: g.name, icon_name: groupIconByCid.get(g.cluster_group_cid) ?? null });
        }
        return out.sort(byDeviceName);
    })();

    // ── Editor state ─────────────────────────────────────────────────────────
    const [editAuto,    setEditAuto]    = useState(isNew ? auto : null);
    const [editActions, setEditActions] = useState([]);

    // Enabled is held locally, not read off the `auto` prop at save time: the
    // in-editor toggle writes through immediately (ROUTINE_TOGGLE), so the prop
    // goes stale and saving would silently re-enable a just-disabled routine.
    // Refreshed from the server's copy by the load effect below.
    const [enabled, setEnabled] = useState(auto?.enabled !== 0);

    const actionKeyRef = useRef(0);
    const nextActionKey = () => `ak-${++actionKeyRef.current}`;

    // ── Watch links state ──────────────────────────────────────────────────
    const [selectedWatchCids, setSelectedWatchCids] = useState([]);
    const [origWatchCids,     setOrigWatchCids]     = useState([]);
    const [watchSheetOpen,    setWatchSheetOpen]    = useState(false);
    // Buffered picks in the open watch sheet — committed on Done, discarded on
    // Cancel/overlay dismissal (same pattern as the watch editor's mode sheet).
    const [pendingWatchCids,  setPendingWatchCids]  = useState([]);

    // ── "＋ New …" create round-trips ─────────────────────────────────────────
    // Armed while the user is off creating a new watch (Fired by) or alert
    // (alert-package action) in its editor. The baseline is the newest id at arm
    // time, so only an id that actually changed on return gets auto-linked.
    const [awaitingWatch, setAwaitingWatch] = useState(false);
    const watchBaselineRef = useRef(null);
    const [awaitingAlert, setAwaitingAlert] = useState(false);
    const alertBaselineRef = useRef(null);

    // ── Action form state ────────────────────────────────────────────────────
    const [actionForm,           setActionForm]           = useState(null);
    const [closingActionIndex,   setClosingActionIndex]   = useState(null);
    const [pendingDeleteIdx,     setPendingDeleteIdx]     = useState(null);
    const [actionTypeSheetOpen,  setActionTypeSheetOpen]  = useState(false);
    const [deviceSheetOpen,      setDeviceSheetOpen]      = useState(false);
    const [actionSheetOpen,      setActionSheetOpen]      = useState(false);
    const [attrValueSheetOpen,   setAttrValueSheetOpen]   = useState(false);
    const [routineSheetOpen,     setRoutineSheetOpen]     = useState(false);
    const [onErrorSheetOpen,         setOnErrorSheetOpen]         = useState(false);
    const [argSheetOpen,             setArgSheetOpen]             = useState(null);  // arg.name or null
    const [alertList,                setAlertList]                = useState([]);
    const [alertsLoading,            setAlertsLoading]            = useState(false);
    const [alertSheetOpen,           setAlertSheetOpen]           = useState(false);
    const [modeSheetOpen,            setModeSheetOpen]            = useState(false);

    // ── Picker / command state ───────────────────────────────────────────────
    const [pickerNodeCid,    setPickerNodeCid]    = useState('');
    const [pickerEpCid,      setPickerEpCid]      = useState('');
    const [pickerGroupCid,   setPickerGroupCid]   = useState('');  // set when a group is the target
    const [actionsList,      setActionsList]      = useState([]);  // unified commands + writable attrs
    const [actionsLoading,   setActionsLoading]   = useState(false);
    const [argSchema,        setArgSchema]        = useState(null);
    const [argSchemaLoading, setArgSchemaLoading] = useState(false);
    const [argValues,        setArgValues]        = useState({});

    // ── Drag reorder ─────────────────────────────────────────────────────────
    const { onPointerDown: onActionDragDown, onPointerMove: onActionDragMove, onPointerUp: onActionDragUp, onPointerCancel: onActionDragCancel, getRowStyle: getActionRowStyle } = useDragReorder(
        'action-row',
        (from, to) => {
            const arr = [...editActions];
            const [item] = arr.splice(from, 1);
            arr.splice(to, 0, item);
            setEditActions(arr.map((a, i) => ({ ...a, execution_order: i + 1 })));
        }
    );

    // ── Enable / disable ──────────────────────────────────────────────────────
    // Writes through immediately (the same command the card slide/menu uses)
    // rather than riding the dirty draft — it is a record-level flag, not editor
    // content. A new routine has no row to toggle, so the controls are gated on
    // `!isNew`. `onSaved` only upserts App's list state; it does not navigate.
    async function toggleEnabled() {
        if (isNew || !auto?.routine_cid) return;
        const result = await send(COMMANDS.ROUTINE_TOGGLE, { routine_cid: auto.routine_cid }).catch(() => null);
        if (!result) return;
        setEnabled(result.enabled !== 0);
        onSaved?.({ ...auto, enabled: result.enabled });
    }

    // ── Open / close editor ───────────────────────────────────────────────────

    async function saveEditor() {
        const currentActions = actionForm ? saveActionForm() : editActions;
        // A blank field is always auto (clearing re-arms it). An auto value
        // re-derives from the CURRENT actions on every save, so an edited routine
        // never keeps a stale name/description; a custom one is saved as typed.
        const nameAuto = nameIsAuto || !nameValue.trim();
        const descAuto = descIsAuto || !descValue.trim();
        const name = nameAuto
            ? (currentActions[0] ? actionSummary(currentActions[0], devices, routines, groups, alertList, modes, { labelFor: fromCid, deviceFirst: true }, t) : t('routineedit.name_fallback'))
            : nameValue.trim();
        const description = descAuto
            ? buildDescription(currentActions, devices, routines, groups, alertList, modes, t, fromCid)
            : descValue.trim();
        const actions = currentActions.map(a => ({
            action_type:          a.action_type,
            target_cid:           a.target_cid           ?? null,
            command:              a.command              ?? null,
            params:               a.params               ?? null,
            delay_ms:             a.delay_ms             ?? null,
            target_routine_cid:   a.target_routine_cid   ?? null,
            on_error:             a.on_error             ?? 'continue',
            enabled:              a.enabled === 0 ? 0 : 1,
        }));
        try {
            let cid = auto.routine_cid;
            const autoFlags = { auto_derived_name: nameAuto ? 1 : 0, auto_derived_description: descAuto ? 1 : 0 };
            if (cid) {
                await send(COMMANDS.ROUTINE_UPDATE, { routine_cid: cid, name, description, ...autoFlags, enabled: enabled ? 1 : 0, actions });
            } else {
                const result = await send(COMMANDS.ROUTINE_CREATE, { name, description, ...autoFlags, actions });
                cid = result.routine_cid;
            }
            onSaved({ ...auto, routine_cid: cid, name, description, ...autoFlags, enabled: enabled ? 1 : 0, actions: currentActions, action_count: currentActions.length });
            // Save watch links: update any fires that were added or removed
            if (cid) {
                const added   = selectedWatchCids.filter(c => !origWatchCids.includes(c));
                const removed = origWatchCids.filter(c => !selectedWatchCids.includes(c));
                for (const watch_cid of [...added, ...removed]) {
                    try {
                        const full = await send(WATCH_GET, { watch_cid });
                        const existing = (full.watch.routines || []).map(r => r.routine_cid);
                        const updated  = added.includes(watch_cid)
                            ? [...new Set([...existing, cid])]  // a watch created from here already links this routine — don't add it twice
                            : existing.filter(c => c !== cid);
                        await send(WATCH_UPDATE, { watch_cid, routine_cids: updated });
                    } catch {}
                }
                setOrigWatchCids(selectedWatchCids);
                // The watches' routine_cids changed on the server; refresh App's
                // shared watch state so the behaviors page's Controls lens reflects
                // the added/removed "Run by" without a full page reload.
                if (added.length || removed.length) {
                    send(COMMANDS.WATCH_GET_ALL)
                        .then(r => onWatchesChange?.(r.watches || []))
                        .catch(() => {});
                }
            }
        } catch {}
        if (navGuardRef) navGuardRef.current = null;   // saved — bypass the dirty guard
        onClose();
    }

    // Signature of the loaded routine, captured on load for dirty detection.
    const loadedSig = useRef('');
    function actionsSig(list) {
        return JSON.stringify((list || []).map(a => [
            a.action_type, a.target_cid ?? null, a.command ?? null, a.params ?? null,
            a.delay_ms ?? null, a.target_routine_cid ?? null, a.on_error ?? 'continue',
            a.enabled === 0 ? 0 : 1,
        ]));
    }

    // Load the routine (and its watch links) whenever the page opens or the
    // edited routine changes, and self-load the watch/group picker context.
    useEffect(() => {
        if (!open || !auto) return;
        let cancelled = false;
        send(COMMANDS.WATCH_GET_ALL).then(r => !cancelled && setWatches(r.watches || [])).catch(() => {});
        send(COMMANDS.GROUP_GET_ALL).then(r => !cancelled && setGroups(r.groups || [])).catch(() => {});
        send(COMMANDS.MODE_GET_ALL).then(r => !cancelled && setModes(r.modes || [])).catch(() => {});
        // Alert list is needed up front so alert-action summaries resolve to the
        // alert name instead of the raw alert_id on first render / after refresh.
        loadAlerts();
        (async () => {
            let full = auto;
            if (!isNew) {
                try {
                    const result = await send(COMMANDS.ROUTINE_GET, { routine_cid: auto.routine_cid });
                    full = result.routine;
                } catch {}
            }
            if (cancelled) return;
            const sorted = (full.actions || []).slice().sort((a, b) => a.execution_order - b.execution_order).map(a => ({ ...a, _key: nextActionKey() }));
            setEditAuto(full);
            setNameValue(full.name || '');
            setDescValue(full.description || '');
            setEnabled(full.enabled !== 0);
            // Auto/custom from the stored flags (default 0 = custom for old rows).
            // A brand-new routine carries no flag, so fall back to "blank = auto".
            setNameIsAuto(full.auto_derived_name != null ? full.auto_derived_name === 1 : !full.name);
            setDescIsAuto(full.auto_derived_description != null ? full.auto_derived_description === 1 : !full.description);
            setEditActions(sorted);
            setActionForm(null);
            loadedSig.current = `${(full.name || '').trim()}|${(full.description || '').trim()}|${actionsSig(sorted)}`;

            let cids = [];
            if (full.routine_cid) {
                try {
                    const r = await send(ROUTINE_GET_WATCHES, { routine_cid: full.routine_cid });
                    cids = r.watch_cids || [];
                } catch {}
            }
            if (cancelled) return;
            setSelectedWatchCids(cids);
            setOrigWatchCids(cids);

            // Soft anchor for a Control-authored routine: open an action form
            // pre-targeted to the service (or group) so the user only picks the
            // command. Route through onPickerNodeChange so a group cid and a
            // service endpoint_cid both resolve the same correct way.
            if (isNew && presetTarget) {
                setActionForm({ mode: 'add', index: null, draft: { ...blankDraft(), action_type: 'command' }, dirty: false });
                await onPickerNodeChange(presetTarget);
                if (cancelled) return;
                setActionForm(prev => ({ ...prev, dirty: false }));
            }
        })();
        return () => { cancelled = true; };
    }, [open, auto?.routine_cid]); // eslint-disable-line react-hooks/exhaustive-deps

    function toggleWatch(watch_cid) {
        setSelectedWatchCids(prev =>
            prev.includes(watch_cid) ? prev.filter(c => c !== watch_cid) : [...prev, watch_cid]
        );
    }

    // Fired-by sheet tap router: the "＋ New watch…" row arms the create
    // round-trip (and closes the sheet — it portals to <body>, so it would float
    // over the pushed editor); every other row toggles the pending buffer.
    function handlePickWatch(value) {
        if (value === ADD_WATCH) {
            watchBaselineRef.current = newWatchId ?? null;
            setAwaitingWatch(true);
            setWatchSheetOpen(false);
            onCreateWatch?.();
            return;
        }
        setPendingWatchCids(prev => prev.includes(value) ? prev.filter(c => c !== value) : [...prev, value]);
    }

    // Open the watch sheet with the buffer seeded from the committed selection.
    function openWatchSheet() {
        setPendingWatchCids(selectedWatchCids);
        setWatchSheetOpen(true);
    }

    // Done: commit the buffer to the live selection.
    function commitWatchSheet() {
        setSelectedWatchCids(pendingWatchCids);
        setWatchSheetOpen(false);
    }

    // On return from the watch editor, auto-select the new watch if one appeared
    // (id changed vs. arm-time baseline). Refresh the local watch list first so
    // the new watch resolves its name in the chip. No sheet reopen.
    useEffect(() => {
        if (!awaitingWatch || !active) return;
        if (newWatchId != null && newWatchId !== watchBaselineRef.current) {
            send(COMMANDS.WATCH_GET_ALL).then(r => setWatches(r.watches || [])).catch(() => {});
            setSelectedWatchCids(prev => prev.includes(newWatchId) ? prev : [...prev, newWatchId]);
            onConsumeNewWatch?.();
        }
        setAwaitingWatch(false);
    }, [awaitingWatch, active, newWatchId]); // eslint-disable-line react-hooks/exhaustive-deps

    // On return from the alert editor (alert-package action), select the new
    // alert if one appeared, refresh the alert list so its name resolves, and
    // reopen the alert sheet with it highlighted.
    useEffect(() => {
        if (!awaitingAlert || !active) return;
        if (newAlertId != null && newAlertId !== alertBaselineRef.current) {
            loadAlerts(true);
            updateDraft('alert_id', newAlertId);
            onConsumeNewAlert?.();
        }
        setAwaitingAlert(false);
        setAlertSheetOpen(true);
    }, [awaitingAlert, active, newAlertId]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Name / description ───────────────────────────────────────────────────
    // Name/description default to a summary derived from the actions. While a
    // value is still that auto default it FOLLOWS the config: on save it re-derives
    // from the current actions, so an edited routine never keeps a stale name.
    // Typing a custom value opts out; clearing the field re-arms auto. The state is
    // the persisted auto_derived_* flag (read on load), not a guess from the text.
    const [nameValue, setNameValue] = useState(auto?.name || '');
    const [descValue, setDescValue] = useState(auto?.description || '');
    const [nameIsAuto, setNameIsAuto] = useState(!auto?.name);
    const [descIsAuto, setDescIsAuto] = useState(!auto?.description);
    const onNameChange = (v) => { setNameValue(v); setNameIsAuto(v.trim() === ''); };
    const onDescChange = (v) => { setDescValue(v); setDescIsAuto(v.trim() === ''); };

    // ── Delete action ─────────────────────────────────────────────────────────

    function deleteAction(index) {
        const remaining = editActions.filter((_, i) => i !== index)
            .map((a, i) => ({ ...a, execution_order: i + 1 }));
        setEditActions(remaining);
        setPendingDeleteIdx(null);
    }

    // Hold (disable) / resume (enable) an action — buffered like every other
    // edit; the flag persists on Save and the runtime skips held steps.
    function setActionEnabled(index, on) {
        setEditActions(prev => prev.map((a, i) => i === index ? { ...a, enabled: on ? 1 : 0 } : a));
    }

    // ── Action form helpers ───────────────────────────────────────────────────

    function blankDraft() {
        return {
            action_type:           '',
            on_error:              'continue',
            target_cid:            '',
            command:               '',
            command_id:            '',
            kind:                  '',    // 'command' | 'attribute' | ''
            attribute_id:          '',    // attribute ID as string, attribute kind only
            attr_value:            '',    // value to write, attribute kind only
            attr_value_category:   '',    // 'discrete' | 'numeric', attribute kind only
            attr_value_options:    [],    // value_options from selected attribute entry
            params:                '',
            delay_secs:            '0',
            target_routine_cid:   '',
            alert_id:             '',
            mode_cid:             '',    // set_mode target; CLEAR_MODE sentinel = clear_mode
        };
    }

    function updateDraft(field, value) {
        setActionForm(prev => ({ ...prev, dirty: true, draft: { ...prev.draft, [field]: value } }));
    }

    function onTypeChange(type) {
        setActionForm(prev => ({ ...prev, dirty: true, draft: { ...blankDraft(), action_type: type, on_error: prev.draft.on_error } }));
        setPickerNodeCid(''); setPickerEpCid(''); setPickerGroupCid(''); setActionsList([]); setArgSchema(null); setArgValues({});
        if (type === 'alert') loadAlerts();
    }

    function openAddActionForm() {
        setActionForm({ mode: 'add', index: null, draft: blankDraft(), dirty: false });
        setPickerNodeCid(''); setPickerEpCid(''); setPickerGroupCid('');
    }

    function openEditActionForm(index) {
        const a = editActions[index];

        const draft = {
            ...blankDraft(),
            action_type:           a.action_type || '',
            target_cid:            a.target_cid || '',
            command:               a.command || '',
            command_id:            '',
            params:                a.params || '',
            delay_secs:            String((a.delay_ms ?? 0) / 1000),
            target_routine_cid:    a.target_routine_cid || '',
            on_error:              a.on_error || 'continue',
        };
        const p = tryParse(a.params);

        setActionForm({ mode: 'edit', index, draft, dirty: false });
        setActionsList([]); setArgSchema(null); setArgValues({});

        if (a.action_type === 'alert') {
            const p = tryParse(a.params);
            draft.alert_id = p.alert_id ?? '';
            loadAlerts();
        }

        // set_mode and clear_mode share one "Change Mode" draft type: normalize
        // the stored type to 'set_mode' and carry the clear-ness in mode_cid.
        if (a.action_type === 'set_mode') {
            draft.action_type = 'set_mode';
            draft.mode_cid    = tryParse(a.params).mode_cid ?? '';
        } else if (a.action_type === 'clear_mode') {
            draft.action_type = 'set_mode';
            draft.mode_cid    = CLEAR_MODE;
        }

        if (a.target_cid && (a.action_type === 'command' || a.action_type === 'write_attribute')) {
            if (a.target_cid.startsWith('Group.')) {
                // Group target — server returns the intersected action list
                setPickerGroupCid(a.target_cid);
                setPickerNodeCid(''); setPickerEpCid('');
                restoreGroupActionSelection(a.target_cid, null, null, a.command || '', a.params || '');

            } else {
                // Individual cluster target
                setPickerGroupCid('');
                const { node_cid = '', endpoint_cid: ep_cid = '' } = parseId(a.target_cid);
                setPickerNodeCid(node_cid);
                setPickerEpCid(ep_cid);
                restoreActionSelection(a.target_cid, a.command || '', a.params || '');
            }
        } else {
            setPickerNodeCid(''); setPickerEpCid(''); setPickerGroupCid('');
        }
    }

    function setArgValue(name, value) {
        setArgValues(prev => ({ ...prev, [name]: value }));
        setActionForm(prev => prev ? { ...prev, dirty: true } : prev);
    }

    // ── Data loading ──────────────────────────────────────────────────────────

    async function loadAlerts(force = false) {
        if (!force && alertList.length > 0) return;
        setAlertsLoading(true);
        try {
            const result = await send(COMMANDS.ALERT_LIST);
            setAlertList(result.alerts || []);
        } catch { /* ignore */ }
        finally { setAlertsLoading(false); }
    }

    async function loadEndpointActions(endpoint_cid) {
        if (!endpoint_cid) { setActionsList([]); return []; }
        setActionsLoading(true); setActionsList([]);
        try {
            const result = await send(ROUTINE_GET_ENDPOINT_ACTIONS, { endpoint_cid });
            const actions = result.actions || [];
            setActionsList(actions);
            return actions;
        } catch { return []; }
        finally { setActionsLoading(false); }
    }

    // Fetches the intersection of actions supported by all members of a group.
    // Response shape is identical to loadEndpointActions so the rest of the
    // picker renders without any branching.
    async function loadGroupActions(cluster_group_cid) {
        if (!cluster_group_cid) { setActionsList([]); return []; }
        setActionsLoading(true); setActionsList([]);
        try {
            const result = await send(ROUTINE_GET_GROUP_ACTIONS, { cluster_group_cid });
            const actions = result.actions || [];
            setActionsList(actions);
            return actions;
        } catch { return []; }
        finally { setActionsLoading(false); }
    }

    async function loadArgSchema(cluster_cid, command_id, initialParams = null) {
        if (!cluster_cid || command_id === '' || command_id == null) { setArgSchema(null); setArgValues({}); return; }
        const { protocol, cluster_id } = parseId(cluster_cid);
        setArgSchemaLoading(true); setArgSchema(null);
        try {
            const result = await send(COMMAND_GET_ARG_SCHEMA, { cluster_id, command_id, protocol });
            setArgSchema(result);
            if (initialParams) {
                const init = {};
                for (const arg of result.args ?? []) {
                    if (initialParams[arg.name] !== undefined) init[arg.name] = initialParams[arg.name];
                }
                setArgValues(init);
            } else { setArgValues({}); }
        } catch { setArgValues({}); }
        finally { setArgSchemaLoading(false); }
    }

    async function restoreActionSelection(cluster_cid, command_name_or_attr_name, existing_params_json) {
        const ep_cid  = parseId(cluster_cid).endpoint_cid;
        const actions = await loadEndpointActions(ep_cid);
        const p       = tryParse(existing_params_json);
        let match     = null;

        if (p.attribute_id !== undefined) {
            // write_attribute action — match by cluster_cid + attribute_id
            match = actions.find(a =>
                a.kind === 'attribute' &&
                a.cluster_cid === cluster_cid &&
                String(a.attribute_id) === String(p.attribute_id)
            );
        } else {
            // command action — match by cluster_cid + action_name
            match = actions.find(a =>
                a.kind === 'command' &&
                a.cluster_cid === cluster_cid &&
                a.action_name === command_name_or_attr_name
            );
        }

        if (!match) return;

        setActionForm(prev => prev ? { ...prev, draft: {
            ...prev.draft,
            target_cid:          match.cluster_cid,
            command:             match.action_name,
            kind:                match.kind,
            command_id:          match.kind === 'command'   ? match.command_id             : '',
            attribute_id:        match.kind === 'attribute' ? String(match.attribute_id)   : '',
            attr_value_category: match.kind === 'attribute' ? match.value_category         : '',
            attr_value_options:  match.kind === 'attribute' ? (match.value_options ?? [])  : [],
            attr_value:          match.kind === 'attribute' && p.value !== undefined ? String(p.value) : '',
        }} : prev);

        if (match.kind === 'command') {
            const initial = tryParse(existing_params_json);
            await loadArgSchema(match.cluster_cid, match.command_id, Object.keys(initial).length > 0 ? initial : null);
        }
    }

    /**
     * Restore a group action when editing an existing action whose target_cid
     * is a cluster_group_cid. Loads actions from the first member's endpoint
     * (all group members share the same cluster_id), then matches the saved
     * command or attribute and updates the draft — keeping target_cid as the
     * group cid, not the individual cluster cid.
     */
    async function restoreGroupActionSelection(group_cid, _firstClusterCid, _ep_cid, command_name, existing_params_json) {
        const actions = await loadGroupActions(group_cid);
        const p       = tryParse(existing_params_json);
        let match     = null;

        if (p.attribute_id !== undefined) {
            match = actions.find(a =>
                a.kind === 'attribute' &&
                String(a.attribute_id) === String(p.attribute_id)
            );
        } else {
            match = actions.find(a =>
                a.kind === 'command' &&
                a.action_name === command_name
            );
        }

        if (!match) return;

        setActionForm(prev => prev ? { ...prev, draft: {
            ...prev.draft,
            target_cid:          group_cid,          // keep the group cid, not the member's cluster
            command:             match.action_name,
            kind:                match.kind,
            command_id:          match.kind === 'command'   ? match.command_id             : '',
            attribute_id:        match.kind === 'attribute' ? String(match.attribute_id)   : '',
            attr_value_category: match.kind === 'attribute' ? match.value_category         : '',
            attr_value_options:  match.kind === 'attribute' ? (match.value_options ?? [])  : [],
            attr_value:          match.kind === 'attribute' && p.value !== undefined ? String(p.value) : '',
        }} : prev);

        if (match.kind === 'command') {
            const initial = tryParse(existing_params_json);
            await loadArgSchema(match.cluster_cid, match.command_id, Object.keys(initial).length > 0 ? initial : null);
        }
    }

    // ── Picker event handlers ─────────────────────────────────────────────────

    async function onPickerNodeChange(value) {
        setActionForm(prev => ({ ...prev, dirty: true, draft: { ...prev.draft, target_cid: '', command: '', command_id: '' } }));
        setActionsList([]); setArgSchema(null); setArgValues({});

        if (!value) {
            setPickerNodeCid(''); setPickerEpCid(''); setPickerGroupCid('');
            return;
        }

        // Group selected — fetch the server-computed intersection of actions
        if (value.startsWith('Group.')) {
            setPickerGroupCid(value);
            setPickerNodeCid(''); setPickerEpCid('');
            const actions = await loadGroupActions(value);
            if (actions.length === 1) onActionChange(actions[0]);
            return;
        }

        // Individual service — value is its endpoint_cid. Set the node + endpoint
        // and load that endpoint's actions directly (no node-detail enumeration).
        setPickerGroupCid('');
        const node_cid = parseId(value).node_cid;
        setPickerNodeCid(node_cid);
        setPickerEpCid(value);
        const actions = await loadEndpointActions(value);
        if (actions.length === 1) onActionChange(actions[0]);
    }

    function onActionChange(action) {
        // For group targets, keep the group cid as target_cid rather than the
        // individual cluster cid from the actions list (which came from a member).
        const effectiveTargetCid = pickerGroupCid || action.cluster_cid;
        setActionForm(prev => {
            if (!prev) return prev;
            return {
                ...prev, dirty: true,
                draft: {
                    ...prev.draft,
                    target_cid:          effectiveTargetCid,
                    command:             action.action_name,
                    kind:                action.kind,
                    command_id:          action.kind === 'command'    ? action.command_id            : '',
                    attribute_id:        action.kind === 'attribute'  ? String(action.attribute_id)  : '',
                    attr_value_category: action.kind === 'attribute'  ? action.value_category        : '',
                    attr_value_options:  action.kind === 'attribute'  ? (action.value_options ?? []) : [],
                    attr_value:          '',
                },
            };
        });
        setArgSchema(null); setArgValues({});
        if (action.kind === 'command') {
            loadArgSchema(action.cluster_cid, action.command_id, null);
        }
    }

    // ── Save action (memory-only — committed to DB when main Save is pressed) ──

    function saveActionForm() {
        if (!actionForm) return editActions;
        const { draft, mode, index } = actionForm;
        if (!draft.action_type) { setActionForm(null); return editActions; }

        const execution_order = mode === 'edit' ? editActions[index].execution_order : editActions.length + 1;
        const action = {
            execution_order,
            action_type:           draft.action_type,
            on_error:              draft.on_error || 'continue',
            target_cid:            null,
            command:               null,
            params:                null,
            delay_ms:              null,
            target_routine_cid:    null,
            is_broken:             0,
        };

        switch (draft.action_type) {
            case 'command':
                if (draft.kind === 'attribute') {
                    action.action_type = 'write_attribute';
                    action.target_cid  = draft.target_cid || null;
                    action.command     = draft.command || null;   // attribute name stored for summary
                    if (draft.attribute_id !== '' && draft.attr_value !== '') {
                        const rawVal = draft.attr_value_category === 'numeric'
                            ? Number(draft.attr_value)
                            : draft.attr_value;
                        action.params = JSON.stringify({ attribute_id: Number(draft.attribute_id), value: rawVal });
                    }
                } else {
                    action.target_cid  = draft.target_cid || null;
                    action.command     = draft.command || null;
                    if (argSchema?.args?.length > 0) {
                        const paramsObj = {};
                        for (const arg of argSchema.args) {
                            const val = argValues[arg.name];
                            if (val !== undefined) paramsObj[arg.name] = val;
                        }
                        // Transition time is hidden in the UI; send 0 (instant) for
                        // any command that takes it (LevelControl etc.).
                        if (argSchema.args.some(a => a.name === 'TransitionTime')) paramsObj.TransitionTime = 0;
                        if (Object.keys(paramsObj).length > 0) action.params = JSON.stringify(paramsObj);
                    }
                }
                break;
            case 'delay':
                action.delay_ms = Math.round(Number(draft.delay_secs || 0) * 1000);
                break;
            case 'run_routine':
                action.target_routine_cid = draft.target_routine_cid || null;
                break;
            case 'alert':
                action.params = JSON.stringify({ mode: 'package', alert_id: draft.alert_id });
                break;
            case 'set_mode':
                // "Clear active mode" sentinel forks to the clear_mode action type
                // (no params); any real mode stores set_mode with its mode_cid.
                if (draft.mode_cid === CLEAR_MODE) {
                    action.action_type = 'clear_mode';
                } else {
                    action.params = JSON.stringify({ mode_cid: draft.mode_cid });
                }
                break;
        }

        let newActions;
        if (mode === 'add') {
            newActions = [...editActions, { ...action, _key: nextActionKey() }];
        } else {
            newActions = editActions.map((a, i) => i === index ? { ...action, _key: a._key } : a);
        }
        setEditActions(newActions);
        setActionForm(null);
        return newActions;
    }

    // ── Render: arg inputs ────────────────────────────────────────────────────

    function renderArgInputs() {
        if (argSchemaLoading) return <p className="status-loading">{t('routineedit.loading_params')}</p>;
        if (!argSchema) return null;

        return argSchema.args.map(arg => {
            const val   = argValues[arg.name];
            const label = arg.is_optional ? `${arg.name} ${t('common.optional')}` : arg.name;

            if (arg.input_type === 'boolean') {
                const boolOptions = [
                    ...(arg.is_optional ? [{ value: '', label: t('routineedit.no_value') }] : []),
                    { value: 'true',  label: t('routineedit.on_true')  },
                    { value: 'false', label: t('routineedit.off_false') },
                ];
                const boolVal = val === undefined ? '' : String(val);
                const boolLabel = boolOptions.find(o => o.value === boolVal)?.label;
                return (
                    <div key={arg.argument_id} className="field">
                        <label className="dim">{label}</label>
                        <button className="sheet-trigger" onClick={() => setArgSheetOpen(arg.name)}>
                            {boolLabel
                                ? <span>{boolLabel}</span>
                                : <span className="sheet-trigger-placeholder">{t('routineedit.select')}</span>}
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                    </div>
                );
            }

            if (arg.input_type === 'enum') {
                const enumVal = val === undefined || val === null ? '' : String(val);
                const enumLabel = arg.options.find(o => String(o.value) === enumVal)?.label;
                return (
                    <div key={arg.argument_id} className="field">
                        <label className="dim">{label}</label>
                        <button className="sheet-trigger" onClick={() => setArgSheetOpen(arg.name)}>
                            {enumLabel
                                ? <span>{enumLabel}</span>
                                : <span className="sheet-trigger-placeholder">{t('routineedit.select')}</span>}
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                    </div>
                );
            }

            if (arg.input_type === 'bitmap') return (
                <div key={arg.argument_id} className="field">
                    <label className="dim">{label}</label>
                    <div className="bitmap-options">
                        {arg.options.map(opt => {
                            const bits    = typeof val === 'number' ? val : 0;
                            const checked = !!(bits & opt.value);
                            return (
                                <label key={opt.value} className="bitmap-option">
                                    <input type="checkbox" checked={checked} onChange={e => {
                                        const current = typeof argValues[arg.name] === 'number' ? argValues[arg.name] : 0;
                                        setArgValue(arg.name, e.target.checked ? (current | opt.value) : (current & ~opt.value));
                                    }} />
                                    {opt.label}
                                </label>
                            );
                        })}
                    </div>
                </div>
            );

            if (arg.input_type === 'text') return (
                <div key={arg.argument_id} className="field">
                    <label className="dim">{label}</label>
                    <input type="text" value={val ?? ''} onChange={e => setArgValue(arg.name, e.target.value || undefined)} />
                </div>
            );

            // Transition time is intentionally hidden — unreliable on real devices
            // (the result rarely reflects the value), so we never expose it and send
            // 0 (instant) on save instead.
            if (arg.name === 'TransitionTime') return null;

            // integer, percent, percent100ths
            const isP100  = arg.input_type === 'percent100ths';
            const isP     = arg.input_type === 'percent';
            const dispMin = isP100 ? 0   : isP ? 0   : arg.min;
            const dispMax = isP100 ? 100 : isP ? 100 : arg.max;
            const dispVal = isP100 && val != null ? (val / 100) : val;
            const nulled  = arg.is_nullable && val === null;

            return (
                <div key={arg.argument_id} className="field">
                    <label className="dim">{label}{isP100 ? ' (%)' : ''}</label>
                    {arg.is_nullable && (
                        <label className={styles.nullableCheck}>
                            <input type="checkbox" checked={nulled} onChange={e => setArgValue(arg.name, e.target.checked ? null : undefined)} />
                            {t('routineedit.use_default')}
                        </label>
                    )}
                    {!nulled && (
                        <input type="number" min={dispMin ?? undefined} max={dispMax ?? undefined} step={isP100 ? 0.01 : 1} value={dispVal ?? ''}
                            onChange={e => {
                                if (e.target.value === '') { setArgValue(arg.name, undefined); return; }
                                const n = isP100 ? Math.round(parseFloat(e.target.value) * 100) : parseInt(e.target.value, 10);
                                setArgValue(arg.name, isNaN(n) ? undefined : n);
                            }}
                        />
                    )}
                </div>
            );
        });
    }

    // ── Render: device + command picker ───────────────────────────────────────

    function renderActionPicker() {
        const { draft } = actionForm;

        return (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
                <div className="field">
                    <label className="dim">{t('routineedit.device_or_group')}</label>
                    <button className="sheet-trigger" onClick={() => setDeviceSheetOpen(true)}>
                        {(() => {
                            if (pickerGroupCid) {
                                const g = (routineSources || []).find(d => d.cluster_group_cid === pickerGroupCid);
                                return <ServiceOptionLabel icon_name={g?.icon_name} isGroup
                                    label={g?.name ?? (groups || []).find(x => x.cluster_group_cid === pickerGroupCid)?.name ?? pickerGroupCid} />;
                            }
                            if (pickerEpCid || pickerNodeCid) {
                                // Selected service: full location path via the shared resolver
                                // so the closed watch matches the open picklist (the compact
                                // action summaries keep the minimal suffix); icon from the flat
                                // service entry.
                                const svc = (routineSources || []).find(x => x.endpoint_cid === pickerEpCid);
                                return <ServiceOptionLabel icon_name={svc?.icon_name}
                                    label={pickerEpCid ? fromCid(pickerEpCid, { fullPath: true }).qualified : pickerNodeCid} />;
                            }
                            return <span className="sheet-trigger-placeholder">{t('routineedit.select_device_group')}</span>;
                        })()}
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                </div>

                {actionsLoading && <span className="status-loading">{t('routineedit.loading_actions')}</span>}

                {(pickerEpCid || pickerGroupCid) && !actionsLoading && actionsList.length > 0 && (
                    <div className="field">
                        <label className="dim">{t('routineedit.action_singular')}</label>
                        <button className="sheet-trigger" onClick={() => setActionSheetOpen(true)}>
                            {draft.target_cid && draft.command
                                ? <span>{(() => {
                                    const ambiguous = actionsList.filter(a => a.action_name === draft.command).length > 1;
                                    return ambiguous
                                        ? `${formatPascalCase(draft.command)} (${formatPascalCase(actionsList.find(a => a.cluster_cid === draft.target_cid && a.action_name === draft.command)?.cluster_name) ?? ''})`
                                        : formatPascalCase(draft.command);
                                })()}</span>
                                : <span className="sheet-trigger-placeholder">{t('routineedit.select_action')}</span>}
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                    </div>
                )}

                {draft.kind === 'attribute' && draft.attribute_id !== '' && draft.attr_value_category === 'discrete' && (
                    <div className="field">
                        <label className="dim">{t('routineedit.value')}</label>
                        <button className="sheet-trigger" onClick={() => setAttrValueSheetOpen(true)}>
                            {draft.attr_value !== ''
                                ? <span>{draft.attr_value_options.find(o => String(o.internal_value) === String(draft.attr_value))?.display_name ?? draft.attr_value}</span>
                                : <span className="sheet-trigger-placeholder">{t('routineedit.select_value')}</span>}
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                    </div>
                )}

                {draft.kind === 'attribute' && draft.attribute_id !== '' && draft.attr_value_category === 'numeric' && (
                    <div className="field">
                        <label className="dim">{t('routineedit.value')}</label>
                        <input type="number" step="1" value={draft.attr_value}
                            onChange={e => updateDraft('attr_value', e.target.value)} />
                    </div>
                )}

                {draft.kind === 'command' && draft.command && renderArgInputs()}
            </div>
        );
    }

    // ── Render: action type-specific fields ───────────────────────────────────

    function renderActionFields() {
        if (!actionForm) return null;
        const { draft } = actionForm;

        switch (draft.action_type) {
            case 'command':
            case 'write_attribute':
                return renderActionPicker();

            case 'delay':
                return (
                    <div className="field">
                        <label className="dim">{t('routineedit.duration_seconds')}</label>
                        <input type="number" min="0" step="0.1" value={draft.delay_secs} onChange={e => updateDraft('delay_secs', e.target.value)} />
                    </div>
                );

            case 'run_routine': {
                const others = routines.filter(r => r.routine_cid !== editAuto?.routine_cid);
                const selectedRoutine = others.find(r => r.routine_cid === draft.target_routine_cid);
                return (
                    <>
                        <div className="field">
                            <label className="dim">{t('routineedit.routine')}</label>
                            <button className="sheet-trigger" onClick={() => setRoutineSheetOpen(true)}>
                                {selectedRoutine
                                    ? <span>{selectedRoutine.name}</span>
                                    : <span className="sheet-trigger-placeholder">{t('routineedit.select_routine')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                        <p className={styles.formNote}>{t('routineedit.recursion_note')}</p>
                    </>
                );
            }

            case 'set_mode': {
                const selectedMode = modes.find(m => m.mode_cid === draft.mode_cid);
                const label = draft.mode_cid === CLEAR_MODE ? t('routineedit.clear_mode') : selectedMode?.name;
                return (
                    <>
                        <div className="field">
                            <label className="dim">{t('routineedit.mode')}</label>
                            <button className="sheet-trigger" onClick={() => setModeSheetOpen(true)}>
                                {label
                                    ? <span className="row-inline gap-sm">
                                        {selectedMode && <ModeGlyph mode={selectedMode} />}{label}
                                      </span>
                                    : <span className="sheet-trigger-placeholder">{t('routineedit.select_mode')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                        <p className={styles.formNote}>{t('routineedit.mode_cascade_note')}</p>
                    </>
                );
            }

            case 'alert': {
                const { draft } = actionForm;
                return (
                    <div className="field">
                        <label className="dim">{t('routineedit.alert_package')}</label>
                        {alertsLoading
                            ? <span className="status-loading">{t('common.loading')}</span>
                            : <button className="sheet-trigger" onClick={() => setAlertSheetOpen(true)}>
                                {draft.alert_id
                                    ? <span>{alertList.find(a => a.alert_id === draft.alert_id)?.name ?? draft.alert_id}</span>
                                    : <span className="sheet-trigger-placeholder">{t('routineedit.select_alert')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                              </button>
                        }
                    </div>
                );
            }

            default: return null;
        }
    }

    // ── Render: action form ───────────────────────────────────────────────────

    function renderActionForm() {
        if (!actionForm) return null;
        const { draft, mode } = actionForm;
        const isNewAction = mode === 'add';

        const isDirty = mode === 'add' || actionForm.dirty;

        function cancelActionForm() {
            if (mode === 'add') {
                setActionForm(null);
            } else {
                setClosingActionIndex(actionForm.index);
            }
        }

        let canSave = !!draft.action_type && isDirty;
        if (draft.action_type === 'command' || draft.action_type === 'write_attribute') {
            if (draft.kind === 'attribute') {
                canSave = !!(draft.target_cid && draft.attribute_id !== '' && draft.attr_value !== '');
            } else {
                canSave = !!(draft.target_cid && draft.command);
                if (canSave && argSchemaLoading) canSave = false;
                if (canSave && argSchema?.args?.length > 0) {
                    for (const arg of argSchema.args) {
                        if (!arg.is_optional) {
                            const val = argValues[arg.name];
                            if (val === undefined) { canSave = false; break; }
                            if (!arg.is_nullable && val === null) { canSave = false; break; }
                        }
                    }
                }
            }
        }
        if (draft.action_type === 'run_routine') canSave = !!draft.target_routine_cid;
        if (draft.action_type === 'alert') canSave = !!draft.alert_id;
        if (draft.action_type === 'set_mode') canSave = !!draft.mode_cid;

        return (
            <div className="editor-form">
                <h4 className="mb-sm">{isNewAction ? t('routineedit.add_action') : t('routineedit.edit_action')}</h4>

                <div className="field">
                    <label className="dim">{t('routineedit.action_type')}</label>
                    <button className="sheet-trigger" onClick={() => setActionTypeSheetOpen(true)}>
                        {draft.action_type
                            ? <span>{t(ACTION_TYPE_LABEL_KEYS[draft.action_type])}</span>
                            : <span className="sheet-trigger-placeholder">{t('routineedit.select_type')}</span>
                        }
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                </div>

                {draft.action_type && renderActionFields()}

                {draft.action_type && draft.action_type !== 'delay' && (
                    <div className="field">
                        <label className="dim">{t('routineedit.if_fails')}</label>
                        <button className="sheet-trigger" onClick={() => setOnErrorSheetOpen(true)}>
                            <span>{draft.on_error === 'abort' ? t('routineedit.stop_routine') : t('routineedit.continue_next')}</span>
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                    </div>
                )}

                <div className="form-actions">
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={cancelActionForm}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.save')} onClick={saveActionForm} disabled={!canSave}><SaveIcon /></button>
                </div>
            </div>
        );
    }

    // ── Dirty tracking + unsaved-changes guard ────────────────────────────────

    const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));
    const isDirty = open && editAuto !== null && (
        `${nameValue.trim()}|${descValue.trim()}|${actionsSig(editActions)}` !== loadedSig.current
        || !sameSet(selectedWatchCids, origWatchCids)
        || !!actionForm?.dirty
    );
    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

    const [discardOpen, setDiscardOpen] = useState(false);

    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.
    const pendingNavRef = useRef(null);

    // While this is the ACTIVE (top) page, register a nav guard so the back arrow
    // / browser-back / Home logo / hamburger prompt before discarding unsaved
    // edits. Returning false blocks the navigation; the stashed `proceed` runs it
    // after confirm. Gated on `active`, not just `open`: when a sub-editor
    // (e.g. "＋ New …") is pushed on top, this page stays mounted but must
    // release the shared guard so the sub-editor's own back/close works.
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
    }, [open, active, navGuardRef]);

    function confirmDiscard() {
        setDiscardOpen(false);
        if (navGuardRef) navGuardRef.current = null;
        const proceed = pendingNavRef.current;
        pendingNavRef.current = null;
        if (proceed) proceed(); else onClose();
    }

    // ── Render ────────────────────────────────────────────────────────────────
    // Closed (or no routine yet): render nothing. All hooks above run every
    // render, so this guard is safe and keeps the editor JSX from evaluating
    // (and dereferencing a null `auto`) while the page is on the stack but shut.
    if (!open || !auto) return null;

    return (
        <Page
            open={open}
            title={isNew ? t('routineedit.title_new') : t('routineedit.title_edit')}
            onClose={onClose}
            actions={<>
                {auto?.routine_cid && <FavoriteButton cid={auto.routine_cid} favorites={favorites} onToggle={onToggleFavorite} />}
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={saveEditor} disabled={!isDirty}>
                    <SaveIcon />
                </button>
            </>}
        >
            <main className="card-grid">
                <div className="editor-content">
                    {/* Disabled state — indicator + the Enable control, above
                        everything else so it can't be missed. */}
                    <DisabledBanner
                        disabled={!isNew && !enabled}
                        message={t('disabled.routine')}
                        onEnable={toggleEnabled}
                    />

                    {/* Name + description — a blank field auto-generates on save.
                        Label = the field noun, placeholder = the auto-generate hint;
                        the shared pattern for every auto-derivable text field. */}
                    <div className="separator-line">
                        <div className="field">
                            <label className="font-sm dim">{t('common.name')}</label>
                            <NameInput value={nameValue} onChange={onNameChange} placeholder={t('common.name_auto_placeholder')} />
                        </div>
                        <div className="field">
                            <label className="font-sm dim">{t('common.description_optional')}</label>
                            <AutoTextarea value={descValue}
                                onChange={e => onDescChange(e.target.value)}
                                placeholder={t('common.description_auto_placeholder')} />
                        </div>
                    </div>

                        {/* Editor section — header always shown when open */}
                        <div className="separator-line">
                            <div className="section-header">
                                <div className="name font-lg dim">
                                    {t('common.actions')}
                                    {!actionForm && (
                                        <button className="btn btn-icon btn-icon--small" onClick={openAddActionForm} title={t('routineedit.add_action')}><AddIcon /></button>
                                    )}
                                </div>
                            </div>

                        <>

                                {editAuto?.routine_cid && editActions.length === 0 && !actionForm && (
                                    <p className="detail-empty">{t('routineedit.no_actions')}</p>
                                )}

                                {editActions.map((action, index) => {
                                    const isEditing  = actionForm?.mode === 'edit' && actionForm.index === index;
                                    const isClosingA = closingActionIndex === index;
                                    const drawerOpen = isEditing && !isClosingA;
                                    const showForm   = isEditing || isClosingA;

                                    return (
                                        <div key={action._key ?? index}>
                                            <div data-action-row={index} style={getActionRowStyle(index)}>
                                                <SwipeRow className={`item-row${action.is_broken ? ` ${styles.actionBroken}` : ''}`}
                                                    disabled={!!actionForm}
                                                    onDelete={() => setPendingDeleteIdx(index)}
                                                    onDisable={action.enabled !== 0 ? () => setActionEnabled(index, false) : undefined}
                                                    onEnable={action.enabled === 0 ? () => setActionEnabled(index, true)  : undefined}
                                                    open={action.enabled === 0}>
                                                    <div className="item-header">
                                                        <span className="font-md flex-1 pointer"
                                                            onClick={() => {
                                                                if (isEditing) { setClosingActionIndex(index); }
                                                                else if (!actionForm) { setClosingActionIndex(null); openEditActionForm(index); }
                                                            }}>
                                                            {action.execution_order}: {(ACTION_TYPE_LABEL_KEYS[action.action_type] ? t(ACTION_TYPE_LABEL_KEYS[action.action_type]) : action.action_type).toUpperCase()}
                                                        </span>
                                                        <div className="row-actions">
                                                            {editActions.length > 1 && !actionForm && <span className="btn btn-icon drag-handle" title={t('home.drag_reorder')} onPointerDown={e => onActionDragDown(e, index)} onPointerMove={onActionDragMove} onPointerUp={onActionDragUp} onPointerCancel={onActionDragCancel}><DragIcon /></span>}
                                                        </div>
                                                    </div>
                                                    <div className="pl-xs">
                                                        {action.is_broken
                                                            ? <span className={styles.broken}>{t('routinelist.broken_missing', { refs: action.broken_cid || t('routinelist.unknown_ref') })}</span>
                                                            : <span className="font-sm dim">{actionSummary(action, devices, routines, groups, alertList, modes, { labelFor: fromCid }, t)}</span>
                                                        }
                                                        {action.on_error === 'abort' && <span className={styles.onErrorBadge}>{t('routineedit.stops_on_error')}</span>}
                                                    </div>
                                                </SwipeRow>
                                            </div>
                                            <div
                                                className={`drawer--inline${drawerOpen ? ' open' : ''}`}
                                                onTransitionEnd={() => {
                                                    if (isClosingA) { setActionForm(null); setClosingActionIndex(null); }
                                                }}
                                            >
                                                <div className="drawer-body">
                                                    {showForm && renderActionForm()}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}

                                {actionForm?.mode === 'add' && (
                                    <div className="drawer--inline open">
                                        <div className="drawer-body">{renderActionForm()}</div>
                                    </div>
                                )}
                        </>
                        </div>

                        {/* ── Fired by ── (hidden when created from a Watch/
                            Mode picker — the owner establishes that link itself) */}
                        {!hideWatches && (watches.length > 0 || onCreateWatch) && (
                            <div className="separator-line">
                                <div className="section-header">
                                    <div className="name font-lg dim">
                                        {t('routineedit.run_by')}
                                        <button className="btn btn-icon btn-icon--small" title={t('common.add')}
                                            onClick={openWatchSheet}><AddIcon/></button>
                                    </div>
                                </div>
                                {selectedWatchCids.length === 0 && (
                                    <p className="detail-empty">{t('routineedit.run_by_none')}</p>
                                )}
                                {selectedWatchCids.map(cid => {
                                    const watch = watches.find(tr => tr.watch_cid === cid);
                                    return (
                                        <div key={cid}>
                                            <SwipeRow className="item-row item-row--compact" onDelete={() => toggleWatch(cid)}>
                                                <div className="item-header">
                                                    <span className={`font-md row-inline gap-sm${watch ? ' pointer' : ''}`}
                                                        onClick={watch ? () => onOpenWatchEdit?.({ watch }) : undefined}>
                                                        {getWatchIcon(watch, groupIconByCid, serviceIconByEp)}{watch?.name ?? cid}
                                                    </span>
                                                </div>
                                            </SwipeRow>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                    {!isNew && (
                        <EditorFooter
                            send={send}
                            command={COMMANDS.ROUTINE_DELETE}
                            idParams={{ routine_cid: auto.routine_cid }}
                            itemName={nameValue || auto?.name}
                            label={t('routineedit.delete')}
                            title={t('routineedit.delete_title')}
                            enabled={enabled}
                            onDisable={toggleEnabled}
                            renderImpacts={r => (
                                <>
                                    <ImpactList heading={t('routines.fired_by_watches')}
                                        items={r.watches} keyOf={x => x.watch_cid} />
                                    <ImpactList heading={t('routines.called_by')}
                                        items={r.routines} keyOf={x => x.routine_cid} />
                                </>
                            )}
                            navGuardRef={navGuardRef}
                            onDeleted={() => onDeleted?.(auto.routine_cid)}
                        />
                    )}
                    </div>
            </main>

            {/* Discard unsaved changes */}
            <ModalConfirm
                open={discardOpen}
                title={t('common.discard_title')}
                body={t('routineedit.discard_body')}
                confirmLabel={t('common.discard')}
                danger={true}
                onConfirm={confirmDiscard}
                onCancel={() => { pendingNavRef.current = null; setDiscardOpen(false); }}
            />

            {/* Action delete confirm */}
            {pendingDeleteIdx != null && (() => {
                const action = editActions[pendingDeleteIdx];
                return (
                    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setPendingDeleteIdx(null)}>
                        <div className="modal">
                            <h2 className="font-xl">{t('routineedit.delete_step', { num: action?.execution_order, label: ACTION_TYPE_LABEL_KEYS[action?.action_type] ? t(ACTION_TYPE_LABEL_KEYS[action.action_type]) : t('routineedit.action_fallback') })}</h2>
                            <div className="modal-buttons">
                                <button className="btn" onClick={() => setPendingDeleteIdx(null)}>{t('common.cancel')}</button>
                                <button className="btn btn-primary" onClick={() => { deleteAction(pendingDeleteIdx); setPendingDeleteIdx(null); }}>{t('common.delete')}</button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            <BottomSheet
                open={actionTypeSheetOpen}
                title={t('routineedit.action_type')}
                options={ACTION_TYPE_OPTIONS.map(v => ({ value: v, label: t(ACTION_TYPE_LABEL_KEYS[v]) }))}
                value={actionForm?.draft?.action_type || ''}
                onSelect={v => onTypeChange(v)}
                onClose={() => setActionTypeSheetOpen(false)}
            />
            <BottomSheet
                open={deviceSheetOpen}
                title={t('routineedit.device_or_group')}
                options={routineSources.map(deviceOrGroupOption)}
                value={pickerGroupCid || pickerEpCid}
                onSelect={v => onPickerNodeChange(v)}
                onClose={() => setDeviceSheetOpen(false)}
            />
            <BottomSheet
                open={actionSheetOpen}
                title={t('routineedit.action_singular')}
                options={actionsList.map(action => {
                    const key = action.kind === 'command'
                        ? `cmd|${action.cluster_cid}|${action.command_id}`
                        : `attr|${action.cluster_cid}|${action.attribute_id}`;
                    const ambiguous = actionsList.filter(a => a.action_name === action.action_name).length > 1;
                    return {
                        value: key,
                        label: ambiguous
                            ? `${formatPascalCase(action.action_name)} (${formatPascalCase(action.cluster_name) ?? ''})`
                            : formatPascalCase(action.action_name),
                    };
                })}
                value={(() => {
                    const d = actionForm?.draft;
                    if (!d?.target_cid || !d?.kind) return '';
                    // For group targets, target_cid is a group cid — find the matching
                    // action in the list (loaded from a member) to get the cluster_cid
                    // needed to reconstruct the option key.
                    if (pickerGroupCid) {
                        const match = d.kind === 'command'
                            ? actionsList.find(a => a.kind === 'command'   && String(a.command_id)   === d.command_id)
                            : actionsList.find(a => a.kind === 'attribute' && String(a.attribute_id) === d.attribute_id);
                        if (!match) return '';
                        return d.kind === 'command'
                            ? `cmd|${match.cluster_cid}|${match.command_id}`
                            : `attr|${match.cluster_cid}|${match.attribute_id}`;
                    }
                    return d.kind === 'command'
                        ? `cmd|${d.target_cid}|${d.command_id}`
                        : `attr|${d.target_cid}|${d.attribute_id}`;
                })()}
                onSelect={v => {
                    const [kind, ...rest] = v.split('|');
                    if (kind === 'cmd') {
                        const [clusterCid, cmdIdStr] = rest;
                        const action = actionsList.find(a => a.kind === 'command' && a.cluster_cid === clusterCid && String(a.command_id) === cmdIdStr);
                        if (action) onActionChange(action);
                    } else {
                        const [clusterCid, attrIdStr] = rest;
                        const action = actionsList.find(a => a.kind === 'attribute' && a.cluster_cid === clusterCid && String(a.attribute_id) === attrIdStr);
                        if (action) onActionChange(action);
                    }
                }}
                onClose={() => setActionSheetOpen(false)}
            />
            <BottomSheet
                open={attrValueSheetOpen}
                title={t('routineedit.value')}
                options={(actionForm?.draft?.attr_value_options ?? []).map(o => ({
                    value: String(o.internal_value),
                    label: o.display_name || String(o.internal_value),
                }))}
                value={actionForm?.draft?.attr_value ?? ''}
                onSelect={v => updateDraft('attr_value', v)}
                onClose={() => setAttrValueSheetOpen(false)}
            />
            <BottomSheet
                open={routineSheetOpen}
                title={t('routineedit.routine')}
                options={(routines || []).filter(r => r.routine_cid !== editAuto?.routine_cid).map(r => ({ value: r.routine_cid, label: r.name }))}
                value={actionForm?.draft?.target_routine_cid || ''}
                onSelect={v => updateDraft('target_routine_cid', v)}
                onClose={() => setRoutineSheetOpen(false)}
            />
            <BottomSheet
                open={watchSheetOpen}
                title={t('routineedit.run_by_title')}
                options={[
                    ...watches.map(tr => ({ value: tr.watch_cid, label: tr.name || tr.watch_cid, icon: getWatchIcon(tr, groupIconByCid, serviceIconByEp) })),
                    ...newItemOption(ADD_WATCH, t('noun.watch'), !!onCreateWatch),
                ]}
                multiSelect
                values={pendingWatchCids}
                onSelect={handlePickWatch}
                onClose={commitWatchSheet}
                onCancel={() => setWatchSheetOpen(false)}
            />
            <BottomSheet
                open={onErrorSheetOpen}
                title={t('routineedit.if_fails_title')}
                options={[{ value: 'continue', label: t('routineedit.continue_next') }, { value: 'abort', label: t('routineedit.stop_routine') }]}
                value={actionForm?.draft?.on_error || 'continue'}
                onSelect={v => updateDraft('on_error', v)}
                onClose={() => setOnErrorSheetOpen(false)}
            />
            <BottomSheet
                open={alertSheetOpen}
                title={t('routineedit.alert_package')}
                options={[
                    ...alertList.filter(a => !a.is_system).map(a => ({ value: a.alert_id, label: a.name })),
                    ...newItemOption(ADD_ALERT, t('noun.alert'), !!onCreateAlert),
                ]}
                value={actionForm?.draft?.alert_id || ''}
                onSelect={v => {
                    if (v === ADD_ALERT) {
                        alertBaselineRef.current = newAlertId ?? null;
                        setAwaitingAlert(true);
                        setAlertSheetOpen(false);
                        onCreateAlert?.();
                        return;
                    }
                    updateDraft('alert_id', v);
                    setAlertSheetOpen(false);
                }}
                onClose={() => setAlertSheetOpen(false)}
            />
            <BottomSheet
                open={modeSheetOpen}
                title={t('routineedit.mode')}
                options={[
                    ...modes.map(m => ({ value: m.mode_cid, label: m.name, icon: <ModeGlyph mode={m} /> })),
                    { value: CLEAR_MODE, label: t('routineedit.clear_mode') },
                ]}
                value={actionForm?.draft?.mode_cid || ''}
                onSelect={v => { updateDraft('mode_cid', v); setModeSheetOpen(false); }}
                onClose={() => setModeSheetOpen(false)}
            />
            {(() => {
                const arg = argSchema?.args?.find(a => a.name === argSheetOpen);
                if (!arg) return null;
                const val = argValues[arg.name];
                if (arg.input_type === 'boolean') {
                    const options = [
                        ...(arg.is_optional ? [{ value: '', label: t('routineedit.no_value') }] : []),
                        { value: 'true',  label: t('routineedit.on_true')  },
                        { value: 'false', label: t('routineedit.off_false') },
                    ];
                    return (
                        <BottomSheet
                            open={true}
                            title={arg.name}
                            options={options}
                            value={val === undefined ? '' : String(val)}
                            onSelect={v => setArgValue(arg.name, v === '' ? undefined : v === 'true')}
                            onClose={() => setArgSheetOpen(null)}
                        />
                    );
                }
                if (arg.input_type === 'enum') {
                    return (
                        <BottomSheet
                            open={true}
                            title={arg.name}
                            options={arg.options.map(o => ({ value: String(o.value), label: o.label }))}
                            value={val === undefined || val === null ? '' : String(val)}
                            onSelect={v => setArgValue(arg.name, v === '' ? undefined : parseInt(v, 10))}
                            onClose={() => setArgSheetOpen(null)}
                        />
                    );
                }
                return null;
            })()}
        </Page>
    );
}
