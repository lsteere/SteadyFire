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

import { CancelIcon, SaveIcon, DragIcon, FavoriteButton, AddIcon, ModeGlyph, ChosenIcon, RunIcon, serviceImageKey } from '../utils/Icons.jsx';
import { deviceOrGroupOption, byDeviceName, ServiceOptionLabel, getWatchIcon } from '../parts/deviceComponents.jsx';
import { useState, useRef, useEffect } from 'react';
import { COMMANDS, formatPascalCase } from '../../../shared/Shared.js';
import { parseId, isGroupCid, TARGET } from '../../../shared/cid.js';
import { toDisplayTemp, fromDisplayTemp, tempUnitLabel } from '../utils/display.js';
import { isSystemRoutine, pickableRoutines, watchKindLabelKey, KIND_LABEL_KEY } from '../utils/behavior.js';
import { commandLabel, paramValueLabel, argApplies, isArgShown, argName, argToDisplay, argUnit, COMPOSED_ARG_INPUT_TYPES } from '../utils/args.js';
import { deviceNameFromCid, qualifyLabel } from '../utils/labels.js';
import { newKey, canRunInParallel } from '../utils/helpers.js';
import { AUTO_NAME_PREFIX } from '../../../shared/Utils.js';
import { useDragReorder } from '../hooks/useDragReorder.js';
import styles from './pageRoutineEdit.module.css';
import Page         from '../parts/page.jsx';
import AutoNameFields from '../parts/autoNameFields.jsx';
import IconPicker     from '../parts/iconPicker.jsx';
import ScheduleAllowPicker from '../parts/scheduleAllowPicker.jsx';
import MessageInput   from '../parts/messageInput.jsx';
import BottomSheet, { newItemOption } from '../parts/bottomSheet.jsx';
import EditorFooter, { ImpactList } from '../parts/editorFooter.jsx';
import DisabledBanner  from '../parts/disabledBanner.jsx';
import ReasonLine     from '../parts/reasonLine.jsx';
import SwipeRow from '../parts/swipeRow.jsx';
import { AskableArg } from '../parts/argInput.jsx';
import AskMark from '../parts/askMark.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import RoutineValueField from '../parts/routineValue.jsx';
import { PARAM_MARK, isMark, marksCommand, marksTarget, routineDisplayName, referenceValue, referenceParams } from '../../../shared/RoutineParam.js';
import { NOTIFY_CHANNELS, usesSpeaker, needsMessage, needsAudience, playArgApplies,
         notifyProblem, normalizeAudience, soundArg, playArgsOf, AUDIENCE_EVERYONE,
         AUDIENCE_ROLE_PREFIX, AUDIENCE_USER_PREFIX } from '../../../shared/Notify.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }      from '../context/I18nContext.jsx';
import { useUser }   from '../context/UserContext.js';
import { useLabel }  from '../context/LabelContext.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';

const { COMMAND_GET_ARG_SCHEMA, ROUTINE_GET_ENDPOINT_ACTIONS, ROUTINE_GET_GROUP_ACTIONS, ROUTINE_GET_INVOKERS, WATCH_GET, WATCH_UPDATE } = COMMANDS;

// ── Helpers ───────────────────────────────────────────────────────────────────

// Translation keys for stored action types (resolved with t() at each use).
const ACTION_TYPE_LABEL_KEYS = {
    command:           'routineedit.type_control',
    write_attribute:   'routineedit.type_control',  // same label — kind is the internal fork
    delay:             'routineedit.type_delay',
    run_routine:       'routineedit.type_run_routine',
    notify:            'routineedit.type_notify',
    // set_mode / clear_mode share one "Change Mode" picker entry (value
    // 'set_mode'); the "Clear active mode" sentinel row forks to clear_mode at save.
    set_mode:          'routineedit.type_set_mode',
    clear_mode:        'routineedit.type_set_mode',
};

// Types shown in the action type picker. "Send a Message" was retired — App
const ACTION_TYPE_OPTIONS = [
    'command', 'delay', 'run_routine', 'notify', 'set_mode',
];

// ⚠ THE CHANNEL LIST AND ITS RULES LIVE IN shared/Notify.js, not here. The
// executor reads the same ones, so what the form OFFERS and what the server
// SENDS cannot drift — which is the failure this whole action was merged to
// stop. Import them; do not restate them.

// Sentinel option values for the "＋ New …" rows in their pickers.
const ADD_WATCH = '__add_watch__';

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
function actionSummary(action, devices, routines, groups, modes, { labelFor = null, deviceFirst = false, audienceOptions = [], settings = null } = {}, t) {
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
            // ⚠ THE STORED NUMBER IS NOT THE ONE TO PRINT. A setpoint is kept in
            // the system's units, so a value entered as 71 °F is stored as
            // 21.666… and String() would put the whole float on the row.
            // `attr_type` rides on the action for exactly this (the server has
            // the dictionary; the user's unit is only known here).
            const attrName = toWords(action.command || 'Attribute');
            const p        = tryParse(action.params);
            const dispVal  = p.value === undefined ? '?'
                           : action.attr_type === 'temperature' && typeof p.value === 'number'
                               ? `${Math.round(toDisplayTemp(p.value, settings))}${tempUnitLabel(settings)}`
                               : String(p.value);
            return compose(t('routineedit.summary_set', { attr: attrName }), dispVal);
        }
        case 'command': {
            // A marked command IS the "?" — the row reads "Front Door — ?", and
            // the caller's choice fills it in wherever the routine is named.
            const cmd     = marksCommand(action) ? PARAM_MARK
                          : commandLabel(action.command || PARAM_MARK, t);
            const p       = tryParse(action.params);
            // ⚠ THE ROW MUST NOT SAY WHAT THE FIELD DOES NOT. A transition of 0
            // is the absence of one — it is what the save path stores for a fade
            // nobody asked for — so a row that printed "Transition: 0s" would
            // report a decision on every colour and brightness step in the
            // house. A fade the user actually typed is worth the words.
            const entries = Object.entries(p)
                .filter(([k, v]) => !(k === 'transition_ms' && !v));
            const paramStr = entries.map(([k, v]) => {
                // ⚠ THE STORED NUMBER IS NOT THE ONE TO PRINT — the same rule
                // write_attribute states above, and for the same reason. A Level
                // is stored 0-254 and a colour temperature in mireds; the type
                // rides on the action (param_types) because the unit belongs to
                // the ARGUMENT, and its descriptor is only fetched when a step
                // is actually opened.
                const Arg_ = { name: k, input_type: action.param_types?.[k]
                                                 ?? COMPOSED_ARG_INPUT_TYPES[k] ?? null };
                const label = argName(k, t);
                if (v && typeof v === 'object') {
                    // Two composed values, each named by its SHAPE rather than by
                    // the argument it arrived under: a curve, and a colour the
                    // adapter offered as one control over hue and saturation.
                    if (Array.isArray(v.curve))  return `${label}: ${t('curve.mode_by_time')}`;
                    if (v.hue_deg != null)       return `${label}: ${Math.round(v.hue_deg)}°, ${Math.round(v.sat_pct)}%`;
                    return `${label}: ${JSON.stringify(v)}`;
                }
                return `${label}: ${argToDisplay(Arg_, v, settings)}${argUnit(Arg_, settings)}`;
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
                                     paramValueLabel(referenceValue(action.params), t, settings, target.param_type, target.param_options))
                : (action.target_routine_cid ?? '?');
            const secs = (action.repeat_ms ?? 0) / 1000;
            return secs > 0
                ? t('routineedit.summary_run_repeat', { name, count: secs })
                : t('routineedit.summary_run', { name });
        }
        case 'notify': {
            // The MESSAGE is deliberately absent from this line. It is the
            // step's own now, but a summary that prints the whole sentence stops
            // being a summary — the row already sits above the form that shows
            // it, and the routine's list would become a wall of prose.
            const p = tryParse(action.params);
            const list = p.channels ?? [];
            const channel = list.map(c => t(`routineedit.channel_${c}`, {}) || c).join(' + ') || '?';
            // An app-only step stores no audience because it has none — say
            // "everyone" rather than printing a default nothing chose.
            const audience = !list.includes('email')
                ? t('routineedit.audience_everyone')
                : (p.audience?.length
                    // ⚠ RESOLVED THROUGH THE PICKER'S OWN OPTIONS, never by
                    // slicing the token. 'user:User.019de…' would otherwise put
                    // a cid in front of a person, which is the one thing a name
                    // may never contain.
                    ? p.audience.map(a =>
                        audienceOptions.find(o => o.value === a)?.label
                        ?? (a.startsWith(AUDIENCE_ROLE_PREFIX) ? a.slice(AUDIENCE_ROLE_PREFIX.length) : '?')
                      ).join(', ')
                    : t('routineedit.audience_everyone'));
            return t('routineedit.summary_notify', { channel, audience });
        }
        case 'set_mode': {
            // Asking, so the row names the QUESTION — "Change mode: ?" — the same
            // way a marked command's row does. The answer belongs to whoever
            // links this routine, and naming a mode here would promise one.
            if (marksTarget(action)) return t('routineedit.summary_set_mode', { name: PARAM_MARK });
            const target = (modes || []).find(m => m.mode_cid === action.target_cid);
            return t('routineedit.summary_set_mode', { name: target?.name ?? action.target_cid ?? '?' });
        }
        case 'clear_mode':
            return t('routineedit.summary_clear_mode');
        default: return action.action_type ?? t('routineedit.unknown_action');
    }
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function RoutineEditPage({
    open, auto, send, showToast, devices, endpoints, routines, favorites, onToggleFavorite, onSaved, onClose, onDeleted, navGuardRef, hideWatches = false,
    // Soft anchor: when a routine is authored from a service's "Control" lens,
    // open the first action pre-targeted to that service (endpoint_cid) so the
    // user only picks the command — the routine then acts on the service, which
    // is what makes it show up under that service's Control lens.
    presetTarget = null,
    // "＋ New …" picker flows. `active` is the pane-active flag from renderPage;
    // the return effects only fire when this page is back on top.
    active,
    onCreateWatch, newWatchId, onConsumeNewWatch,
    onCreateSchedule, onOpenSchedule, newScheduleId, onConsumeNewSchedule,
    // Where each kind of "Run by" row is AUTHORED — tapping one opens the record
    // that holds the link, not the thing it acts on. A watch row edits that watch
    // (not the service it happens to listen to); a mode row its select/deselect
    // list; a caller row that routine's own steps.
    onOpenWatchEdit,
    onOpenModeEdit,
    onOpenRoutineEdit,
    // Saving a "Run by" change edits the WATCHES that run this routine (their
    // routine_cids), so push the refreshed watch list back to App — the
    // behaviors page derives its Controls lens from that shared state and would
    // otherwise stay stale until a full reload.
    onWatchesChange,
}) {
    const { t } = useT();
    const { fromCid, service: labelService } = useLabel();
    const { settings } = useUser();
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
    // The watch half of "Run by" — the only half authored on this page, which is
    // why it alone gets a selection buffer, an Add button and a swipe.
    const [selectedWatchCids, setSelectedWatchCids] = useState([]);
    const [origWatchCids,     setOrigWatchCids]     = useState([]);
    const [watchSheetOpen,    setWatchSheetOpen]    = useState(false);
    // Buffered picks in the open watch sheet — committed on Done, discarded on
    // Cancel/overlay dismissal (same pattern as the watch editor's mode sheet).
    const [pendingWatchCids,  setPendingWatchCids]  = useState([]);
    // The other two halves, read-only: the modes whose select/deselect list
    // names this routine, and the routines that call it as a step. Both links
    // are authored on the OTHER record, so there is nothing to buffer and
    // nothing to save — the row's job is to say who, and to go there.
    const [modeInvokers,      setModeInvokers]      = useState([]);
    const [routineInvokers,   setRoutineInvokers]   = useState([]);

    // ── Allow schedule state ───────────────────────────────────────────────
    // WHEN the routine may run, as opposed to WHO asks (the watch links above).
    // Saved with the routine rather than written through, so it follows Save and
    // Cancel like every other field on this page — the watch links are the odd
    // one out there, and only because they live on the other record.
    // Rows, not bare cids: each attachment carries its own switch
    // (routine_mod.enabled, migration 2086), so holding one suspends the gate on
    // this routine without touching the schedule or any other record using it.
    const [selectedScheduleAllows, setSelectedScheduleAllows] = useState([]);

    // ── "＋ New …" create round-trips ─────────────────────────────────────────
    // Armed while the user is off creating a new watch (Fired by) in its
    // editor. The baseline is the newest id at arm
    // time, so only an id that actually changed on return gets auto-linked.
    const [awaitingWatch, setAwaitingWatch] = useState(false);
    const watchBaselineRef = useRef(null);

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

    // ── Tell Someone ─────────────────────────────────────────────────────────
    // Kept apart from argSchema/argValues above: a Control step and a Tell
    // Someone step can both be open across an edit, and sharing one slot let the
    // speaker's Play schema land in the Control form's arguments.
    const [annunciators,     setAnnunciators]     = useState([]);
    // The annunciator list REQUEST, not its result. loadPlayArgs needs the
    // '@speaker' resolution that rides on the same response, and it can be
    // called (from openEditActionForm) before that response has landed — so it
    // awaits the promise rather than reading a state that may still be empty.
    const annunciatorListRef                     = useRef(null);
    const [audienceOptions,  setAudienceOptions]  = useState([]);
    const [playArgSchema,    setPlayArgSchema]    = useState(null);
    const [playArgsLoading,  setPlayArgsLoading]  = useState(false);
    const [annunciatorSheetOpen, setAnnunciatorSheetOpen] = useState(false);
    const [audienceSheetOpen,    setAudienceSheetOpen]    = useState(false);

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
        const actions = currentActions.map(a => ({
            action_type:          a.action_type,
            target_cid:           a.target_cid           ?? null,
            command:              a.command              ?? null,
            params:               a.params               ?? null,
            delay_ms:             a.delay_ms             ?? null,
            repeat_ms:            a.repeat_ms            ?? null,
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
                stored = await send(COMMANDS.ROUTINE_UPDATE, { routine_cid: cid, name, description, icon: iconValue, enabled: enabled ? 1 : 0, actions, schedule_allow_cids: selectedScheduleAllows });
            } else {
                stored = await send(COMMANDS.ROUTINE_CREATE, { name, description, icon: iconValue, actions, schedule_allow_cids: selectedScheduleAllows });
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
                // Sent, not echoed: the icon is exactly what was chosen here, so
                // the upsert carries it rather than waiting for a refetch — the
                // Home tile is drawn from this same list entry.
                icon: iconValue,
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
    // Takes the gate ROWS, not their cids: holding one changes no membership, so
    // a cid-only signature would call that edit "no change" and let the user
    // walk away from it unprompted.
    function allowSig(list) {
        return (list || []).map(a => `${a.cid}:${a.enabled === 0 ? 0 : 1}`).sort().join(',');
    }
    function actionsSig(list) {
        return JSON.stringify((list || []).map(a => [
            a.action_type, a.target_cid ?? null, a.command ?? null, a.params ?? null,
            a.delay_ms ?? null, a.repeat_ms ?? null, a.target_routine_cid ?? null, a.on_error ?? 'continue',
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
        // Everything that can be told to Play — the server answers "can it
        // sound?" from the cluster's own Play declaration, so this list never
        // needs a device type written down here.
        annunciatorListRef.current = send(COMMANDS.NOTIFICATION_ANNUNCIATOR_LIST);
        annunciatorListRef.current
            .then(r => !cancelled && setAnnunciators(r.targets || []))
            // A rejected promise left in the ref would deny every later Play
            // schema the '@speaker' resolution it awaits. Dropped so the next
            // ask re-requests instead of re-failing.
            .catch(() => { annunciatorListRef.current = null; });
        // Who an email can name. ⚠ ROLES ARE DERIVED FROM THE PEOPLE WHO HOLD
        // THEM, not listed separately, which answers two things at once: a role
        // nobody holds is an audience of nobody, and the `ai` role disappears
        // along with the AI account rather than needing a rule of its own.
        // Mailing the agent that edits the house is not an audience.
        send(COMMANDS.USER_GET_ALL).then(r => {
            if (cancelled) return;
            const people = (r.users || []).filter(u => u.role !== 'ai');
            const roles  = [...new Set(people.map(u => u.role))].filter(Boolean).sort();
            // One flat list, grouped by header rows — Everyone, then roles, then
            // named people — so "the admins, and also Cynthia" is one gesture.
            setAudienceOptions([
                { value: AUDIENCE_EVERYONE, label: t('routineedit.audience_everyone') },
                ...(roles.length ? [{ header: true, label: t('routineedit.audience_roles') }] : []),
                ...roles.map(role => ({ value: AUDIENCE_ROLE_PREFIX + role, label: role })),
                ...(people.length ? [{ header: true, label: t('routineedit.audience_people') }] : []),
                ...people.map(u => ({
                    value: AUDIENCE_USER_PREFIX + u.user_id,
                    label: u.display_name || u.email,
                })),
            ]);
        }).catch(() => {});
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
            setDescValue(full.description ?? AUTO_NAME_PREFIX);
            setEnabled(full.enabled !== 0);
            setIconValue(full.icon ?? null);
            setEditActions(sorted);
            setActionForm(null);
            const allows = (full.schedule_allow_modifier || []).map(a => ({ cid: a.schedule_allow_cid, enabled: a.enabled === 0 ? 0 : 1 }));
            setSelectedScheduleAllows(allows);
            loadedSig.current = `${(full.name || '').trim()}|${(full.description ?? AUTO_NAME_PREFIX).trim()}|`
                + `${full.icon ?? ''}|${allowSig(allows)}|${actionsSig(sorted)}`;

            // Everything that runs this routine, in one ask. The watch half is
            // the editable selection below; the modes and the calling routines
            // are authored elsewhere, so they are read once and shown as they
            // are — see the "Run by" section.
            let cids = [];
            if (full.routine_cid) {
                try {
                    const r = await send(ROUTINE_GET_INVOKERS, { routine_cid: full.routine_cid });
                    cids = (r.watches || []).map(w => w.watch_cid);
                    if (!cancelled) {
                        setModeInvokers(r.modes || []);
                        setRoutineInvokers(r.routines || []);
                    }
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

    // One READ-ONLY "Run by" row — a mode, or a routine that calls this one. The
    // link lives on that other record, so there is no swipe and nothing to save;
    // the tap goes to where it is authored. Shaped like the watch row above it so
    // the list reads as one list.
    function invokerRow(key, icon, name, kind, onOpen) {
        return (
            <div key={key} className="item-row item-row--compact">
                <div className="item-header">
                    <span className={`font-md row-inline gap-sm${onOpen ? ' pointer' : ''}`}
                        onClick={onOpen ?? undefined}>
                        {icon}{name}
                        <span className="font-sm dim">{t(KIND_LABEL_KEY[kind])}</span>
                    </span>
                </div>
            </div>
        );
    }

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

    // ── Name / description ───────────────────────────────────────────────────
    // Held verbatim, marker and all. A field marked with a leading "·" is the
    // SERVER's to word (AutoName.js), which is what lets an auto name follow a
    // rename made anywhere else; deleting the "·" claims it back.
    //
    // ⚠ A BLANK NAME IS ALSO THE SERVER'S; A BLANK DESCRIPTION IS NOT. Nobody
    // deliberately leaves a routine nameless, so a blank name hands the wording
    // over — but "this routine needs no description" is a real answer, and it
    // can only be stored as the blank it is. That is why a routine with no
    // description yet starts at the MARKER rather than at empty. See
    // OPTIONAL_AUTO_FIELDS in shared/Utils.js.
    const [nameValue, setNameValue] = useState(auto?.name || '');
    const [descValue, setDescValue] = useState(auto?.description ?? AUTO_NAME_PREFIX);
    // The tile artwork, for when this routine is favourited onto the Home page
    // (migration 2071). A bare icon name from the curated set; null = no choice
    // made, and the tile falls back to the run glyph.
    const [iconValue, setIconValue] = useState(auto?.icon ?? null);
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
            repeat_secs:          '',    // run_routine only: blank = run it once
            target_routine_cid:   '',
            run_params:           null,   // answer to a called routine's "?"
            mode_cid:             '',    // set_mode target; CLEAR_MODE sentinel = clear_mode
            ask_mode:             false, // the mark sits on target_cid (which mode)
            // ── Tell Someone ──
            channels:             [],    // any of NOTIFY_CHANNELS ("How")
            message:              '',    // the sentence — this step's own, not the routine's
            audience:             [],    // email only: ['all'] | ['role:x','user:y']
            annunciator_cid:      '',    // speaker channels only — NEVER action.target_cid
            // Play args (Sound, Volume, Repeat, Duration) are NOT declared here:
            // they arrive from the annunciator's own schema and ride on the draft
            // under their PascalCase names, which is what keeps each a leaf.
        };
    }

    function updateDraft(field, value) {
        setActionForm(prev => ({ ...prev, dirty: true, draft: { ...prev.draft, [field]: value } }));
    }

    function onTypeChange(type) {
        setActionForm(prev => ({ ...prev, dirty: true, draft: { ...blankDraft(), action_type: type, on_error: prev.draft.on_error } }));
        setPickerNodeCid(''); setPickerEpCid(''); setPickerGroupCid(''); setActionsList([]); setArgSchema(null); setArgValues({});
        setPlayArgSchema(null);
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
            repeat_secs:           a.repeat_ms ? String(a.repeat_ms / 1000) : '',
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
            draft.channels        = p.channels ?? [];
            draft.message         = p.message ?? '';
            draft.annunciator_cid = p.annunciator_cid ?? '';
            // The Play arguments ride at the top level so each is a leaf a "?"
            // can be written on — see playArgsOf. Spread onto the draft the same
            // way, so AskableArg reads and writes them exactly as a Play row's.
            Object.assign(draft, playArgsOf(p));
            // A row from before the audience became one list still carries the
            // three separate fields. Read forward from them rather than making
            // the user re-pick an audience that is already stored.
            draft.audience = p.audience ?? [];
            // Reopening a step that speaks must show what it says it will play.
            // The schema is the annunciator's, so it can only be fetched once the
            // stored cid is known — which is here, not at mount.
            setPlayArgSchema(null);
            if (p.annunciator_cid) loadPlayArgs(p.annunciator_cid, playArgsOf(p));
        }

        // set_mode and clear_mode share one "Change Mode" draft type: normalize
        // the stored type to 'set_mode' and carry the clear-ness in mode_cid.
        if (a.action_type === 'set_mode') {
            draft.action_type = 'set_mode';
            draft.ask_mode    = isMark(a.target_cid);
            // The mark is not a mode, so it must not land in the picker's value
            // — a draft holding "?" would offer it back as a selected mode.
            draft.mode_cid    = isMark(a.target_cid) ? '' : (a.target_cid ?? '');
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

    /**
     * @param Keep_ — what this row ALREADY points at ({ keep_command } or
     *   { keep_attribute_id }), so the server leaves it in a list it would
     *   otherwise filter out. Passed ONLY when restoring a stored action; a
     *   picker being filled in fresh sends nothing and is filtered as before.
     *   See ROUTINE_GET_ENDPOINT_ACTIONS for what goes wrong without it.
     */
    async function loadEndpointActions(endpoint_cid, Keep_ = null) {
        if (!endpoint_cid) { setActionsList([]); return []; }
        setActionsLoading(true); setActionsList([]);
        try {
            const result = await send(ROUTINE_GET_ENDPOINT_ACTIONS, { endpoint_cid, ...Keep_ });
            const actions = result.actions || [];
            setActionsList(actions);
            return actions;
        } catch { return []; }
        finally { setActionsLoading(false); }
    }

    // Fetches the intersection of actions supported by all members of a group.
    // Response shape is identical to loadEndpointActions so the rest of the
    // picker renders without any branching.
    async function loadGroupActions(cluster_group_cid, Keep_ = null) {
        if (!cluster_group_cid) { setActionsList([]); return []; }
        setActionsLoading(true); setActionsList([]);
        try {
            const result = await send(ROUTINE_GET_GROUP_ACTIONS, { cluster_group_cid, ...Keep_ });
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

    /**
     * The Play argument schema for whichever annunciator a Tell Someone step is
     * aimed at — Sound, Volume, and exactly one of Repeat / Duration.
     *
     * ★★ FETCHED, NEVER RESTATED. The complement rule (a looping sound is bounded
     * by a Duration, everything else by a Repeat) is computed by
     * Local.getArgApplies from the LIVE sounds directory and arrives as an
     * `applies_when` on these args, which the generic argApplies honours. Drop a
     * `siren_loop.wav` in and Duration starts being offered here with nothing in
     * this file to change. Deciding it client-side would be the second copy that
     * one-predicate note warns about, and the copy that drifts is the one that
     * offers a chime a ten-minute duration.
     *
     * ⚠ ASKED OF THE CHOSEN ANNUNCIATOR, not of a fixed protocol. A SpeakerHub's
     * Play offers an urgency where the host's offers a filename, so a schema
     * fetched once for "Play" would describe the wrong device half the time.
     *
     * ⚠ '@speaker' NAMES NO ENDPOINT, so it is resolved to the speaker it
     * currently stands for before anything is asked of it. Parsed as a cid it
     * yields an undefined endpoint, the fetch found nothing, and the form lost
     * Sound, Volume and Repeat the moment the default speaker was chosen — the
     * one annunciator answer that needs those fields most. The resolution is
     * the SERVER's (it rides on the annunciator list), never recomputed here:
     * turning a default_audio_device into a service is the Local adapter's
     * arithmetic. What is STORED stays the sentinel, so the step still follows
     * the default rather than freezing today's speaker into the routine.
     */
    async function loadPlayArgs(annunciator_cid, initialPlay = null) {
        if (!annunciator_cid) { setPlayArgSchema(null); return; }
        setPlayArgsLoading(true); setPlayArgSchema(null);
        try {
            const target_cid = annunciator_cid === TARGET.SPEAKER
                ? (await (annunciatorListRef.current ??= send(COMMANDS.NOTIFICATION_ANNUNCIATOR_LIST)))?.default_cid
                : annunciator_cid;
            // No default speaker configured: there is no Play to describe, and
            // the step will find that out the same way when it fires.
            if (!target_cid) { setPlayArgSchema(null); return; }

            const actions = isGroupCid(target_cid)
                ? (await send(ROUTINE_GET_GROUP_ACTIONS, { cluster_group_cid: target_cid })).actions
                : (await send(ROUTINE_GET_ENDPOINT_ACTIONS,
                    { endpoint_cid: parseId(target_cid).endpoint_cid })).actions;
            const play = (actions || []).find(a => a.kind === 'command' && a.action_name === 'Play');
            if (!play) { setPlayArgSchema(null); return; }

            const { protocol, cluster_id } = parseId(play.cluster_cid ?? target_cid);
            const schema = await send(COMMAND_GET_ARG_SCHEMA,
                { cluster_id, command_id: play.command_id, protocol });
            setPlayArgSchema(schema);

            // Park each argument on what an untouched one would actually do —
            // getArgDefault answers with the volume the speaker will really use,
            // so the wheel on screen is the number that comes out of it.
            if (initialPlay) {
                setActionForm(prev => prev
                    ? { ...prev, draft: { ...prev.draft, ...initialPlay } }
                    : prev);
            }
        } catch { setPlayArgSchema(null); }
        finally { setPlayArgsLoading(false); }
    }

    async function restoreActionSelection(cluster_cid, command_name_or_attr_name, existing_params_json) {
        const ep_cid  = parseId(cluster_cid).endpoint_cid;
        const p       = tryParse(existing_params_json);
        // What this row ALREADY points at, handed to the server so it is not
        // filtered out of the list this restore has to match against. A "?"
        // names no one command, so it keeps nothing — the stand-in below is
        // found among the state commands, which are offered anyway.
        const Keep_   = p.attribute_id !== undefined ? { keep_attribute_id: p.attribute_id }
                      : isMark(command_name_or_attr_name) || !command_name_or_attr_name ? null
                      : { keep_command: command_name_or_attr_name };
        const actions = await loadEndpointActions(ep_cid, Keep_);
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
        const p       = tryParse(existing_params_json);
        // What this row ALREADY points at, handed to the server so it is not
        // filtered out of the list this restore has to match against. A "?"
        // names no one command, so it keeps nothing — the stand-in below is
        // found among the state commands, which are offered anyway.
        const Keep_   = p.attribute_id !== undefined ? { keep_attribute_id: p.attribute_id }
                      : isMark(command_name) || !command_name ? null
                      : { keep_command: command_name };
        const actions = await loadGroupActions(group_cid, Keep_);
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

    /**
     * The attribute row this draft is writing to, out of the loaded action list.
     *
     * Read from the list rather than copied onto the draft: the draft already
     * carries four fields describing the chosen attribute, each set in four
     * places, and a fifth would be a fifth chance to set three of them.
     * A group's target_cid names the group rather than a cluster, so the cluster
     * is only compared when there is one to compare.
     */
    function attrEntry(draft) {
        if (draft?.kind !== 'attribute' || draft.attribute_id === '') return null;
        return actionsList.find(a => a.kind === 'attribute'
            && String(a.attribute_id) === String(draft.attribute_id)
            && (draft.target_cid?.startsWith('Group.') || a.cluster_cid === draft.target_cid)) ?? null;
    }

    /** The stored value as the user's own unit — what goes in the box. */
    function attrValueShown(draft) {
        if (draft.attr_value === '' || attrEntry(draft)?.type !== 'temperature') return draft.attr_value;
        const shown = toDisplayTemp(Number(draft.attr_value), settings);
        return shown == null ? '' : String(Math.round(shown));
    }

    /** What the box just said, back in the unit the routine stores. */
    function attrValueStored(draft, typed) {
        if (typed === '' || attrEntry(draft)?.type !== 'temperature') return typed;
        const stored = fromDisplayTemp(typed, settings);
        return stored == null ? '' : String(stored);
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
            repeat_ms:             null,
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
                            if (!isArgShown(arg, argValues)) continue;
                            const val = argValues[arg.name];
                            if (val !== undefined) paramsObj[arg.name] = val;
                        }
                        // ⚠ A COMMAND THAT TAKES A TRANSITION MUST ALWAYS CARRY
                        // ONE. ColorControl's wire field is mandatory and not
                        // nullable, so an untouched field cannot simply be
                        // absent the way every other unanswered argument is —
                        // 0 (at once) is what this step has always sent, and
                        // stays what it sends until somebody types a fade.
                        const Ramp = argSchema.args.find(a => a.name === 'transition_ms');
                        if (Ramp) paramsObj.transition_ms = argValues.transition_ms ?? 0;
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
                // Blank and 0 both mean "once" — the column is nullable so the
                // ordinary Run Routine row stores nothing at all.
                action.repeat_ms          = Math.round(Number(draft.repeat_secs || 0) * 1000) || null;
                break;
            case 'notify': {
                // Only the fields that are actually applied get stored. An
                // annunciator left behind from an earlier choice would otherwise
                // ride along on an app-only row and read as a rule that is not
                // being applied — the same trap argApplies guards on the command
                // side. The visibility rules answer it, so what is stored is by
                // construction what was on screen.
                const channels = draft.channels || [];
                const p = { channels };
                if (needsMessage(channels))  p.message  = draft.message || '';
                if (needsAudience(channels)) p.audience = normalizeAudience(draft.audience);
                if (usesSpeaker(channels)) {
                    p.annunciator_cid = draft.annunciator_cid || null;
                    // ⚠ A MARK IS A VALUE AND MUST SURVIVE THE FILTER. '?' is
                    // neither undefined nor '', so it passes — but an argument
                    // stranded by a changed channel is dropped even when marked,
                    // because a question nothing will ask is worse than no
                    // question at all.
                    Object.assign(p, Object.fromEntries(Object.entries(playArgsOf(draft))
                        .filter(([name, v]) => v !== undefined && v !== ''
                                            && playArgApplies(channels, name)
                                            && argApplies(playArgSchema?.args?.find(x => x.name === name),
                                                          draft))));
                }
                action.params = JSON.stringify(p);
                break;
            }
            case 'set_mode':
                // "Clear active mode" sentinel forks to the clear_mode action type
                // (no target); any real mode is the action's target_cid, the same
                // column every other action names its subject in — and the only
                // one the cid registry can police (migration 2091).
                //
                // ★ THE MARK FORCES set_mode, so "Clear active mode" is not one of
                // the answers a caller may give. Clearing is a different action
                // type with nothing to ask about, and a caller that wants no mode
                // change simply does not run this — folding it in would make one
                // question mean both "which mode" and "whether to change at all".
                if (draft.ask_mode) {
                    action.target_cid = PARAM_MARK;
                } else if (draft.mode_cid === CLEAR_MODE) {
                    action.action_type = 'clear_mode';
                } else {
                    action.target_cid = draft.mode_cid;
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
        return argSchema.args.filter(arg => isArgShown(arg, argValues)).map(arg => (
            <AskableArg
                key={arg.argument_id}
                arg={arg}
                value={argValues[arg.name]}
                onChange={v => setArgValue(arg.name, v)}
                askedElsewhere={askedName !== null && askedName !== arg.name}
            />
        ));
    }

    // ── Render: Tell Someone ──────────────────────────────────────────────────

    /** What the closed audience picker reads as. */
    function audienceLabel(audience) {
        return audience
            .map(a => audienceOptions.find(o => o.value === a)?.label ?? a)
            .join(', ');
    }

    /**
     * What the closed annunciator picker reads as.
     *
     * ⚠ THE SENTINEL IS NAMED, NEVER PRINTED RAW. '@speaker' means "the house's
     * default speaker, whichever that is when this fires" — it is a real answer,
     * not a placeholder — but the list this searches holds only concrete
     * speakers, so it used to fall through and render the literal string. A user
     * reading "@speaker" in a picker of real device names has every reason to
     * treat it as junk and replace it, which silently converts "follows the
     * default" into "this one speaker, forever".
     */
    function annunciatorLabel(cid) {
        if (cid === TARGET.SPEAKER) return t('routineedit.annunciator_default');
        return annunciators.find(a => a.cid === cid)?.label ?? cid;
    }

    /**
     * Sound, Volume, and exactly one of Repeat / Duration.
     *
     * ★★ THE COMPLEMENT IS NOT DECIDED HERE. `argApplies` reads the `applies_when`
     * the server computed from the live sounds directory: a looping sound is
     * bounded by a Duration, everything else by a Repeat, and the empty sound —
     * what an unticked "sound" stores — sits on the Repeat side so a step that
     * only speaks can still be asked to say it twice. Two lists here instead of
     * that one predicate is how a chime ends up offered ten minutes.
     */
    function renderPlayArgs(channels, draft) {
        if (playArgsLoading) return <p className="status-loading">{t('routineedit.loading_params')}</p>;
        if (!playArgSchema || !draft.annunciator_cid) return null;

        // What the server will see, so the rule is asked of the value that will
        // actually be stored rather than of a blank the user has not touched.
        const values = { ...draft, Sound: soundArg(channels, draft.Sound) };

        return playArgSchema.args
            .filter(arg => playArgApplies(channels, arg.name) && isArgShown(arg, values))
            .map(arg => (
                // ★ AskableArg, NOT ArgInput. Every one of these could carry a
                // "?" while it was a Play row, and a step that absorbed Play had
                // to absorb that too — a routine that sounds "at ?" volume, or
                // plays "?" sound, is one routine a schedule can drive at three
                // settings instead of three routines.
                <AskableArg
                    key={arg.argument_id}
                    arg={arg}
                    value={draft[arg.name]}
                    onChange={v => updateDraft(arg.name, v)}
                    askedElsewhere={askedField(draft) !== null && askedField(draft) !== arg.name}
                />
            ));
    }

    /**
     * Which field of this Tell Someone step currently carries the "?", if any.
     *
     * ⚠ A ROUTINE ASKS ONE QUESTION, so the message and every Play argument
     * compete for the same mark and the rest render their box disabled. The
     * message is checked FIRST and by name: it is the one askable field here
     * that is not an entry in the Play schema, so a scan of the schema alone
     * would let a second mark be set while one was already on the sentence.
     */
    function askedField(draft) {
        if (isMark(draft.message)) return 'message';
        return (playArgSchema?.args ?? []).find(a => isMark(draft[a.name]))?.name ?? null;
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

                        {/* ⚠ THE DRAFT HOLDS THE SYSTEM'S UNIT, THE BOX SHOWS THE
                            USER'S, and the conversion sits HERE so it has exactly
                            one home: the three restore paths and the save path all
                            read and write the stored number untouched. A setpoint
                            written as 71 used to be stored as 71 and sent to a
                            Matter thermostat as 0.71 °C — accepted by the write,
                            refused by the device, and visible only as a setpoint
                            that never moved. */}
                        {!isMark(draft.attr_value) && draft.attr_value_category === 'numeric' && (
                            <input type="number" step="1" value={attrValueShown(draft)}
                                onChange={e => updateDraft('attr_value', attrValueStored(draft, e.target.value))} />
                        )}
                    </AskMark>
                )}

                {draft.kind === 'command' && draft.command && renderArgInputs()}
            </div>
        );
    }

    // The routines a "Run Routine" step may point at: never this one (a routine
    // cannot call itself), and never a system routine — those are the house's
    // own, reached by name, and not a person's to compose with. Whatever the
    // step ALREADY targets is kept regardless, so an action written before this
    // rule still names its target instead of reading as unset.
    //
    // ⚠ ONE LIST, TWO CONSUMERS. The trigger's label and the sheet's options are
    // rendered from different scopes and each filtered for itself; the
    // self-exclusion was written twice, and a second rule would have been
    // written twice too — the exact shape in which the two quietly disagree.
    const runnableRoutines = pickableRoutines(
        (routines || []).filter(r => r.routine_cid !== editAuto?.routine_cid),
        actionForm?.draft?.target_routine_cid);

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
                const selectedRoutine = runnableRoutines.find(r => r.routine_cid === draft.target_routine_cid);
                return (
                    <>
                        <div className="field">
                            <label className="dim">{t('routineedit.routine')}</label>
                            <button className="sheet-trigger" onClick={() => setRoutineSheetOpen(true)}>
                                {selectedRoutine
                                    ? <span>{routineDisplayName(selectedRoutine.name, !!selectedRoutine.is_parameterized,
                                                                paramValueLabel(referenceValue(draft.run_params), t, settings, selectedRoutine.param_type, selectedRoutine.param_options))}</span>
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
                        {/* The loop. Blank or 0 runs the routine once, which is
                            every Run Routine step ever written before this
                            field existed. A duration re-runs it until the time
                            is spent — the pass in flight when the clock runs
                            out always finishes, so the light is never left
                            mid-blink. */}
                        <div className="field">
                            <label className="dim">{t('routineedit.repeat_seconds')}</label>
                            <input type="number" min="0" step="1" value={draft.repeat_secs}
                                   placeholder={t('routineedit.repeat_once')}
                                   onChange={e => updateDraft('repeat_secs', e.target.value)} />
                        </div>
                        <p className={styles.formNote}>{t('routineedit.recursion_note')}</p>
                    </>
                );
            }

            case 'notify': {
                // ★★ ONE STEP SAYS IT — ON A SCREEN, IN AN INBOX, OR OUT LOUD.
                // Speaking used to be a SEPARATE `command` step aimed at a
                // speaker, and on the live database it always sat immediately
                // after this one: the pair was already a pair, spelled as two
                // rows that had to be ordered, held and kept in agreement. They
                // were not kept in agreement — every notify carried "don't wait"
                // and every paired Play did not, because those were the defaults.
                //
                // ⚠ WHAT IS ON SCREEN IS DECIDED BY shared/Notify.js, and the
                // executor reads the same rules. A field the server would ignore
                // is a promise the house will not keep.
                const channels = draft.channels || [];
                const toggleChannel = (c) => updateDraft('channels',
                    channels.includes(c) ? channels.filter(x => x !== c) : [...channels, c]);
                const audience = normalizeAudience(draft.audience);

                return (
                    <>
                        <div className="field">
                            <label className="dim">{t('routineedit.how')}</label>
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

                        {/* ★ THE SENTENCE LIVES HERE NOW, ON THE STEP THAT SAYS
                            IT. It used to live on the ROUTINE, three sections up
                            behind a collapsed card, so a step whose whole job was
                            to say something could not show what it said — the
                            form printed a note pointing elsewhere. Every channel
                            of THIS step shares this one sentence (Routine
                            resolves it once), so the inbox, the email and the
                            spoken line cannot drift apart.

                            ⚠ NOT SHOWN FOR A SOUND ALONE. A siren announces
                            something without saying anything, and demanding words
                            for it would make the one genuinely wordless
                            announcement in the house unsaveable. */}
                        {needsMessage(channels) && (
                            // ★ THE SENTENCE IS ASKABLE TOO, and it is the one
                            // people will reach for most: "Announce ?" is a
                            // single routine a watch, a schedule and a mode can
                            // each drive with their own words, where before it
                            // was one routine per sentence.
                            <AskMark
                                label={t('routineedit.message')}
                                asking={isMark(draft.message)}
                                disabled={!isMark(draft.message) && askedField(draft) !== null}
                                onToggle={next => updateDraft('message', next ? PARAM_MARK : '')}
                            >
                                {isMark(draft.message)
                                    ? <p className="font-sm dim">{t('routineedit.ask_when_used')}</p>
                                    : <MessageInput
                                        value={draft.message || ''}
                                        onChange={v => updateDraft('message', v)}
                                        placeholder={t('routineedit.message_placeholder')}
                                      />}
                            </AskMark>
                        )}

                        {/* ★ ONLY THE EMAIL HAS AN AUDIENCE. The app notification
                            goes to the whole house — one shared inbox, and ack
                            clears it for everyone — so offering a "Who" for an
                            app-only step would promise targeting nothing
                            performs. It used to, and "By role" silently posted
                            to everybody. */}
                        {needsAudience(channels) && (
                            <div className="field">
                                <label className="dim">{t('routineedit.audience')}</label>
                                <button className="sheet-trigger" onClick={() => setAudienceSheetOpen(true)}>
                                    {audience.length
                                        ? <span>{audienceLabel(audience)}</span>
                                        : <span className="sheet-trigger-placeholder">{t('routineedit.select_audience')}</span>}
                                    <span className="sheet-trigger-arrow">▾</span>
                                </button>
                            </div>
                        )}

                        {/* The speaker block. Annunciator first because the Sound
                            picklist's CONTENTS depend on it — a host output names
                            files, a SpeakerHub names an urgency — so asking for
                            the sound first would be asking before the answer
                            exists. */}
                        {usesSpeaker(channels) && <>
                            <div className="field">
                                <label className="dim">{t('routineedit.annunciator')}</label>
                                <button className="sheet-trigger" onClick={() => setAnnunciatorSheetOpen(true)}>
                                    {draft.annunciator_cid
                                        ? <span>{annunciatorLabel(draft.annunciator_cid)}</span>
                                        : <span className="sheet-trigger-placeholder">{t('routineedit.select_annunciator')}</span>}
                                    <span className="sheet-trigger-arrow">▾</span>
                                </button>
                            </div>
                            {renderPlayArgs(channels, draft)}
                        </>}
                    </>
                );
            }

            case 'set_mode': {
                const selectedMode = modes.find(m => m.mode_cid === draft.mode_cid);
                const label = draft.mode_cid === CLEAR_MODE ? t('routineedit.clear_mode') : selectedMode?.name;
                // The mark is offered only where there is a genuine choice to be
                // asked about — the same rule askCommandOffered applies to a
                // cluster's state commands. One mode is not a question.
                return (
                    <>
                        <AskMark
                            label={t('routineedit.mode')}
                            offered={modes.length > 1}
                            asking={!!draft.ask_mode}
                            onToggle={next => updateDraft('ask_mode', next)}
                        >
                            <button className="sheet-trigger" onClick={() => setModeSheetOpen(true)}>
                                {draft.ask_mode
                                    // Asking, so no one mode is the answer — a name
                                    // behind this would read as a promise to set it.
                                    ? <span className="dim">{t('routineedit.ask_pending')}</span>
                                    : label
                                    ? <span className="row-inline gap-sm">
                                        {selectedMode && <ModeGlyph mode={selectedMode} />}{label}
                                      </span>
                                    : <span className="sheet-trigger-placeholder">{t('routineedit.select_mode')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </AskMark>
                        <p className={styles.formNote}>{t('routineedit.mode_cascade_note')}</p>
                    </>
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
                        // ★ ONLY AN ARGUMENT ON SCREEN MAY HOLD SAVE DOWN. A
                        // mandatory one the form does not render cannot be
                        // answered, so demanding it disables Save with nothing
                        // to act on. Both reasons for absence are asked at once
                        // (isArgShown): this tested only the conditional one,
                        // and the hidden one — a mandatory TransitionTime —
                        // made every colour and brightness command in the
                        // catalogue unsaveable as a step. The value is not
                        // missing when it is stored: the save path writes
                        // TransitionTime = 0 for exactly these commands.
                        if (!arg.is_optional && isArgShown(arg, argValues)) {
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
            // ★ ONE PREDICATE, BOTH ENDS. The executor refuses the same shapes
            // with the same rule, so a step the editor lets you save is a step
            // the house can actually perform — and a row written by a stale tab
            // is refused rather than half-performed.
            canSave = isDirty && notifyProblem({
                channels:        draft.channels,
                audience:        draft.audience,
                annunciator_cid: draft.annunciator_cid,
                message:         draft.message,
            }) === null;
        }
        if (draft.action_type === 'set_mode') canSave = draft.ask_mode || !!draft.mode_cid;

        return (
            <div className="editor-form">
                {/* The form shows only the controls the chosen type needs, so
                    what is on screen never adds up to the whole vocabulary —
                    the ⓘ is where the rest of it is written down. */}
                {/* The ⓘ sits beside the heading it explains, not at the far
                    edge of the row — same rule as every card header (see
                    CollapseCard's `help` slot). */}
                <div className="row mb-sm">
                    <h4>{isNewAction ? t('routineedit.add_action') : t('routineedit.edit_action')}</h4>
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

                <div className="row-actions form-actions">
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={cancelActionForm}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.save')} onClick={saveActionForm} disabled={!canSave}><SaveIcon /></button>
                </div>
            </div>
        );
    }

    // ── Dirty tracking + unsaved-changes guard ────────────────────────────────

    const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));
    const isDirty = open && editAuto !== null && (
        `${nameValue.trim()}|${descValue.trim()}|${iconValue ?? ''}|`
        + `${allowSig(selectedScheduleAllows)}|${actionsSig(editActions)}` !== loadedSig.current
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

                    {/* Tile artwork for the Home page, from the same curated set
                        a mode picks from — one picker, one icon set, so the two
                        rows of tiles cannot drift apart. Unset falls back to the
                        run glyph, which is what the Default swatch shows. */}
                    <IconPicker
                        value={iconValue}
                        onChange={setIconValue}
                        label={t('routineedit.icon_label')}
                        defaultGlyph={<RunIcon />}
                    />

                    {/* ★★ THE MESSAGE CARD USED TO BE HERE, AND ITS ABSENCE IS
                        THE POINT. One sentence per ROUTINE meant the step that
                        actually said something could not show what it said: the
                        Tell Someone form printed a note pointing three sections
                        up at a collapsed card, and a Play spoke by referencing
                        `{message}` — a token that meant the routine's sentence
                        inside an argument and an INCOMING context value inside
                        the routine's own message field. One token, two meanings,
                        told apart only by which box it was typed in.

                        The sentence now belongs to the Tell Someone step that
                        says it (migration 2039), which is also what lets two
                        such steps in one routine say different things. Do not
                        reintroduce a routine-level message: `context.message` is
                        still the token every channel of a step resolves, but it
                        is that STEP's, resolved per action. */}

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
                                                            : <span className="font-sm dim">{actionSummary(action, devices, routines, groups, modes, { labelFor: fromCid, audienceOptions, settings }, t)}</span>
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

                        {/* ── Run by ── EVERYTHING that starts this routine, which
                            is three different kinds of thing: a watch fires it, a
                            MODE runs it on select or deselect, and another ROUTINE
                            calls it as a step. The list used to hold only the
                            first, so a routine a mode ran every night — or one a
                            hallway routine called every time the door opened —
                            read "None — runs only when started directly", which is
                            the opposite of true.

                            ★★ ONLY THE WATCH HALF IS AUTHORED HERE. A watch link
                            belongs to this routine (hence Add, and swipe to
                            remove); a mode's select list and a caller's step
                            belong to the OTHER record, so those rows read only and
                            tap through to where they ARE edited. That tap is the
                            whole explanation for why they don't swipe — offering a
                            delete here would mean silently editing a record the
                            user isn't looking at.

                            ★ EVERY ROW SAYS WHAT KIND IT IS (KIND_LABEL_KEY). A
                            name can't: the same word may be both a mode and a
                            watch, a mode's glyph and a routine's are both chosen
                            from one icon set, and a routine that picked no icon
                            draws nothing at all. Same rule, same reason, as the
                            impact rows in editorFooter.jsx.

                            Hidden when created from a Watch/Mode picker — that
                            owner is open behind this editor, so the routine's own
                            answer to "who runs this" is noise. */}
                        {!hideWatches && (watches.length > 0 || onCreateWatch
                                          || modeInvokers.length > 0 || routineInvokers.length > 0) && (
                            <div className="separator-line">
                                <div className="section-header">
                                    <div className="name font-lg dim">
                                        {t('routineedit.run_by')}
                                        <button className="btn btn-icon btn-icon--small" title={t('common.add')}
                                            onClick={openWatchSheet}><AddIcon/></button>
                                    </div>
                                </div>
                                {selectedWatchCids.length + modeInvokers.length + routineInvokers.length === 0 && (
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
                                                        <span className="font-sm dim">{t(watchKindLabelKey(watch))}</span>
                                                    </span>
                                                </div>
                                            </SwipeRow>
                                        </div>
                                    );
                                })}
                                {modeInvokers.map(m => {
                                    // The full record, for its glyph and because the
                                    // mode editor is opened with the object. A mode
                                    // the local list hasn't got yields a row with no
                                    // tap rather than one that looks tappable and
                                    // does nothing.
                                    const mode = modes.find(x => x.mode_cid === m.mode_cid);
                                    return invokerRow(m.mode_cid, <ModeGlyph mode={mode ?? m} />, m.name,
                                        'mode', mode ? () => onOpenModeEdit?.(mode) : null);
                                })}
                                {routineInvokers.map(r => {
                                    // A routine's icon is OPTIONAL, so the row falls
                                    // back to the same glyph this page's own icon
                                    // picker shows for one that never chose — an
                                    // iconless row would otherwise sit unaligned
                                    // under the ones above it.
                                    const caller = (routines || []).find(x => x.routine_cid === r.routine_cid);
                                    return invokerRow(r.routine_cid,
                                        caller?.icon ? <ChosenIcon icon={caller.icon} /> : <RunIcon />,
                                        r.name, 'routine', () => onOpenRoutineEdit?.(r.routine_cid));
                                })}
                            </div>
                        )}

                    {/* ── Only during ── The Allow schedule this routine is
                        gated on: WHEN it may run, where "Run by" above says
                        WHO asks. Its own section rather than a row among the
                        actions, because it is the arbiter OVER them — the same
                        placement rule that put the user-override card above a
                        service's controls rather than inside them.

                        ★ HIDDEN ON A SYSTEM ROUTINE, and the server refuses to
                        store one. A system routine may be neither deleted nor
                        switched off so the house cannot stop reporting itself,
                        and an Allow narrow enough is that same shutdown wearing
                        a schedule. Same test as the footer below.

                        `single`, matching the watch editor. That is not a
                        limitation: a schedule is already an OR of its segments,
                        so "weekday evenings or weekend afternoons" is one
                        schedule with two segments — which is where that OR was
                        designed to live. */}
                    {!isSystemRoutine(auto) && (
                        <ScheduleAllowPicker
                            value={selectedScheduleAllows}
                            onChange={setSelectedScheduleAllows}
                            send={send}
                            active={active}
                            single
                            parkable
                            onCreateSchedule={onCreateSchedule}
                            onOpenSchedule={onOpenSchedule}
                            newScheduleId={newScheduleId}
                            onConsumeNewSchedule={onConsumeNewSchedule}
                        />
                    )}

                    {/* ★ A SYSTEM ROUTINE GETS NO FOOTER CONTROLS AT ALL — it may
                        be neither deleted nor switched off, and the server
                        refuses both. EditorFooter is already built for exactly
                        this: omitting `command` hides Delete ("for records that
                        may be disabled but never deleted"), and omitting
                        `onDisable` hides Disable. So the rule is stated by what
                        is NOT passed, and no new prop was needed.

                        Same test as the card and the same field the server
                        refuses on — one rule, three ends. Everything else on
                        this page stays editable, which is the whole point of a
                        system alert having become a routine: its name, its
                        message and its individual actions are the user's, and
                        switching off an action is how you quiet one. */}
                    {!isNew && !isSystemRoutine(auto) && (
                        <EditorFooter
                            send={send}
                            onError={showToast}
                            command={COMMANDS.ROUTINE_DELETE}
                            idParams={{ routine_cid: auto.routine_cid }}
                            itemName={nameValue || auto?.name}
                            title={t('routineedit.delete_title')}
                            enabled={enabled}
                            onDisable={toggleEnabled}
                            renderImpacts={r => (
                                <>
                                    <ImpactList heading={t('routines.fired_by_watches')}
                                        items={r.watches} keyOf={x => x.watch_cid} />
                                    <ImpactList heading={t('routines.run_by_modes')}
                                        items={r.modes} keyOf={x => x.mode_cid} />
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
                options={runnableRoutines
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
                open={annunciatorSheetOpen}
                title={t('routineedit.annunciator')}
                options={[
                    // Pinned at the top and offered FIRST, because "the default
                    // speaker" is the answer most announcements want: set the
                    // house's default once in Server Config and every routine
                    // that names this follows it.
                    { value: TARGET.SPEAKER, label: t('routineedit.annunciator_default'), atTop: true },
                    ...annunciators.map(a => ({ value: a.cid, label: a.label })),
                ]}
                value={actionForm?.draft?.annunciator_cid || ''}
                onSelect={cid => {
                    updateDraft('annunciator_cid', cid);
                    // The sounds a device offers are the device's own, so the
                    // schema is re-asked rather than carried over — and the
                    // arguments already set ride along so switching speakers
                    // does not silently blank a volume the user chose.
                    loadPlayArgs(cid, playArgsOf(actionForm?.draft ?? {}));
                }}
                onClose={() => setAnnunciatorSheetOpen(false)}
            />
            <BottomSheet
                open={audienceSheetOpen}
                title={t('routineedit.audience')}
                options={audienceOptions}
                multiSelect
                values={normalizeAudience(actionForm?.draft?.audience)}
                onSelect={v => {
                    const cur = normalizeAudience(actionForm?.draft?.audience);
                    if (cur.includes(v)) { updateDraft('audience', cur.filter(x => x !== v)); return; }
                    // ★ EVERYONE IS A SUPERSET, NOT A PEER. Picking it clears the
                    // rest; picking a role or a person clears IT, because a list
                    // reading "Everyone, and also Larry" promises a narrowing
                    // that does not happen. normalizeAudience collapses the first
                    // direction, so only the second needs saying here.
                    updateDraft('audience', v === AUDIENCE_EVERYONE
                        ? [AUDIENCE_EVERYONE]
                        : [...cur.filter(x => x !== AUDIENCE_EVERYONE), v]);
                }}
                onClose={() => setAudienceSheetOpen(false)}
                onCancel={() => setAudienceSheetOpen(false)}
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
