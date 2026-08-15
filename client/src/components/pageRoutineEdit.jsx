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

import { CancelIcon, SaveIcon, DragIcon, FavoriteButton, AddIcon, ModeGlyph, serviceImageKey } from '../utils/Icons.jsx';
import { deviceOrGroupOption, byDeviceName, ServiceOptionLabel, getWatchIcon } from './_deviceComponents.jsx';
import { useState, useRef, useEffect } from 'react';
import { COMMANDS, formatPascalCase } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { deviceNameFromCid, qualifyLabel, commandLabel, paramValueLabel, newKey, argApplies, canRunInParallel } from '../utils/helpers.js';
import { useDragReorder } from '../hooks/useDragReorder.js';
import styles from './pageRoutineEdit.module.css';
import Page         from './_page.jsx';
import AutoNameFields from './_autoNameFields.jsx';
import MessageInput   from './_messageInput.jsx';
import BottomSheet, { newItemOption } from './_bottomSheet.jsx';
import EditorFooter, { ImpactList } from './_editorFooter.jsx';
import DisabledBanner  from './_disabledBanner.jsx';
import ReasonLine     from './_reasonLine.jsx';
import SwipeRow from './_swipeRow.jsx';
import { AskableArg, isHiddenArg } from './_argInput.jsx';
import AskMark from './_askMark.jsx';
import HelpButton, { HelpBody, HelpItem } from './_helpBody.jsx';
import RoutineValueField from './_routineValue.jsx';
import { PARAM_MARK, isMark, marksCommand, routineDisplayName, referenceValue, referenceParams } from '../../../shared/RoutineParam.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }      from '../context/I18nContext.jsx';
import { useLabel }  from '../context/LabelContext.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';

const { COMMAND_GET_ARG_SCHEMA, ROUTINE_GET_ENDPOINT_ACTIONS, ROUTINE_GET_GROUP_ACTIONS, ROUTINE_GET_WATCHES, WATCH_GET, WATCH_UPDATE } = COMMANDS;

// ── Helpers ───────────────────────────────────────────────────────────────────

// Translation keys for stored action types (resolved with t() at each use).
const ACTION_TYPE_LABEL_KEYS = {
    command:           'routineedit.type_control',
    write_attribute:   'routineedit.type_control',  // same label — kind is the internal fork
    delay:             'routineedit.type_delay',
    run_routine:       'routineedit.type_run_routine',
    alert:             'routineedit.type_alert',
    notify:            'routineedit.type_notify',
    // set_mode / clear_mode share one "Change Mode" picker entry (value
    // 'set_mode'); the "Clear active mode" sentinel row forks to clear_mode at save.
    set_mode:          'routineedit.type_set_mode',
    clear_mode:        'routineedit.type_set_mode',
};

// Types shown in the action type picker. "Send a Message" was retired — App
// Notification is now a channel of the Alert action.
const ACTION_TYPE_OPTIONS = [
    'command', 'delay', 'run_routine', 'notify', 'alert', 'set_mode',
];

// Channels a `notify` action can address a person through. These ARE the
// action_type values Notification._dispatch keys its senders off, which is why
// they are spelled the server's way rather than given friendlier internal names
// — one word, one meaning, all the way to the outcome row.
const NOTIFY_CHANNELS = ['app_notification', 'email'];

// Who the EMAIL reaches. 'specific' resolves to a single user_id.
// ⚠ NOT the app notification, which goes to the whole house by design — the
// inbox is one shared board and ack clears it for everyone. That is why this
// picker only appears once 'email' is among the chosen channels.
const NOTIFY_AUDIENCES = ['all', 'role', 'specific'];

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
            // A marked command IS the "?" — the row reads "Front Door — ?", and
            // the caller's choice fills it in wherever the routine is named.
            const cmd     = marksCommand(action) ? PARAM_MARK
                          : commandLabel(action.command || PARAM_MARK, t);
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
            // This row's params ARE its answer to the called routine's "?", so the
            // row names what it will actually run: "Run Cool To (?=73)".
            const target = routines?.find(r => r.routine_cid === action.target_routine_cid);
            const name   = target
                ? routineDisplayName(target.name, !!target.is_parameterized,
                                     paramValueLabel(referenceValue(action.params), t))
                : (action.target_routine_cid ?? '?');
            return t('routineedit.summary_run', { name });
        }
        case 'alert': {
            const p = tryParse(action.params);
            const target = (alerts || []).find(a => a.alert_id === p.alert_id);
            return t('routineedit.summary_alert', { name: target?.name ?? p.alert_id ?? '?' });
        }
        case 'notify': {
            // The MESSAGE is deliberately absent from this line: it belongs to
            // the routine, not to any one action, and repeating it on every
            // notify row would suggest each carries its own.
            const p = tryParse(action.params);
            const list = p.channels ?? (p.channel ? [p.channel] : []);
            const channel = list.map(c => t(`routineedit.channel_${c}`, {}) || c).join(' + ') || '?';
            // An app-only step stores no audience because it has none — say
            // "everyone" rather than printing a default nothing chose.
            const audience = !list.includes('email')
                ? t('routineedit.audience_all')
                : p.target_users === 'role'
                    ? (p.target_role ?? '?')
                    : t(`routineedit.audience_${p.target_users || 'all'}`);
            return t('routineedit.summary_notify', { channel, audience });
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
    const severity = useSeverity();
    const isNew = !auto?.routine_cid;

    // The page's own edge, tinted from the SAME resolution the card in the list
    // uses — so a broken routine does not go quiet the moment it is opened.
    // Suppressed while new: a record still being built has nothing wrong with it
    // yet, and colouring the page the user is mid-way through filling in reports
    // their unfinished work as a fault.
    const { level: sevLevel, reasonKey, reasonVars } = severity.forRecord(isNew ? null : auto, devices, routines);

    // ── Self-loaded picker context ───────────────────────────────────────────
    // Watches (for the "Fired by" picker + name) and groups (for the action
    // device/group picker) load on open.
    const [watches, setWatches] = useState([]);
    const [groups,   setGroups]   = useState([]);
    const [modes,    setModes]    = useState([]);   // for the Change Mode action picker

    // Representative service icon per group, read from the synthetic is_group
    // device DEVICE_GET_ALL emits alongside real devices. Shared by the action
    // picker and the Fired-by watch icons.
    const groupImageByCid = new Map((devices || []).filter(d => d.is_group).map(d => [d.device_cid, serviceImageKey(d.services?.[0])]));
    // Resolved service image per endpoint — resolves a watch source's device image.
    const serviceImageByEp = new Map((devices || []).flatMap(d => (d.services || []).map(s => [s.endpoint_cid, serviceImageKey(s)])));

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
                // endpoint_type_name rides along so the action picklist can ask
                // for this TYPE's word for a command — an annunciator says
                // Start/Stop where a lamp says On/Off (commandLabel).
                out.push({ node_cid: d.node_cid, endpoint_cid: s.endpoint_cid, name: label, location,
                           image_key: serviceImageKey(s), endpoint_type_name: s.endpoint_type_name ?? null });
            }
        }
        for (const g of (groups || [])) {
            if (!g.has_commands) continue;
            out.push({ is_group: true, cluster_group_cid: g.cluster_group_cid, name: g.name, image_key: groupImageByCid.get(g.cluster_group_cid) ?? null });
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

    // From the one app-wide counter (see newKey) — a per-mount ref restarts each
    // time this editor opens while the rows it keyed are still in state.
    const nextActionKey = () => newKey('ak');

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

    // The endpoint type of whatever the action picker points at, which is what
    // lets a command be named in this SERVICE's words — an annunciator says
    // Start/Stop where a lamp says On/Off. A group has no one type (its members
    // need not agree on one), so a group target gets the generic word.
    const pickedTypeName = routineSources.find(x => x.endpoint_cid === pickerEpCid)?.endpoint_type_name ?? null;

    // One word for one action, wherever it is printed — the closed picker and
    // the open sheet must not disagree, and they did: the sheet spaced the raw
    // identifier while the picker went through the i18n rule, so a lock offered
    // "Lock Door" and then read back "Lock". Commands go through the rule (which
    // is where a type's override lives); an attribute is not a command and keeps
    // its spaced name.
    function actionLabel(action) {
        return action.kind === 'command'
            ? commandLabel(action.action_name, t, pickedTypeName)
            : formatPascalCase(action.action_name);
    }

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
        // Name and description go up exactly as shown. A blank field, or one
        // the Auto toggle has marked, hands the wording to the server, which derives it
        // from the actions just saved and returns what it stored — so an edited
        // routine can never keep a stale auto name. See shared/Utils.js
        // (AUTO_NAME_PREFIX) and server AutoName.js.
        const name = nameValue.trim();
        const description = descValue.trim();
        const message_template = msgValue.trim() || null;
        const actions = currentActions.map(a => ({
            action_type:          a.action_type,
            target_cid:           a.target_cid           ?? null,
            command:              a.command              ?? null,
            params:               a.params               ?? null,
            delay_ms:             a.delay_ms             ?? null,
            target_routine_cid:   a.target_routine_cid   ?? null,
            on_error:             a.on_error             ?? 'continue',
            enabled:              a.enabled === 0 ? 0 : 1,
            is_parallel:          a.is_parallel ? 1 : 0,
        }));
        try {
            let cid = auto.routine_cid;
            // The response carries the text as STORED — derived when the field
            // was auto, as typed when it was not — so the list reflects the row
            // without a re-fetch.
            let stored;
            if (cid) {
                stored = await send(COMMANDS.ROUTINE_UPDATE, { routine_cid: cid, name, description, message_template, enabled: enabled ? 1 : 0, actions });
            } else {
                stored = await send(COMMANDS.ROUTINE_CREATE, { name, description, actions });
                cid = stored.routine_cid;
            }
            onSaved({ ...auto, routine_cid: cid,
                name:        stored?.name        ?? name,
                description: stored?.description ?? description,
                // Server-derived, like name/description: whether this routine
                // now asks its callers for a value. Carried through because the
                // upserted object IS the list entry every other surface reads —
                // omit it and a new "Cool To ?" shows no value input anywhere
                // until the next full refetch.
                is_parameterized: stored?.is_parameterized ?? false,
                enabled: enabled ? 1 : 0, actions: currentActions, action_count: currentActions.length });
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
            a.enabled === 0 ? 0 : 1, a.is_parallel ? 1 : 0,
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
            setMsgValue(full.message_template || '');
            setDescValue(full.description || '');
            setEnabled(full.enabled !== 0);
            setEditActions(sorted);
            setActionForm(null);
            loadedSig.current = `${(full.name || '').trim()}|${(full.description || '').trim()}|`
                + `${(full.message_template || '').trim()}|${actionsSig(sorted)}`;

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
    // Held verbatim, "*" and all. A field left blank or marked with a leading
    // "*" is the SERVER's to word (AutoName.js), which is what lets an auto name
    // follow a rename made anywhere else; deleting the "*" claims it back.
    const [nameValue, setNameValue] = useState(auto?.name || '');
    const [descValue, setDescValue] = useState(auto?.description || '');
    // What this routine is ABOUT — the situation, stated once (migration 2034).
    // It lives on the routine rather than on an action because the mechanism
    // (which channel, which speaker, what order) belongs to actions and the
    // situation does not.
    //
    // ⚠ AN URGENCY FIELD SAT HERE AND IS GONE (migration 2035). How loud a
    // routine is, is said by the actions it runs — a Play carries its own
    // Urgency argument, and a routine that emails AND sounds a siren is
    // visibly louder than one that posts a notification. A number in a field
    // was a second answer to the same question.
    const [msgValue, setMsgValue] = useState(auto?.message_template || '');
    const onNameChange = (v) => setNameValue(v);
    const onDescChange = (v) => setDescValue(v);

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
            // The COMMAND is the question — the caller picks Lock or Unlock, On
            // or Off. Held apart from `command` so unticking the box restores the
            // command that was picked instead of leaving the row with nothing.
            ask_command:           false,
            kind:                  '',    // 'command' | 'attribute' | ''
            attribute_id:          '',    // attribute ID as string, attribute kind only
            attr_value:            '',    // value to write, attribute kind only
            attr_value_category:   '',    // 'discrete' | 'numeric', attribute kind only
            attr_value_options:    [],    // value_options from selected attribute entry
            params:                '',
            delay_secs:            '0',
            target_routine_cid:   '',
            run_params:           null,   // answer to a called routine's "?"
            alert_id:             '',
            mode_cid:             '',    // set_mode target; CLEAR_MODE sentinel = clear_mode
            channels:             [],    // notify: one or both of NOTIFY_CHANNELS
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
            // A run_routine row's params ARE its answer to the callee — the same
            // column, read as a reference rather than as command arguments.
            run_params:            a.action_type === 'run_routine' ? (a.params || null) : null,
            on_error:              a.on_error || 'continue',
            is_parallel:           a.is_parallel ? 1 : 0,
        };
        const p = tryParse(a.params);

        setActionForm({ mode: 'edit', index, draft, dirty: false });
        setActionsList([]); setArgSchema(null); setArgValues({});

        if (a.action_type === 'notify') {
            const p = tryParse(a.params);
            // `channel` is the pre-merge spelling; no stored row uses it, but a
            // row written by a stale tab would otherwise open with no channel.
            draft.channels     = p.channels ?? (p.channel ? [p.channel] : []);
            draft.target_users = p.target_users ?? 'all';
            draft.target_role  = p.target_role  ?? '';
            draft.user_id      = p.user_id      ?? '';
        }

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
        let asking    = false;

        if (p.attribute_id !== undefined) {
            // write_attribute action — match by cluster_cid + attribute_id
            match = actions.find(a =>
                a.kind === 'attribute' &&
                a.cluster_cid === cluster_cid &&
                String(a.attribute_id) === String(p.attribute_id)
            );
        } else if (isMark(command_name_or_attr_name)) {
            // The command itself is the question, so there is no one action to
            // restore — every state command on this cluster is equally the
            // answer. The first stands in as the representative (it carries the
            // cluster and kind the form needs) and the box below says the caller
            // chooses; the picker shows the question, not this stand-in.
            match  = actions.find(a =>
                a.kind === 'command' && a.cluster_cid === cluster_cid && a.state_value != null);
            asking = true;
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
            ask_command:         asking,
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

    /**
     * The choice already made, said in terms that outlive the service it was made
     * on: a cluster plus a command (or attribute) id means the same thing on every
     * service of the same type. The cluster id is read off the actions list rather
     * than the draft, because a group's target_cid names the group, not a cluster.
     */
    function carriedSelection(draft, actions) {
        if (!draft?.kind || !draft.target_cid) return null;
        const onPickedCluster = a => draft.target_cid.startsWith('Group.') || a.cluster_cid === draft.target_cid;
        const entry = actions.find(a => a.kind === draft.kind && onPickedCluster(a) && (
            draft.kind === 'command'
                ? String(a.command_id)   === String(draft.command_id)
                : String(a.attribute_id) === String(draft.attribute_id)));
        if (!entry) return null;
        return {
            kind:         draft.kind,
            cluster_id:   parseId(entry.cluster_cid).cluster_id,
            command_id:   draft.command_id,
            attribute_id: draft.attribute_id,
            ask_command:  !!draft.ask_command,
            attr_value:   draft.attr_value,
            args:         argValues,
        };
    }

    /**
     * Re-apply a carried selection to a newly picked target. Pointing an action at
     * a different service is not a decision to compose the action again: where the
     * new target offers the same cluster and the same command or attribute, the
     * command, the value and the arguments all still stand. Returns false when the
     * new target offers no equivalent — only then does the form start over.
     */
    function applyCarriedSelection(carry, actions, group_cid) {
        if (!carry) return false;
        const match = actions.find(a =>
            a.kind === carry.kind &&
            parseId(a.cluster_cid).cluster_id === carry.cluster_id && (
                carry.kind === 'command'
                    ? String(a.command_id)   === String(carry.command_id)
                    : String(a.attribute_id) === String(carry.attribute_id)));
        if (!match) return false;

        const options = match.kind === 'attribute' ? (match.value_options ?? []) : [];
        // A value comes along only if the new attribute still accepts it — a
        // discrete value the new service never offers would be a broken row.
        const keepValue = match.kind === 'attribute' && carry.attr_value !== '' && (
            isMark(carry.attr_value) ||
            match.value_category !== 'discrete' ||
            options.some(o => String(o.internal_value) === String(carry.attr_value)));
        // The mark survives only where it would still be offered: two state
        // commands make the choice, and a group is never asked (askCommandOffered).
        const keepAsk = carry.ask_command && !group_cid && actions.filter(a =>
            a.kind === 'command' && a.cluster_cid === match.cluster_cid && a.state_value != null).length > 1;

        setActionForm(prev => prev ? { ...prev, dirty: true, draft: { ...prev.draft,
            target_cid:          group_cid || match.cluster_cid,
            command:             match.action_name,
            ask_command:         keepAsk,
            kind:                match.kind,
            command_id:          match.kind === 'command'   ? match.command_id           : '',
            attribute_id:        match.kind === 'attribute' ? String(match.attribute_id) : '',
            attr_value_category: match.kind === 'attribute' ? match.value_category       : '',
            attr_value_options:  options,
            attr_value:          keepValue ? carry.attr_value : '',
        } } : prev);

        if (match.kind === 'command') {
            loadArgSchema(match.cluster_cid, match.command_id,
                Object.keys(carry.args ?? {}).length > 0 ? carry.args : null);
        }
        return true;
    }

    async function onPickerNodeChange(value) {
        // Read before the reset below, off the list the draft was composed
        // against — the new target gets it back if it can honour it.
        const carry = carriedSelection(actionForm?.draft, actionsList);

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
            if (applyCarriedSelection(carry, actions, value)) return;
            if (actions.length === 1) onActionChange(actions[0], value);
            return;
        }

        // Individual service — value is its endpoint_cid. Set the node + endpoint
        // and load that endpoint's actions directly (no node-detail enumeration).
        setPickerGroupCid('');
        const node_cid = parseId(value).node_cid;
        setPickerNodeCid(node_cid);
        setPickerEpCid(value);
        const actions = await loadEndpointActions(value);
        if (applyCarriedSelection(carry, actions, '')) return;
        if (actions.length === 1) onActionChange(actions[0], '');
    }

    // group_cid is passed in by the picker, which knows the group it just
    // selected; the state behind pickerGroupCid is a render behind that.
    function onActionChange(action, group_cid = pickerGroupCid) {
        // For group targets, keep the group cid as target_cid rather than the
        // individual cluster cid from the actions list (which came from a member).
        const effectiveTargetCid = group_cid || action.cluster_cid;
        setActionForm(prev => {
            if (!prev) return prev;
            return {
                ...prev, dirty: true,
                draft: {
                    ...prev.draft,
                    target_cid:          effectiveTargetCid,
                    command:             action.action_name,
                    // Picking an action that reaches no state is picking one that
                    // has no alternatives to be asked between.
                    ask_command:         prev.draft.ask_command && action.state_value != null,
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
            // "Don't wait" — re-checked against the rule rather than trusted
            // from the draft. A target changed after the toggle was set (a lamp
            // swapped for a speaker) would otherwise keep a flag the executor
            // will refuse, and the row would claim something untrue forever.
            is_parallel:           draft.is_parallel && canRunInParallel(draft, devices) ? 1 : 0,
            target_cid:            null,
            command:               null,
            params:                null,
            delay_ms:              null,
            target_routine_cid:    null,
            is_dangling:           0,
        };

        switch (draft.action_type) {
            // One picker composes both: an existing row opens as 'write_attribute'
            // and a new one as 'command', and the kind below is what actually
            // forks them. Reaching this switch under either name must save the
            // same row — otherwise editing a stored write_attribute drops its
            // target on the way out.
            case 'write_attribute':
            case 'command':
                if (draft.kind === 'attribute') {
                    action.action_type = 'write_attribute';
                    action.target_cid  = draft.target_cid || null;
                    action.command     = draft.command || null;   // attribute name stored for summary
                    if (draft.attribute_id !== '' && draft.attr_value !== '') {
                        // The mark is stored verbatim — it is not a value to be
                        // coerced, it is the absence of one.
                        const rawVal = isMark(draft.attr_value)
                            ? PARAM_MARK
                            : draft.attr_value_category === 'numeric'
                                ? Number(draft.attr_value)
                                : draft.attr_value;
                        action.params = JSON.stringify({ attribute_id: Number(draft.attribute_id), value: rawVal });
                    }
                } else {
                    action.target_cid  = draft.target_cid || null;
                    // The mark goes in the command's own slot: this row sends
                    // whichever of the cluster's state commands the caller picks.
                    action.command     = draft.ask_command ? PARAM_MARK : (draft.command || null);
                    if (argSchema?.args?.length > 0) {
                        const paramsObj = {};
                        for (const arg of argSchema.args) {
                            // Same predicate the editor renders by: an argument
                            // the user was never shown (Duration on a sound that
                            // does not loop) must not be stored from a value left
                            // behind by an earlier urgency.
                            if (!argApplies(arg, argValues)) continue;
                            const val = argValues[arg.name];
                            if (val !== undefined) paramsObj[arg.name] = val;
                        }
                        // Transition time is hidden in the UI; send 0 (instant) for
                        // any command that takes it (LevelControl etc.). Asked of
                        // _argInput so the hide rule and the substitution agree.
                        if (argSchema.args.some(isHiddenArg)) paramsObj.TransitionTime = 0;
                        if (Object.keys(paramsObj).length > 0) action.params = JSON.stringify(paramsObj);
                    }
                }
                break;
            case 'delay':
                action.delay_ms = Math.round(Number(draft.delay_secs || 0) * 1000);
                break;
            case 'run_routine':
                action.target_routine_cid = draft.target_routine_cid || null;
                action.params             = draft.run_params || null;
                break;
            case 'alert':
                action.params = JSON.stringify({ mode: 'package', alert_id: draft.alert_id });
                break;
            case 'notify': {
                // Only the fields that are actually applied get stored. A
                // target_role left behind from an earlier 'role' choice would
                // otherwise ride along on an 'all' row and read as a rule that
                // is not being applied — the same trap argApplies guards on the
                // command side.
                //
                // ★ THE AUDIENCE IS THE EMAIL'S ALONE. An app notification goes
                // to the whole house, so an app-only step stores no addressing
                // at all rather than storing a "Who" nothing consults.
                const channels = draft.channels || [];
                const p = { channels };
                if (channels.includes('email')) {
                    p.target_users = draft.target_users || 'all';
                    if (p.target_users === 'role')     p.target_role = draft.target_role || null;
                    if (p.target_users === 'specific') p.user_id     = draft.user_id     || null;
                }
                action.params = JSON.stringify(p);
                break;
            }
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

        // Only one argument in a routine may carry the mark — the routine asks
        // ONE question. Once one does, the rest offer no box.
        const askedName = argSchema.args.find(a => isMark(argValues[a.name]))?.name ?? null;

        // An argument whose condition isn't met is not offered — an annunciator's
        // Duration does nothing unless the urgency picks a sound that loops. The
        // save path asks the same question, so a value set and then stranded by a
        // changed urgency is never written.
        return argSchema.args.filter(arg => argApplies(arg, argValues)).map(arg => (
            <AskableArg
                key={arg.argument_id}
                arg={arg}
                value={argValues[arg.name]}
                onChange={v => setArgValue(arg.name, v)}
                askedElsewhere={askedName !== null && askedName !== arg.name}
            />
        ));
    }

    // ── Render: device + command picker ───────────────────────────────────────

    function renderActionPicker() {
        const { draft } = actionForm;

        // Is there a set of mutually exclusive states this cluster can be
        // commanded into? state_value is the server's answer (from the command
        // catalog, the same source the device page's buttons come from), and two
        // of them is what makes a choice.
        const askCommandOffered = draft.kind === 'command' && !pickerGroupCid && !!draft.target_cid
            && actionsList.filter(a => a.kind === 'command'
                && a.cluster_cid === draft.target_cid && a.state_value != null).length > 1;

        return (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
                <div className="field">
                    <label className="dim">{t('common.device_or_group')}</label>
                    <button className="sheet-trigger" onClick={() => setDeviceSheetOpen(true)}>
                        {(() => {
                            if (pickerGroupCid) {
                                const g = (routineSources || []).find(d => d.cluster_group_cid === pickerGroupCid);
                                return <ServiceOptionLabel image_key={g?.image_key} isGroup
                                    label={g?.name ?? (groups || []).find(x => x.cluster_group_cid === pickerGroupCid)?.name ?? pickerGroupCid} />;
                            }
                            if (pickerEpCid || pickerNodeCid) {
                                // Selected service: full location path via the shared resolver
                                // so the closed watch matches the open picklist (the compact
                                // action summaries keep the minimal suffix); icon from the flat
                                // service entry.
                                const svc = (routineSources || []).find(x => x.endpoint_cid === pickerEpCid);
                                return <ServiceOptionLabel image_key={svc?.image_key}
                                    label={pickerEpCid ? fromCid(pickerEpCid, { fullPath: true }).qualified : pickerNodeCid} />;
                            }
                            return <span className="sheet-trigger-placeholder">{t('common.select_device_group')}</span>;
                        })()}
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                </div>

                {actionsLoading && <span className="status-loading">{t('routineedit.loading_actions')}</span>}

                {/* The action picklist, with the "?" in place of the COMMAND in
                    front of it — the On/Off and Lock/Unlock case. A lock has no
                    value to write, only commands and the states they reach, so
                    what varies between callers is WHICH command is sent. The
                    mark is offered only where there is a genuine choice to be
                    asked about: two or more commands on this cluster that reach
                    a named state. Group targets are excluded — the server
                    resolves the option list from a live cluster, and a group is
                    not one — so without the mark the picklist stands alone. */}
                {(pickerEpCid || pickerGroupCid) && !actionsLoading && actionsList.length > 0 && (
                    <AskMark
                        label={t('routineedit.action_singular')}
                        offered={askCommandOffered}
                        asking={!!draft.ask_command}
                        onToggle={next => updateDraft('ask_command', next)}
                    >
                        <button className="sheet-trigger" onClick={() => setActionSheetOpen(true)}>
                            {draft.ask_command
                                // Asking, so no one command is the answer — the
                                // stand-in behind this would read as a promise to
                                // send it.
                                ? <span className="dim">{t('routineedit.ask_pending')}</span>
                                : draft.target_cid && draft.command
                                ? <span>{(() => {
                                    const ambiguous = actionsList.filter(a => a.action_name === draft.command).length > 1;
                                    const shown = commandLabel(draft.command, t, pickedTypeName);
                                    return ambiguous
                                        ? `${shown} (${formatPascalCase(actionsList.find(a => a.cluster_cid === draft.target_cid && a.action_name === draft.command)?.cluster_name) ?? ''})`
                                        : shown;
                                })()}</span>
                                : <span className="sheet-trigger-placeholder">{t('routineedit.select_action')}</span>}
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                    </AskMark>
                )}

                {/* The written attribute's value, behind the same "?" the command
                    args get — the thermostat setpoint case this whole feature
                    exists for. The mark governs whichever of the three value
                    inputs the attribute calls for, so it wraps all of them. */}
                {draft.kind === 'attribute' && draft.attribute_id !== '' && (
                    <AskMark
                        label={t('common.value')}
                        asking={isMark(draft.attr_value)}
                        onToggle={next => updateDraft('attr_value', next ? PARAM_MARK : '')}
                    >
                        {isMark(draft.attr_value) && (
                            <p className="font-sm dim">{t('routineedit.ask_when_used')}</p>
                        )}

                        {!isMark(draft.attr_value) && draft.attr_value_category === 'discrete' && (
                            <button className="sheet-trigger" onClick={() => setAttrValueSheetOpen(true)}>
                                {draft.attr_value !== ''
                                    ? <span>{draft.attr_value_options.find(o => String(o.internal_value) === String(draft.attr_value))?.display_name ?? draft.attr_value}</span>
                                    : <span className="sheet-trigger-placeholder">{t('common.select_value')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        )}

                        {!isMark(draft.attr_value) && draft.attr_value_category === 'numeric' && (
                            <input type="number" step="1" value={draft.attr_value}
                                onChange={e => updateDraft('attr_value', e.target.value)} />
                        )}
                    </AskMark>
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
                                    ? <span>{routineDisplayName(selectedRoutine.name, !!selectedRoutine.is_parameterized,
                                                                paramValueLabel(referenceValue(draft.run_params), t))}</span>
                                    : <span className="sheet-trigger-placeholder">{t('routineedit.select_routine')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                        {/* Calling a routine that asks for a value means
                            answering it — this routine is its caller like any
                            other. The answer may itself be this routine's own
                            "?", which is how a value passes down a chain. */}
                        {selectedRoutine?.is_parameterized && (
                            <RoutineValueField
                                send={send}
                                routine_cid={draft.target_routine_cid}
                                value={referenceValue(draft.run_params)}
                                onChange={v => updateDraft('run_params', referenceParams(v))}
                            />
                        )}
                        <p className={styles.formNote}>{t('routineedit.recursion_note')}</p>
                    </>
                );
            }

            case 'notify': {
                // One step, one or both channels — telling somebody is a single
                // intent, and two rows that always moved together were two
                // things to order and manage for no gain.
                const channels = draft.channels || [];
                const toggleChannel = (c) => updateDraft('channels',
                    channels.includes(c) ? channels.filter(x => x !== c) : [...channels, c]);
                return (
                    <>
                        <div className="field">
                            <label className="dim">{t('routineedit.channel')}</label>
                            <div className="row-inline gap-sm">
                                {NOTIFY_CHANNELS.map(c => (
                                    <button key={c}
                                        className={`btn ${channels.includes(c) ? 'btn-primary' : 'btn-secondary'}`}
                                        onClick={() => toggleChannel(c)}>
                                        {t(`routineedit.channel_${c}`)}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {/* ★ ONLY THE EMAIL HAS AN AUDIENCE. The app notification
                            goes to the whole house — one shared inbox, and ack
                            clears it for everyone — so offering a "Who" for an
                            app-only step would promise targeting nothing
                            performs. It used to, and "By role" silently posted
                            to everybody. */}
                        {channels.includes('email') && <>
                            <div className="field">
                                <label className="dim">{t('routineedit.audience')}</label>
                                <div className="row-inline gap-sm">
                                    {NOTIFY_AUDIENCES.map(a => (
                                        <button key={a}
                                            className={`btn ${(draft.target_users || 'all') === a ? 'btn-primary' : 'btn-secondary'}`}
                                            onClick={() => updateDraft('target_users', a)}>
                                            {t(`routineedit.audience_${a}`)}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {draft.target_users === 'role' && (
                                <div className="field">
                                    <label className="dim">{t('routineedit.role')}</label>
                                    <input type="text" value={draft.target_role || ''}
                                        onChange={e => updateDraft('target_role', e.target.value)} />
                                </div>
                            )}
                        </>}
                        {/* ★ NEITHER THE MESSAGE NOR THE SUBJECT IS ASKED FOR
                            HERE. The message belongs to the routine so the app
                            notification, the email and anything spoken are one
                            sentence. The email's subject is the routine's NAME,
                            for the same reason: a routine already says what it
                            is about, twice was a chance to disagree. */}
                        <p className={styles.formNote}>{t('routineedit.notify_message_note')}</p>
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
                canSave = !!(draft.target_cid && (draft.command || draft.ask_command));
                if (canSave && argSchemaLoading) canSave = false;
                if (canSave && argSchema?.args?.length > 0) {
                    for (const arg of argSchema.args) {
                        // A mandatory argument that does not currently apply is
                        // not rendered, so demanding it would make the form
                        // unsaveable with nothing on screen to fix.
                        if (!arg.is_optional && argApplies(arg, argValues)) {
                            const val = argValues[arg.name];
                            if (val === undefined) { canSave = false; break; }
                            if (!arg.is_nullable && val === null) { canSave = false; break; }
                        }
                    }
                }
            }
        }
        if (draft.action_type === 'run_routine') canSave = !!draft.target_routine_cid;
        if (draft.action_type === 'notify') {
            // A role is only required when the email is the thing being
            // addressed — an app-only step never asks for one.
            const channels = draft.channels || [];
            canSave = channels.length > 0
                && (!channels.includes('email')
                    || draft.target_users !== 'role'
                    || !!draft.target_role);
        }
        if (draft.action_type === 'alert') canSave = !!draft.alert_id;
        if (draft.action_type === 'set_mode') canSave = !!draft.mode_cid;

        return (
            <div className="editor-form">
                {/* The form shows only the controls the chosen type needs, so
                    what is on screen never adds up to the whole vocabulary —
                    the ⓘ is where the rest of it is written down. */}
                <div className="row mb-sm">
                    <h4>{isNewAction ? t('routineedit.add_action') : t('routineedit.edit_action')}</h4>
                    <span className="ml-auto">
                        <HelpButton title={t('help.action.title')}>
                            <HelpBody lead={t('help.action.lead')}>
                                <HelpItem term={t('routineedit.action_type')}      desc={t('help.action.type')} />
                                <HelpItem term={t('common.device_or_group')}       desc={t('help.action.target')} />
                                <HelpItem term={t('routineedit.action_singular')}  desc={t('help.action.action')} />
                                <HelpItem term={t('help.action.settings_term')}    desc={t('help.action.settings')} />
                                <HelpItem term={PARAM_MARK}                        desc={t('help.action.ask')} />
                                <HelpItem term={t('routineedit.if_fails')}         desc={t('help.action.on_error')} />
                            </HelpBody>
                        </HelpButton>
                    </span>
                </div>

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

                {/* "Don't wait" — offered only where the executor will honour it
                    (canRunInParallel: never a delay, never a noisemaker). The
                    label describes the effect on the NEXT line, because that is
                    what the flag actually controls, and it stays true whether
                    one line is marked or five. */}
                {draft.action_type && canRunInParallel(draft, devices) && (
                    <>
                        <label className="drawer-item drawer-item--spread">
                            <span className="dim">{t('routineedit.dont_wait')}</span>
                            <span className="toggle-switch">
                                <input type="checkbox" checked={!!draft.is_parallel}
                                    onChange={e => updateDraft('is_parallel', e.target.checked ? 1 : 0)} />
                                <span className="toggle-slider" />
                            </span>
                        </label>
                        <div className="drawer-item"><span className="dim font-sm">
                            {t('routineedit.dont_wait_hint')}
                        </span></div>
                    </>
                )}

                {/* ⚠ HIDDEN ON A PARALLEL LINE, not just ignored. By the time one
                    fails the routine has moved on, so "stop the routine" has
                    nothing left to stop — the executor records it as a failure
                    instead. Offering a setting that quietly means something else
                    is how a debugging session gets spent a year from now. */}
                {draft.action_type && draft.action_type !== 'delay' && !draft.is_parallel && (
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
        `${nameValue.trim()}|${descValue.trim()}|${msgValue.trim()}|${actionsSig(editActions)}` !== loadedSig.current
        || !sameSet(selectedWatchCids, origWatchCids)
        || !!actionForm?.dirty
    );


    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'routineedit.discard_body',
    });


    // ── Render ────────────────────────────────────────────────────────────────
    // Closed (or no routine yet): render nothing. All hooks above run every
    // render, so this guard is safe and keeps the editor JSX from evaluating
    // (and dereferencing a null `auto`) while the page is on the stack but shut.
    if (!open || !auto) return null;

    return (
        <Page
            open={open}
            title={isNew ? t('routineedit.title_new') : t('routineedit.title_edit')}
            severity={sevLevel}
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

                    {/* ★ WHY IT IS BROKEN, on the page that can fix it. The card
                        in the list has carried this sentence for as long as
                        ReasonLine has existed; the editor the user taps THROUGH
                        to said nothing, so the one screen with the controls to
                        repair the fault was the one screen that would not name
                        it. Same key as the card and the System Monitor's Broken
                        row, so all three word it identically.

                        Resolved with `devices` and `routines` in hand, which the
                        card cannot do — so the names of the devices that broke
                        this record come out right here even when the card shows
                        the sentence alone. */}
                    <ReasonLine reasonKey={reasonKey} reasonVars={reasonVars} />

                    {/* Name + description, with the Auto toggle that hands each
                        field to the server or takes it back. Shared with the
                        watch editor — the two rendered identical copies of this
                        block, and any record that gains a deriver gets it free. */}
                    <AutoNameFields
                        name={nameValue}        onNameChange={onNameChange}
                        description={descValue} onDescriptionChange={onDescChange}
                    />

                    {/* ★ ONE MESSAGE, EVERY CHANNEL. Written here rather than on
                        each action so the app notification, the email body and
                        anything spoken are the same sentence by construction.
                        Actions reference it as {message}; MessageInput's Braces
                        button lists every token including that one. */}
                    <div className="field">
                        <label className="dim">{t('routineedit.message')}</label>
                        <MessageInput
                            value={msgValue}
                            onChange={setMsgValue}
                            placeholder={t('routineedit.message_placeholder')}
                        />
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
                                                <SwipeRow className={`item-row${action.is_dangling ? ` ${styles.actionBroken}` : ''}`}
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
                                                            {editActions.length > 1 && !actionForm && <span className="btn btn-icon drag-handle" title={t('common.drag_reorder')} onPointerDown={e => onActionDragDown(e, index)} onPointerMove={onActionDragMove} onPointerUp={onActionDragUp} onPointerCancel={onActionDragCancel}><DragIcon /></span>}
                                                        </div>
                                                    </div>
                                                    <div className="pl-xs">
                                                        {action.is_dangling
                                                            ? <span className={styles.broken}>{t('common.broken_missing', { refs: action.dangling_cid || t('common.unknown_ref') })}</span>
                                                            : <span className="font-sm dim">{actionSummary(action, devices, routines, groups, alertList, modes, { labelFor: fromCid }, t)}</span>
                                                        }
                                                        {action.on_error === 'abort' && !action.is_parallel && <span className={styles.onErrorBadge}>{t('routineedit.stops_on_error')}</span>}
                                                        {/* Structural, not colour-coded — the badge says
                                                            what the line does to the ORDER, and the list
                                                            has to stay readable without relying on hue. */}
                                                        {!!action.is_parallel && <span className={styles.parallelBadge}>{t('routineedit.dont_wait_badge')}</span>}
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
                                                        {getWatchIcon(watch, groupImageByCid, serviceImageByEp)}{watch?.name ?? cid}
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
            {dirtyModal}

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
                title={t('common.device_or_group')}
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
                    const shown = actionLabel(action);
                    return {
                        value: key,
                        label: ambiguous
                            ? `${shown} (${formatPascalCase(action.cluster_name) ?? ''})`
                            : shown,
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
                title={t('common.value')}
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
                options={(routines || []).filter(r => r.routine_cid !== editAuto?.routine_cid)
                    .map(r => ({ value: r.routine_cid, label: routineDisplayName(r.name, !!r.is_parameterized) }))}
                value={actionForm?.draft?.target_routine_cid || ''}
                onSelect={v => updateDraft('target_routine_cid', v)}
                onClose={() => setRoutineSheetOpen(false)}
            />
            <BottomSheet
                open={watchSheetOpen}
                title={t('routineedit.run_by_title')}
                options={[
                    ...watches.map(tr => ({ value: tr.watch_cid, label: tr.name || tr.watch_cid, icon: getWatchIcon(tr, groupImageByCid, serviceImageByEp) })),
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
        </Page>
    );
}
