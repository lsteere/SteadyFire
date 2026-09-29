// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageWatchEdit.jsx
// ============================================================================
// Full-screen Watch editor page. Pushed onto the nav stack to add a new watch
// or edit an existing one; replaces the old inline card drawer in cardWatch.jsx.
// Both surfaces navigate here:
//   - the manager page (pageWatches) — free source picker
//   - the behaviors lenses (pageServiceBehaviors, for a service OR a group) —
//     source pre-filled/locked to that subject via the `presetSource` field
//
// There is no in-editor type toggle: the editor mode is INFERRED from context.
// On a new watch the entry-point `intent` decides ('condition' = watch a device
// changing, with per-source change/hold; 'do' = run on a schedule, shown as
// a Time→Run grid); on edit it is derived from the saved sources' fire_mode.
// Owns: name, source condition(s) with per-source fire mode + hold, the Do grid,
// mode modifier, Allow gating modifier, and what each When runs.
//
// ★ ANY / ALL / EACH, chosen by the tabs at the top of the When section, is
// the watch's KIND and decides the layout (source_logic 'or' / 'and' / 'each'):
//   ANY, ALL — the original watch: conditions, then ONE Run below them.
//   EACH     — When → Run pairs (a fob's eight presses, a switch's On and Off):
//              every When has its own Run nested under it. Adding one is a
//              device pick that opens the multi-select straight away (one
//              When per tick, each given its Run afterwards). Anything the
//              sheet can't list (a threshold, a hold) is set by editing a When.
// Storage is the same for all three (migration 3009): every source carries its
// own `run`, and ANY/ALL keep their one Run as identical copies on each. Mixing
// the two — some Whens sharing, some not — is deliberately not offered.
//
// HEADS UP: in Do mode this page IS the "New/Edit Schedule" screen — a Schedule
// of the Do kind is a watch, so it is edited here. pageScheduleAllowEdit.jsx is the
// other kind (Allow: a reusable window that GATES a watch); both are titled
// "Edit Schedule" because that is the user's word for both. Everything about a
// Do row — shape, order, validity, wire translation — is in _scheduleDoRow.js.
//
// Props:
//   open           — whether the page is visible
//   initialWatch — watch summary to edit (with watch_cid), or null for new
//   presetSource   — { node_cid, endpoint_cid } | { cluster_group_cid } to lock
//                    the source device/group (device page); null for the free picker
//   intent         — 'condition' | 'do' creation intent for a NEW watch
//                    (ignored on edit — the saved sources decide the mode)
//   send           — WebSocket send(command, params)
//   devices, locations, modes, routines — picker context
//   onSaved(savedWatch) — persist callback; upserts the watch into the parent list
//   onClose()             — dismiss the page (pop the nav stack)
//   navGuardRef    — ref the page populates while dirty so back-navigation prompts
// ============================================================================

import { useState, useRef, useEffect, useMemo } from 'react';
import { COMMANDS, formatDurationHMS, formatPascalCase } from '../../../shared/Shared.js';
import { parseId, baseCid, splitAttrSuffix, subjectCidOf, subjectsOf } from '../../../shared/cid.js';
import { watchFireMode, routinesControlEndpoint, findAtomicCommandRoutine,
         quickCommandRows } from '../utils/behavior.js';
import { qualifyLabel, serviceRows, comparisonWords } from '../utils/labels.js';
import { COMPARISONS, isRangeOperator, comparisonText } from '../../../shared/Severity.js';
import { nodeCidOf, newKey } from '../utils/helpers.js';
import { brokenCauseCids } from '../../../shared/Broken.js';
import { AUTO_NAME_PREFIX, enabledFlag, isEnabled } from '../../../shared/Utils.js';
import { useDragReorder }  from '../hooks/useDragReorder.js';
import { CancelIcon, SaveIcon, DragIcon, AddIcon, ModeGlyph, serviceImageKey } from '../utils/Icons.jsx';
import { deviceOrGroupOption, byDeviceName, ServiceOptionLabel } from '../parts/deviceComponents.jsx';
import Page                from '../parts/page.jsx';
import AutoNameFields      from '../parts/autoNameFields.jsx';
import EditorFooter, { ImpactList } from '../parts/editorFooter.jsx';
import DisabledBanner  from '../parts/disabledBanner.jsx';
import ReasonLine     from '../parts/reasonLine.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import ModalConfirm   from '../parts/modalConfirm.jsx';
import BottomSheet, { newItemOption } from '../parts/bottomSheet.jsx';
import RoutineList from '../parts/routineList.jsx';
import RunPreview  from '../parts/runPreview.jsx';
import { actionsFromLinked, linkedFromAction, linkedSig } from '../parts/routineLink.js';
import SwipeRow       from '../parts/swipeRow.jsx';
import DurationPicker      from '../parts/durationPicker.jsx';
import ScheduleAllowPicker      from '../parts/scheduleAllowPicker.jsx';
import ScheduleDoGrid from '../parts/scheduleDoGrid.jsx';
import { scheduleDoRowsFromSources, scheduleDoRowsToSources, scheduleDoRowsError,
         scheduleDoRowSig } from '../parts/scheduleDoRow.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }            from '../context/I18nContext.jsx';
import { useFeature }      from '../hooks/useFeature.js';
import { useLabel }        from '../context/LabelContext.jsx';
import { useSeverity }     from '../context/SeverityContext.jsx';

// Sentinel option value for the "＋ New mode…" row in the mode picker.
const ADD_MODE = '__add_mode__';

// Dirty signature — a stable JSON snapshot of every editable field. Captured
// once after the initial load (loadedSig) and recomputed each render; a
// mismatch means the user has unsaved changes (drives the back-navigation guard).
// `modes` and `scheds` take the modifier ROWS, not their cids: parking a
// modifier changes no membership, so a cid-only signature would call that edit
// "no change" and the dirty guard would let the user walk away from it without
// a prompt. Every other switch in this signature (sources and their runs) is
// folded in for the same reason.
function sigOf({ name, description, mode, sources, sourceLogic, modes: modeRows, scheduleAllows, scheduleDoRows }) {
    return JSON.stringify({
        name:     (name || '').trim(),
        desc:     (description || '').trim(),
        mode,
        sources:  (sources || []).map(s => [s.target_cid, s.internal_value, s.comparison_operator ?? 'eq', s.threshold_value ?? null,
                                             (s.fields ?? []).map(f => [f.field_id, [...(f.values ?? [])].sort()]),
                                             s.fire_mode ?? 'change', s.hold_duration_seconds ?? null, s.recurring_interval_minutes ?? null, s.max_repeats ?? null,
                                             enabledFlag(s.enabled), linkedSig(s.run)]),
        logic:    sourceLogic,
        modes:    (modeRows || []).map(m => [m.cid, enabledFlag(m.enabled)]).sort((a, b) => a[0] < b[0] ? -1 : 1),
        scheds:   (scheduleAllows || []).map(a => [a.cid, enabledFlag(a.enabled)]).sort((a, b) => a[0] < b[0] ? -1 : 1),
        do:       (scheduleDoRows || []).map(scheduleDoRowSig),
    });
}

// A source as the editor holds it: its Run in the run list's own link shape.
function sourceFromServer(s) {
    return { ...s, run: (s.run || []).map(a => linkedFromAction(a)), _key: newKey('sk') };
}

// A Run handed to another source. Fresh keys, so two sources never share a
// link object and RoutineList can key both.
function copyRun(run) {
    return (run || []).map(it => ({ ...it, _key: newKey('al') }));
}

// The pairs of an EACH watch run different things — the one state in which it
// cannot become ANY or ALL, which have one Run to give every When. STRICT: a
// When that runs nothing differs from one that runs something, or leaving EACH
// would hand the empty one a Run nobody chose for it.
function runsDiffer(sources) {
    return new Set((sources || []).map(s => JSON.stringify(linkedSig(s.run)))).size > 1;
}

// The tabs, in the order they read.
const SOURCE_LOGIC_TABS = ['or', 'and', 'each'];

// Key for one condition the "Choose several" sheet offers, and for the same
// condition already on the watch — so the sheet can leave out what is there.
const bulkAttrKey  = (target_cid, value) => `a:${target_cid}|${value}`;
const bulkEventKey = (event_cid, value)  => `e:${event_cid}|${value ?? ''}`;
function existingBulkKey(s) {
    if (s.target_type === 'event') {
        const fields = s.fields ?? [];
        if (fields.length === 0) return bulkEventKey(s.target_cid, null);
        if (fields.length === 1 && (fields[0].values ?? []).length === 1)
            return bulkEventKey(s.target_cid, fields[0].values[0]);
        return null;
    }
    if ((s.comparison_operator ?? 'eq') !== 'eq') return null;
    return bulkAttrKey(s.target_cid, s.internal_value);
}

export default function WatchEditPage({
    open,
    initialWatch = null,
    presetSource = null,
    // Creation intent from the entry point (no in-editor type toggle): 'condition'
    // (watch a device changing — change/hold sources) or 'do' (run on a
    // schedule). On edit the mode is inferred from the saved sources instead.
    intent = 'condition',
    // "Add to existing" entry: open an EXISTING watch with the add-source form
    // pre-seeded to the preset device (fan-out tier 2 — grow the inline set).
    addSource = false,
    // When a Do schedule is authored from a device's "Control" lens, the endpoint it
    // controls. The Do schedule's run picklist is then filtered to routines that act
    // on this service — the only thing linking the Do schedule to the device.
    controlTarget = null,
    send,
    showToast,
    devices = [], locations = [], modes = [], routines = [],
    onSaved,
    // Add a quick-action-created routine into App's shared list so it is reusable
    // and appears everywhere (the run picker's "Lamp — On" one-tap flow).
    onRoutinesChange,
    onClose,
    onDeleted,
    navGuardRef,
    // RoutineList "＋ New routine / alert…" flow (from App).
    active, onCreateRoutine, newRoutineId,
    onConsumeNewRoutine,
    // Tapping a Run row opens what it runs in its own editor — a routine or an
    // alert; the row is handed over whole so the caller routes on its kind.
    onOpenItem,
    // Mode picker "＋ New mode…" flow (from App). onOpenMode makes a listed mode
    // row tappable, the same way onOpenItem does for a Run row.
    onCreateMode, onOpenMode, newModeId, onConsumeNewMode,
    // Schedule modifier picker "＋ New schedule…" flow (from App). onOpenSchedule
    // makes a listed Allow schedule tappable, exactly as onOpenMode does above.
    onCreateSchedule, onOpenSchedule, newScheduleId, onConsumeNewSchedule,
}) {
    const { t } = useT();
    const { fromCid, service: labelService } = useLabel();
    const severity = useSeverity();
    const watch = initialWatch || {};
    const isNew   = !watch.watch_cid;

    // Nodes behind this watch's impairment — used to flag the source(s) that
    // reference them, the way the routine editor flags actions. Both causes
    // count: a source is worth marking whether its device was deleted or is
    // merely offline, and the card's own reason line says which.
    const brokenSourceNodes = new Set(
        brokenCauseCids(watch).map(nodeCidOf).filter(Boolean));

    // The page's own edge, tinted from the SAME resolution the card in the list
    // uses — so a broken watch does not go quiet the moment it is opened.
    // Suppressed while new: a record still being built has nothing wrong with it
    // yet, and coloring the page the user is mid-way through filling in reports
    // their unfinished work as a fault.
    const { level: sevLevel, reasonKey, reasonVars } = severity.forRecord(isNew ? null : watch, devices, routines);

    // Source device is locked to the current device/group on the device page.
    const presetGroupCid = presetSource?.cluster_group_cid ?? null;
    const presetNodeCid  = presetSource?.node_cid ?? null;
    const presetEpCid    = presetSource?.endpoint_cid ?? null;
    const sourceLocked   = !!presetSource;

    // Groups self-load (the source picker needs them); cards no longer pass them.
    const [groups, setGroups] = useState([]);

    // ── Enabled ───────────────────────────────────────────────────────────────
    // Held locally rather than read off `initialWatch` at save time: the in-editor
    // toggle writes straight through (WATCH_TOGGLE), so the prop goes stale the
    // moment it is used and saving would silently re-enable a just-disabled watch.
    // The page remounts per edit, so seeding from the prop is safe; the mount load
    // below refreshes it from the server's copy.
    const [enabled, setEnabled] = useState(isEnabled(watch.enabled));

    // ── Name / description ─────────────────────────────────────────────────
    // Held verbatim, marker and all. A field marked with a leading "·" is the
    // SERVER's to word (AutoName.js): it derives from the watch's conditions,
    // modes and run-list, and keeps doing so when something those quote gets
    // renamed elsewhere. Deleting the "·" claims the field back.
    //
    // ⚠ A BLANK NAME IS ALSO THE SERVER'S; A BLANK DESCRIPTION IS NOT. Nobody
    // deliberately leaves a watch nameless, so a blank name hands the wording
    // over — but "this watch needs no description" is a real answer, and it can
    // only be stored as the blank it is. That is why a watch with no description
    // yet starts at the MARKER rather than at empty: the marker is what says the
    // server owns it, and empty now means a person cleared it. See
    // OPTIONAL_AUTO_FIELDS in shared/Utils.js.
    const [nameValue, setNameValue] = useState(watch.name || '');
    const [descriptionValue, setDescriptionValue] = useState(watch.description ?? AUTO_NAME_PREFIX);
    const onNameChange = (v) => setNameValue(v);
    const onDescChange = (v) => setDescriptionValue(v);

    // ── Source list / keys ───────────────────────────────────────────────────
    // From the one app-wide counter (see newKey) — a per-mount ref restarts each
    // time this editor opens while the rows it keyed are still in state.
    const nextSourceKey = () => newKey('sk');

    // The source list is device-only (change/hold); a schedule source is surfaced
    // through the "Fires on" picker, so it's filtered out here. Each carries its
    // own `run`.
    const [editSources, setEditSources] = useState(
        () => (watch.sources || []).filter(s => s.fire_mode !== 'schedule_do').slice().sort((a, b) => (a.evaluation_order ?? 0) - (b.evaluation_order ?? 0)).map(sourceFromServer)
    );
    const [sourceForm,             setSourceForm]             = useState(null);
    const [closingSourceIndex,     setClosingSourceIndex]     = useState(null);

    const [sourceLogic, setSourceLogic] = useState(watch.source_logic ?? 'or');
    // The Each tab is the Watch: Each switch's to offer — unless this watch was
    // saved as Each, which keeps it (see FEATURES). The SAVED kind, not the
    // current tab, so stepping off Each can still step back.
    const [savedLogic,  setSavedLogic]  = useState(watch.source_logic ?? 'or');
    const offersEach = useFeature('watch_each') || savedLogic === 'each';
    const logicTabs  = SOURCE_LOGIC_TABS.filter(logic => logic !== 'each' || offersEach);

    // ANY / ALL: one Run, shown once below the Whens and held identically on
    // every source. EACH: every When shows and edits its own.
    const sharedRun = sourceLogic !== 'each';

    // ── Editor mode (inferred from context — no in-editor type toggle) ────────
    // 'condition' = watch a device changing (change/hold sources); 'do' =
    // run on a schedule (schedule sources rendered as a Time→Run grid). On a NEW
    // watch the entry-point `intent` decides; on EDIT the saved sources decide.
    const [editorMode] = useState(
        () => (watch.sources?.length
            ? (watchFireMode(watch) === 'schedule_do' ? 'do' : 'condition')
            : (intent === 'do' ? 'do' : 'condition'))
    );
    const isScheduleDo = editorMode === 'do';

    // Do rows (one per schedule source). Seeded from the summary for the
    // pre-load view; the full-detail load effect re-seeds with per-row runs.
    const [scheduleDoRows, setScheduleDoRows] = useState(() => scheduleDoRowsFromSources(watch.sources));
    const [holidayNames, setHolidayNames] = useState([]);   // for the Do schedule special-date picker

    // Run picklist scoping: when a Do schedule is authored against a device service
    // (controlTarget), restrict its Run picklist to routines that act on that
    // service — the only thing tying the Do schedule to the device. Anything else is
    // reachable through "New routine…". No controlTarget ⇒ no filter.
    const _routineMap = useMemo(() => new Map((routines || []).map(r => [r.routine_cid, r])), [routines]);
    const gridRoutines = useMemo(() => {
        if (!controlTarget) return routines;
        return (routines || []).filter(r =>
            routinesControlEndpoint([r.routine_cid], [controlTarget], _routineMap, groups));
    }, [routines, controlTarget, _routineMap, groups]);

    // ── One-tap quick actions for the target service ─────────────────────────
    // A freshly commissioned device has no routine yet, so the Run picklist would
    // offer only "New routine…". Instead we surface the service's own commands as
    // one-tap rows that find-or-create a tiny routine on demand and reuse it
    // thereafter. Scoped to an endpoint target (a group uses the intersection API;
    // not wired here). The command catalog already knows what a service can do —
    // no routine has to exist for us to offer its capabilities.
    const [endpointActions, setEndpointActions] = useState([]);
    useEffect(() => {
        // Only when controlling a concrete service (endpoint cid has a 4th segment).
        const isEndpoint = controlTarget && parseId(controlTarget).endpoint_id != null;
        if (!isEndpoint) { setEndpointActions([]); return; }
        let cancelled = false;
        send(COMMANDS.ROUTINE_GET_ENDPOINT_ACTIONS, { endpoint_cid: controlTarget })
            .then(res => { if (!cancelled) setEndpointActions(res.actions || []); })
            .catch(() => { if (!cancelled) setEndpointActions([]); });
        return () => { cancelled = true; };
    }, [controlTarget]); // eslint-disable-line react-hooks/exhaustive-deps

    // The rows themselves are a RULE over the catalog payload, so they live in
    // behavior.js with the askable lenses they are built from — see
    // quickCommandRows for why one "?" replaces a cluster's askable commands.
    const targetQualified = controlTarget ? fromCid(controlTarget)?.qualified ?? '' : '';
    const quickActions = useMemo(
        () => (controlTarget ? quickCommandRows(endpointActions, routines, targetQualified) : []),
        [endpointActions, routines, controlTarget, targetQualified]);

    // Find-or-create the atomic routine behind a quick action, add it to the
    // shared routine list (so it is reusable and shows everywhere), and return it
    // for the run picker to link. Reuse keeps a service's On/Off in ONE routine.
    async function ensureQuickRoutine(qa) {
        const existing = findAtomicCommandRoutine(routines, qa.cluster_cid, qa.command);
        if (existing) return { routine_cid: existing.routine_cid, name: existing.name };
        const action = { action_type: 'command', target_cid: qa.cluster_cid, command: qa.command, params: null };
        // No name sent: a machine-made atomic routine is exactly the case the
        // server should word, so it comes back "*"-marked and stays in step with
        // the service it commands. `qa.name` is only the local fallback.
        const res = await send(COMMANDS.ROUTINE_CREATE, { actions: [action] });
        if (!res?.routine_cid) return null;
        const name = res.name ?? qa.name;
        // ⚠ is_parameterized COMES BACK AND MUST BE CARRIED. The run list asks
        // this record whether the link needs answering, so a locally-assembled
        // routine without it links a "?" with no value input — and then starts
        // offering one after the next refetch, for no visible reason. ROUTINE_CREATE
        // already returns the param fields for exactly this case; spread them
        // rather than restating which ones there are.
        const { routine_cid: _cid, name: _n, description: _d, ...paramFields } = res;
        const routine = {
            routine_cid: res.routine_cid, name, description: res.description ?? null, enabled: 1,
            ...paramFields,
            actions: [{ ...action, routine_cid: res.routine_cid, execution_order: 1 }],
        };
        onRoutinesChange?.([...routines, routine]);
        return { routine_cid: res.routine_cid, name };
    }

    // Per-source fire mode + hold fields live in the source FORM now (a watch can
    // hold several sources independently): 'change' fires on the rising edge,
    // 'hold' fires after the condition has been held for the duration.
    const [pickerFireMode,     setPickerFireMode]     = useState('change');
    const [pickerHoldDuration, setPickerHoldDuration] = useState(0);
    const [pickerHoldInterval, setPickerHoldInterval] = useState('');
    const [pickerHoldMax,      setPickerHoldMax]      = useState('');
    // The open form's Run — this When's own, while each When has one.
    const [pickerRun,          setPickerRun]          = useState([]);

    // ── Picker state ─────────────────────────────────────────────────────────
    const [pickerNodeCid,        setPickerNodeCid]        = useState('');
    const [pickerEpCid,          setPickerEpCid]          = useState('');
    const [pickerAttrCid,        setPickerAttrCid]        = useState('');
    const [pickerValue,          setPickerValue]          = useState('');
    const [pickerOperator,       setPickerOperator]       = useState('eq');
    const [pickerNumericValue,   setPickerNumericValue]   = useState('');
    const [pickerNumericValueHi, setPickerNumericValueHi] = useState('');
    const [endpointAttrs,        setEndpointAttrs]        = useState([]);
    const [attrsLoading,         setAttrsLoading]         = useState(false);
    const [pickerGroupCid,       setPickerGroupCid]       = useState('');
    const [groupAttrs,           setGroupAttrs]           = useState([]);
    const [groupAttrsLoading,    setGroupAttrsLoading]    = useState(false);
    const sourceType = pickerGroupCid ? 'group' : 'cluster';

    // ── Mode modifier + routines ─────────────────────────────────────────────
    // One row per named mode, each carrying its own switch — the same shape as a
    // When row, because it is the same idea: a member the user may park without
    // losing it. Held as objects rather than as a cid list plus a set of parked
    // cids; two collections describing one set is how they drift.
    const [selectedModes, setSelectedModes] = useState(
        () => (watch.mode_modifier || []).map(m => ({ cid: m.mode_cid, enabled: enabledFlag(m.enabled) }))
    );
    // Membership only — for the picker and the dirty signature, neither of which
    // cares whether a member is currently in force.
    const selectedModeCids = useMemo(() => selectedModes.map(m => m.cid), [selectedModes]);
    // Buffered picks in the open mode sheet — committed on Done, discarded on
    // Cancel (the Kit member / Run buffered multi-select pattern). Reset each open.
    const [pendingModeCids, setPendingModeCids] = useState([]);
    // Allow-schedule modifier — the same row shape as the modes above, and for
    // the same reason: each attachment carries its own switch (watch_mod.enabled),
    // so parking one suspends that gate on THIS watch without disturbing the
    // schedule itself or any other watch pointing at it.
    const [selectedScheduleAllows, setSelectedScheduleAllows] = useState(
        () => (watch.schedule_allow_modifier || []).map(a => ({ cid: a.schedule_allow_cid, enabled: enabledFlag(a.enabled) }))
    );

    // Armed while the user is off creating a new mode in its editor; baseline is
    // the newest mode id at arm time so only a real creation auto-selects.
    const [awaitingMode, setAwaitingMode] = useState(false);
    const modeBaselineRef = useRef(null);

    // ── Saving / sheets ──────────────────────────────────────────────────────
    const [saving,    setSaving]    = useState(false);
    const [saveError, setSaveError] = useState(null);
    const [deviceSheetOpen,   setDeviceSheetOpen]   = useState(false);
    const [attrSheetOpen,     setAttrSheetOpen]     = useState(false);
    // Cluster EVENTS this endpoint can be watched for, and the per-field
    // conditions chosen on one. `pickerFields` is { field_id: [value, …] } —
    // rows sharing a field_id are an OR-set and separate fields are ANDed, the
    // same grouping the modifiers use, so the shape IS the logic.
    const [endpointEvents,   setEndpointEvents]   = useState([]);
    const [pickerFields,     setPickerFields]     = useState({});
    const [fieldSheetId,     setFieldSheetId]     = useState(null);
    const [valueSheetOpen,    setValueSheetOpen]    = useState(false);
    const [operatorSheetOpen, setOperatorSheetOpen] = useState(false);
    const [modeSheetOpen,     setModeSheetOpen]     = useState(false);
    const [fireModeSheetOpen, setFireModeSheetOpen] = useState(false);
    // "Choose several": the buffered picks in the open sheet, committed on
    // Done (one new When each) and discarded on Cancel.
    const [bulkSheetOpen, setBulkSheetOpen] = useState(false);
    const [pendingBulk,   setPendingBulk]   = useState([]);
    // Armed by a device pick while adding under EACH; the sheet opens once that
    // device's attributes have loaded (see the effect beside bulkOptions).
    const [bulkAutoOpen,  setBulkAutoOpen]  = useState(false);

    // ── Dirty tracking ────────────────────────────────────────────────────────
    // loadedSig is the baseline captured after the initial load; `loaded` gates
    // the dirty check until the async load (or new-watch seed) has run, so the
    // editor never reports dirty before it has finished setting up.
    const loadedSig = useRef('');
    const [loaded, setLoaded] = useState(false);

    // ── On mount: load full detail (edit) or seed the preset source (new) ─────
    // The page remounts per edit (App keys it on the descriptor), so the [] mount
    // effect always runs against a fresh `initialWatch`.
    useEffect(() => {
        if (!open) return;
        (async () => {
            send(COMMANDS.GROUP_GET_ALL).then(r => setGroups(r.groups || [])).catch(() => {});

            // Named dates a Do row can anchor to (same list the Allow editor
            // offers). Failure just leaves the picker with "None" — a Do schedule can
            // always fall back to weekdays.
            send(COMMANDS.CALENDAR_GET_ALL, {})
                .then(cal => setHolidayNames([...new Set((cal.dates || []).map(d => d.name))]))
                .catch(() => {});

            if (!isNew && watch.watch_cid) {
                try {
                    const result = await send(COMMANDS.WATCH_GET, { watch_cid: watch.watch_cid });
                    const full = result.watch;
                    // The source list holds DEVICE sources (change/hold) each
                    // carrying its own fire_mode + hold params and its own Run
                    // (through RoutineList's converter — hand-copying the fields
                    // is what once dropped `params` and made a saved routine
                    // value read "?" on reopen); schedule sources become Do-grid
                    // rows instead. editorMode was fixed at init (inferred from
                    // these same sources).
                    const deviceSrcs = (full.sources || []).filter(s => s.fire_mode !== 'schedule_do');
                    const sortedSources = deviceSrcs.slice().sort((a, b) => (a.evaluation_order ?? 0) - (b.evaluation_order ?? 0)).map(sourceFromServer);
                    const modeRows     = (full.mode_modifier || []).map(m => ({ cid: m.mode_cid, enabled: enabledFlag(m.enabled) }));
                    const scheduleAllows = (full.schedule_allow_modifier || []).map(a => ({ cid: a.schedule_allow_cid, enabled: enabledFlag(a.enabled) }));
                    const rows         = scheduleDoRowsFromSources(full.sources);

                    setNameValue(full.name || '');
                    setDescriptionValue(full.description ?? AUTO_NAME_PREFIX);
                    setEnabled(isEnabled(full.enabled));
                    setSelectedModes(modeRows);
                    setSelectedScheduleAllows(scheduleAllows);
                    setEditSources(sortedSources);
                    setScheduleDoRows(rows);
                    setSourceLogic(full.source_logic ?? 'or');
                    setSavedLogic(full.source_logic ?? 'or');

                    loadedSig.current = sigOf({
                        name: full.name || '', description: full.description ?? AUTO_NAME_PREFIX,
                        mode: editorMode, sources: sortedSources,
                        sourceLogic: full.source_logic ?? 'or',
                        modes: modeRows, scheduleAllows, scheduleDoRows: rows,
                    });

                    // "Add to existing": jump straight into the add-source form,
                    // seeded to the preset device, so the user only picks attr+value.
                    if (addSource && sourceLocked && editorMode !== 'do') {
                        await openAddSourceForm(true);
                    }
                } catch {}
            } else {
                // New watch — baseline is the empty initial state.
                loadedSig.current = sigOf({
                    name: '', description: AUTO_NAME_PREFIX, mode: editorMode, sources: [], sourceLogic,
                    modes: [], scheduleAllows: [], scheduleDoRows: [],
                });
                if (!isScheduleDo && sourceLocked && (watch.sources || []).length === 0) {
                    // New condition watch on a device page — open the source form
                    // pre-seeded to the locked device so the user only picks attr + value.
                    openAddSourceForm();
                }
            }
            setLoaded(true);
        })();
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Derived ──────────────────────────────────────────────────────────────
    // Flat list of selectable SERVICE sources — ONE entry per watchable
    // endpoint across all real devices, labelled "Service (Location)" through the
    // shared resolver (labelService). The source picker selects a service directly
    // (no device→service two-step), so every option matches the resolved labels
    // shown in the When list and everywhere else — a multi-service device simply
    // contributes one option per service rather than a single device-named row.
    // Groups are NOT here: they come from the `groups` prop and are merged in at
    // sourceOptions below, which is also where the whole list is sorted.
    const watchServices = serviceRows(devices, {
        label:    labelService,
        imageKey: serviceImageKey,
        include:  s => s.has_watch_attrs,
    });

    const seenAttrCids = new Set();
    const attrOptions  = endpointAttrs
        .filter(a => { if (seenAttrCids.has(a.attribute_cid)) return false; seenAttrCids.add(a.attribute_cid); return true; })
        .map(a => ({
            value: a.attribute_cid,
            label: a.cluster_name ? `${formatPascalCase(a.cluster_name)} — ${formatPascalCase(a.attribute_name)}` : formatPascalCase(a.attribute_name),
        }));
    // ★ ONE PICKER, TWO KINDS. "What does this watch read" is a single question,
    // so an event sits in the same list as the attributes rather than behind a
    // mode switch the user would have to find first. What CHANGES is below the
    // picker: an attribute has one value, an event has a condition per payload
    // field.
    const eventOptions = endpointEvents.map(e => ({
        value: e.event_cid,
        label: `${formatPascalCase(e.cluster_name)} — ${formatPascalCase(e.event_name)}`,
    }));
    const selectedEvent = endpointEvents.find(e => e.event_cid === pickerAttrCid) ?? null;

    const valueOptions = endpointAttrs
        .filter(a => a.attribute_cid === pickerAttrCid)
        .map(a => ({ value: a.internal_value, label: a.display_name || a.internal_value }));
    const selectedAttrCategory = endpointAttrs.find(a => a.attribute_cid === pickerAttrCid)?.value_category ?? 'discrete';

    // ⚠ NEVER PRINT A CID ON SCREEN. The picker's options are ATTRIBUTES, so a
    // source the editor has no picker for — an EVENT source, whose target is
    // "<cluster_cid>:<event_id>" — matches no option and used to fall through to
    // its raw target_cid in the Attribute field. The server projects the
    // resolved event name onto the row (resolveSourceDisplayValue), which is
    // what the field says instead. Shared by both pickers so neither can
    // regrow the fallback on its own.
    const editingSource = sourceForm?.mode === 'edit' ? editSources[sourceForm.index] : null;
    const attrFieldLabel = (options) =>
        options.find(o => o.value === pickerAttrCid)?.label
        ?? eventOptions.find(o => o.value === pickerAttrCid)?.label
        ?? editingSource?.display_value
        ?? '—';

    // ── Data loading ──────────────────────────────────────────────────────────
    async function loadGroupAttrs(cluster_group_cid) {
        if (!cluster_group_cid) { setGroupAttrs([]); return []; }
        setGroupAttrsLoading(true);
        setGroupAttrs([]);
        setPickerAttrCid(''); setPickerValue('');
        try {
            const result = await send(COMMANDS.WATCH_GET_GROUP_ATTRS, { cluster_group_cid });
            const rows = result.attrs || [];
            setGroupAttrs(rows);
            const seen = new Set();
            const uniqueAttrs = rows.filter(a => !seen.has(a.attribute_cid) && seen.add(a.attribute_cid));
            if (uniqueAttrs.length === 1) setPickerAttrCid(uniqueAttrs[0].attribute_cid);
            return rows;
        } catch { return []; }
        finally { setGroupAttrsLoading(false); }
    }

    async function loadEndpointAttrs(endpoint_cid, preserve) {
        if (!endpoint_cid) { setEndpointAttrs([]); setEndpointEvents([]); return []; }
        setAttrsLoading(true);
        setEndpointAttrs([]);
        if (!preserve) { setPickerAttrCid(''); setPickerValue(''); }
        try {
            const result = await send(COMMANDS.WATCH_GET_ENDPOINT_ATTRS, { endpoint_cid });
            const rows = result.attrs || [];
            setEndpointAttrs(rows);
            setEndpointEvents(result.events || []);
            return rows;
        } catch { return []; }
        finally { setAttrsLoading(false); }
    }

    function autoSelectAttr(rows) {
        const seen = new Set();
        const unique = rows.filter(a => !seen.has(a.attribute_cid) && seen.add(a.attribute_cid));
        if (unique.length === 1) setPickerAttrCid(unique[0].attribute_cid);
    }

    function resetPickers() {
        setPickerFields({});
        setPickerNodeCid('');
        setPickerEpCid('');
        setPickerAttrCid('');
        setPickerValue('');
        setPickerOperator('eq');
        setPickerNumericValue('');
        setPickerNumericValueHi('');
        setEndpointAttrs([]);
        setPickerGroupCid('');
        setGroupAttrs([]);
        setPickerFireMode('change');
        setPickerHoldDuration(0);
        setPickerHoldInterval('');
        setPickerHoldMax('');
        setPickerRun([]);
    }

    // Seed the picker to the locked device/group (device page).
    async function seedPresetSource() {
        if (presetGroupCid) {
            setPickerGroupCid(presetGroupCid);
            await loadGroupAttrs(presetGroupCid);
        } else if (presetEpCid) {
            setPickerNodeCid(presetNodeCid || '');
            setPickerEpCid(presetEpCid);
            const rows = await loadEndpointAttrs(presetEpCid);
            autoSelectAttr(rows);
        } else if (presetNodeCid) {
            setPickerNodeCid(presetNodeCid);
            // Auto-select when the locked node exposes exactly one watchable
            // service (the common single-service case); otherwise leave it for the
            // user to pick the specific service from the flat source list.
            const svcs = watchServices.filter(s => s.node_cid === presetNodeCid);
            if (svcs.length === 1) {
                setPickerEpCid(svcs[0].endpoint_cid);
                const rows = await loadEndpointAttrs(svcs[0].endpoint_cid);
                autoSelectAttr(rows);
            }
        }
    }

    // ── Picker handlers ───────────────────────────────────────────────────────
    // The picker selects a SERVICE directly (its endpoint_cid). Set the node +
    // endpoint and load that endpoint's attributes — no node-detail round trip or
    // service sub-step.
    async function onServiceSelect(endpoint_cid) {
        const { node_cid } = parseId(endpoint_cid);
        setPickerNodeCid(node_cid || '');
        setPickerEpCid(endpoint_cid);
        setPickerAttrCid('');
        setPickerValue('');
        setPickerOperator('eq');
        setPickerNumericValue('');
        setPickerNumericValueHi('');
        const rows = await loadEndpointAttrs(endpoint_cid);
        autoSelectAttr(rows);
    }

    function onAttrChange(attribute_cid) {
        setPickerAttrCid(attribute_cid);
        setPickerValue('');
        setPickerOperator('eq');
        setPickerNumericValue('');
        setPickerNumericValueHi('');
        setSaveError(null);
    }

    function onValueChange(internal_value) {
        setPickerValue(internal_value);
        setSaveError(null);
    }

    function onOperatorChange(op) {
        setPickerOperator(op);
        if (!isRangeOperator(op)) setPickerNumericValueHi('');
    }

    // ── Source CRUD ───────────────────────────────────────────────────────────
    async function openAddSourceForm(forceSeed = false) {
        setClosingSourceIndex(null);
        setSourceForm({ mode: 'add', index: null });
        resetPickers();
        // Entering from a device pre-fills only the FIRST condition; further
        // conditions start blank so a watch can span multiple devices. The
        // "add to existing" entry (forceSeed) seeds the preset device even though
        // the watch already has sources — that's the whole point of the gesture.
        // EACH with its device already chosen: that device, not the preset —
        // and straight to its values when it has only one service to pick.
        const subject = sharedRun ? null : [...subjectsOf(editSources)][0];
        if (subject) {
            const only = sourceOptions.filter(o => subjectCidOf(o.value) === subject);
            if (only.length === 1) { setBulkAutoOpen(true); await onSourceChange(only[0].value); }
            return;
        }
        if (sourceLocked && (forceSeed || editSources.length === 0)) {
            if (!sharedRun) setBulkAutoOpen(true);
            await seedPresetSource();
        }
    }

    async function openEditSourceForm(index) {
        const source = editSources[index];
        setClosingSourceIndex(null);
        setSourceForm({ mode: 'edit', index });

        // Per-source fire mode + hold params (independent of the device/group pick).
        setPickerFireMode(source.fire_mode === 'hold' ? 'hold' : 'change');
        setPickerHoldDuration(source.hold_duration_seconds ?? 0);
        setPickerHoldInterval(source.recurring_interval_minutes != null ? String(source.recurring_interval_minutes) : '');
        setPickerHoldMax(source.max_repeats != null ? String(source.max_repeats) : '');
        setPickerRun(source.run ?? []);

        if (source.target_type === 'group') {
            const group_cid = baseCid(source.target_cid);
            setPickerGroupCid(group_cid);
            await loadGroupAttrs(group_cid);
            setPickerAttrCid(source.target_cid);
            setPickerValue(source.internal_value || '');
            setPickerOperator(source.comparison_operator ?? 'eq');
            setPickerNumericValue(source.internal_value ?? '');
            setPickerNumericValueHi(source.threshold_value ?? '');
            return;
        }

        const { node_cid, endpoint_cid } = parseId(source.target_cid);
        setPickerNodeCid(node_cid || '');
        setPickerEpCid(endpoint_cid || '');
        setPickerAttrCid(source.target_cid || '');
        setPickerValue(source.target_type === 'event' ? '' : (source.internal_value || ''));
        setPickerFields(Object.fromEntries(
            (source.fields ?? []).map(f => [f.field_id, f.values ?? []])
        ));

        if (endpoint_cid) await loadEndpointAttrs(endpoint_cid, true);

        setPickerOperator(source.comparison_operator ?? 'eq');
        setPickerNumericValue(source.internal_value ?? '');
        setPickerNumericValueHi(source.threshold_value ?? '');
    }

    // Per-source fire mode + hold params from the form (folded into every built
    // source). A 'change' source clears the hold params; a 'hold' source carries
    // duration + optional repeat/max.
    function holdFieldsFromForm() {
        if (pickerFireMode !== 'hold') {
            return { fire_mode: 'change', hold_duration_seconds: null, recurring_interval_minutes: null, max_repeats: null };
        }
        const interval = pickerHoldInterval ? (parseInt(pickerHoldInterval, 10) || null) : null;
        return {
            fire_mode:                  'hold',
            hold_duration_seconds:      Math.floor(pickerHoldDuration) || 0,
            recurring_interval_minutes: interval,
            max_repeats:                interval && pickerHoldMax ? (parseInt(pickerHoldMax, 10) || null) : null,
        };
    }

    // Build a source POJO from the current picker state (no list/state mutation).
    function buildSourceFromForm() {
        const target_cid = pickerAttrCid;

        // An event source states its conditions as a field list — always, even
        // when empty. The server treats a MISSING `fields` key as "this caller
        // does not understand event sources" and refuses to write the source at
        // all, precisely so a source that matches every occurrence can never be
        // created by accident.
        if (selectedEvent) {
            return {
                target_cid, target_type: 'event',
                internal_value:      selectedEvent.event_name,
                comparison_operator: 'eq',
                threshold_value:     null,
                display_value:       formatPascalCase(selectedEvent.event_name),
                fields: selectedEvent.fields
                    .map(f => ({ field_id: f.field_id, values: pickerFields[f.field_id] ?? [] }))
                    .filter(f => f.values.length > 0),
                fire_mode: 'change', hold_duration_seconds: null,
                recurring_interval_minutes: null, max_repeats: null,
            };
        }
        const activeAttrs = sourceType === 'group' ? groupAttrs : endpointAttrs;
        const activeAttrCategory = activeAttrs.find(a => a.attribute_cid === target_cid)?.value_category ?? 'discrete';

        if (activeAttrCategory === 'numeric') {
            return {
                target_cid, target_type: sourceType,
                internal_value:      pickerNumericValue,
                comparison_operator: pickerOperator,
                threshold_value:     isRangeOperator(pickerOperator) ? pickerNumericValueHi : null,
                // The same words the server projects (resolveSourceDisplayValue),
                // so the row reads the same before and after a reload.
                display_value:       comparisonText(pickerOperator, pickerNumericValue, pickerNumericValueHi, comparisonWords(t)),
                ...holdFieldsFromForm(),
            };
        }
        return {
            target_cid, target_type: sourceType,
            internal_value:      pickerValue,
            comparison_operator: 'eq',
            threshold_value:     null,
            display_value:       activeAttrs.find(a => a.attribute_cid === target_cid && a.internal_value === pickerValue)?.display_name ?? pickerValue,
            ...holdFieldsFromForm(),
        };
    }

    // The Run a new When starts with: under ANY/ALL it joins the one Run the
    // others share (the sixth leak sensor runs the alarm like the other five);
    // under EACH it starts empty — the point is that it gets its own.
    const newSourceRun = (list) => (sharedRun ? copyRun(list[0]?.run) : []);

    // The form edits a Run under EACH, and for the FIRST When of an ANY/ALL
    // watch — there is no shared Run below the list until a When exists to
    // hold it.
    const formOwnsRun = !sharedRun || (sourceForm?.mode === 'add' && editSources.length === 0);

    // Apply the open source form's built source to a source list (add or edit).
    // Under ANY/ALL the form has no Run of its own — the shared one is edited
    // below the Whens — so an edited source keeps its run and an added one
    // joins it.
    function applySourceForm(list) {
        const built = buildSourceFromForm();
        if (sourceForm.mode === 'edit') {
            // Preserve the source's held/enabled state across an edit — `built`
            // deliberately omits `enabled`, so the existing flag on `s` survives.
            return list.map((s, i) => i === sourceForm.index
                ? { ...s, ...built, ...(formOwnsRun ? { run: pickerRun } : {}) } : s);
        }
        return [...list, { ...built, enabled: 1, _key: nextSourceKey(),
                           run: formOwnsRun ? pickerRun : newSourceRun(list) }];
    }

    // The one Run of an ANY/ALL watch, written onto every source.
    function setSharedRunList(run) {
        setEditSources(prev => prev.map((s, i) => ({ ...s, run: i === 0 ? run : copyRun(run) })));
    }

    // Into EACH is free: every When already holds a copy of the shared Run,
    // and from here each can change its own. Out of EACH only while every pair
    // runs the same thing — the tabs are disabled otherwise, and say why.
    const leaveEachLocked = sourceLogic === 'each' && runsDiffer(editSources);
    function chooseSourceLogic(logic) {
        if (logic === sourceLogic || sourceForm) return;
        if (logic !== 'each' && leaveEachLocked) return;
        setSourceLogic(logic);
    }

    function saveSourceForm() {
        if (!canSaveSource) return;
        setEditSources(applySourceForm(editSources));
        setSourceForm(null);
        setClosingSourceIndex(null);
        resetPickers();
    }

    function cancelSourceForm() {
        setBulkAutoOpen(false);
        if (sourceForm?.mode === 'edit') {
            setClosingSourceIndex(sourceForm.index);
        } else {
            setSourceForm(null);
        }
        resetPickers();
    }

    // Swipe-delete, under the same UndoBar as the mode and Allow rows. By KEY
    // and against the latest list: the commit fires from a timer after the
    // cancel window, when indexes (and this render's list) may be stale.
    function deleteSource(key) {
        setEditSources(prev => prev.filter(s => s._key !== key));
    }

    // Hold (disable) / resume (enable) a condition — buffered like every other
    // edit; the flag persists on Save and the matcher skips held sources.
    function setSourceEnabled(index, on) {
        setEditSources(prev => prev.map((s, i) => i === index ? { ...s, enabled: enabledFlag(on) } : s));
    }

    function toggleMode(mode_cid) {
        setSelectedModes(prev =>
            prev.some(m => m.cid === mode_cid)
                ? prev.filter(m => m.cid !== mode_cid)
                : [...prev, { cid: mode_cid, enabled: 1 }]
        );
    }

    // Park (disable) / resume a single mode row — buffered like every other edit.
    // Parking the LAST in-force row leaves the watch firing in every mode, which
    // is the intended reading of "suspend this modifier"; the row staying on
    // screen, struck through, is what keeps that from being a surprise.
    function setModeEnabled(mode_cid, on) {
        setSelectedModes(prev =>
            prev.map(m => m.cid === mode_cid ? { ...m, enabled: enabledFlag(on) } : m)
        );
    }

    // Mode sheet tap router: the "＋ New mode…" row arms the create round-trip
    // (and closes the sheet — it portals to <body>, so it would float over the
    // pushed editor); every other row toggles the pending buffer.
    function handlePickMode(value) {
        if (value === ADD_MODE) {
            modeBaselineRef.current = newModeId ?? null;
            setAwaitingMode(true);
            setModeSheetOpen(false);
            onCreateMode?.();
            return;
        }
        setPendingModeCids(prev => prev.includes(value) ? prev.filter(c => c !== value) : [...prev, value]);
    }

    // Open the mode sheet with the buffer seeded from the committed selection.
    function openModeSheet() {
        setPendingModeCids(selectedModeCids);
        setModeSheetOpen(true);
    }

    // Done: commit the buffer to the live selection. Rows that survive keep the
    // switch they already had — re-picking a set in the sheet is a membership
    // edit, not a reason to un-park what the user parked.
    function commitModeSheet() {
        setSelectedModes(prev => pendingModeCids.map(cid =>
            prev.find(m => m.cid === cid) ?? { cid, enabled: 1 }
        ));
        setModeSheetOpen(false);
    }

    // On return from the mode editor, auto-select the new mode if one appeared
    // (id changed vs. arm-time baseline). `modes` is a live prop so its name
    // resolves without a refresh. No sheet reopen.
    useEffect(() => {
        if (!awaitingMode || !active) return;
        if (newModeId != null && newModeId !== modeBaselineRef.current) {
            setSelectedModes(prev => prev.some(m => m.cid === newModeId)
                ? prev : [...prev, { cid: newModeId, enabled: 1 }]);
            onConsumeNewMode?.();
        }
        setAwaitingMode(false);
    }, [awaitingMode, active, newModeId]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Summary / option builders ─────────────────────────────────────────────
    function sourceSummary(source) {
        if (!source.target_cid) return '?';
        // An event's conditions are part of WHICH When this is: a fob watch has
        // four "Initial Press" rows, told apart only by their button. Values in
        // one field are alternatives (", "); separate fields are ANDed (" · ").
        const fieldText = (source.fields ?? [])
            .map(f => (f.values ?? []).map(v => formatPascalCase(v)).join(', '))
            .filter(Boolean).join(' · ');
        const shown = source.display_value ?? source.internal_value ?? '?';
        const value = fieldText ? `${shown} · ${fieldText}` : shown;
        if (source.target_type === 'group') {
            const group_cid = baseCid(source.target_cid);
            const group     = groups.find(g => g.cluster_group_cid === group_cid);
            return `${t('watchedit.group_prefix')}${group?.name ?? group_cid ?? '?'} → ${value}`;
        }
        // The source targets a specific SERVICE (endpoint). The centralized
        // resolver maps the cid straight to that service's "<name | type>
        // (<location>)" — service names usually default to the endpoint type, and
        // fromCid is service-first so even a multi-service device names the exact
        // service here (never the device/product name).
        const { label, location } = fromCid(source.target_cid);
        return `${qualifyLabel(label, location)} → ${value}`;
    }

    // The same picklist icon shown when the source was chosen — a group badge for
    // group sources, otherwise the service's type image. Built through the shared
    // deviceOrGroupOption so the row and the picker never diverge.
    function sourceIcon(source) {
        if (source.target_type === 'group') {
            const group_cid = baseCid(source.target_cid);
            return deviceOrGroupOption({ is_group: true, cluster_group_cid: group_cid, name: '',
                image_key: groupImageByCid.get(group_cid) ?? null }).icon;
        }
        // target_cid is attribute-level — trim to the endpoint to find the service.
        const { endpoint_cid } = parseId(source.target_cid);
        const svc = watchServices.find(s => s.endpoint_cid === endpoint_cid);
        return deviceOrGroupOption({ endpoint_cid, name: '',
            image_key: svc?.image_key ?? null }).icon;
    }

    // The group behind a group source, and its members as they stand NOW — the
    // confirm names exactly these, and detachSource copies exactly these.
    function detachTarget(index) {
        const source = editSources[index];
        if (!source || source.target_type !== 'group') return null;
        const { cid: group_cid, attribute_id } = splitAttrSuffix(source.target_cid);
        const group = groups.find(g => g.cluster_group_cid === group_cid);
        return { source, group, attr_id: attribute_id ?? '', members: group?.members ?? [] };
    }

    // Confirmed first: saved, the watch stops following the group, so a service
    // added to it later is silently left out. Cancel still reverts the draft.
    const [detachIndex, setDetachIndex] = useState(null);
    const detachPending = detachIndex == null ? null : detachTarget(detachIndex);

    // Expand a group source into one individual cluster source per member,
    // carrying the same condition. A COPY that breaks the link — the Group itself
    // is left intact for other users.
    function detachSource(index) {
        const target = detachTarget(index);
        if (!target || target.members.length === 0) return;
        const { source, attr_id, members } = target;
        const individuals = members.map(cluster_cid => ({
            _key:                       nextSourceKey(),
            target_type:                'cluster',
            target_cid:                 `${cluster_cid}.${attr_id}`,
            internal_value:             source.internal_value ?? null,
            comparison_operator:        source.comparison_operator ?? 'eq',
            threshold_value:            source.threshold_value ?? null,
            display_value:              source.display_value ?? source.internal_value ?? null,
            fire_mode:                  source.fire_mode ?? 'change',
            hold_duration_seconds:      source.hold_duration_seconds ?? null,
            recurring_interval_minutes: source.recurring_interval_minutes ?? null,
            max_repeats:                source.max_repeats ?? null,
            enabled:                    1,
            // Each member runs what the group did.
            run:                        copyRun(source.run),
        }));
        setEditSources(editSources.flatMap((s, i) => i === index ? individuals : [s]));
        setSourceForm(null);
        setClosingSourceIndex(null);
        resetPickers();
    }

    // Representative service icon per group, read from the synthetic group
    // device (is_group) that DEVICE_GET_ALL emits alongside real devices.
    const groupImageByCid = new Map(
        (devices || [])
            .filter(d => d.is_group)
            .map(d => [d.device_cid, serviceImageKey(d.services?.[0])])
    );

    const sourceOptions = [
        ...(groups || []).map(g => ({
            is_group:          true,
            cluster_group_cid: g.cluster_group_cid,
            name:              g.name,
            image_key:         groupImageByCid.get(g.cluster_group_cid) ?? null,
        })),
        ...watchServices,
    ].sort(byDeviceName).map(deviceOrGroupOption);

    // ★ EACH is ONE device (shared/cid.js subjectsOf; the server refuses the
    // rest). The OTHER Whens fix it — the one open in the form doesn't count,
    // so a lone When can still move. The picker then offers only that device's
    // services, and nothing at all when there is only one.
    const lockedSubject = (() => {
        if (sharedRun || !sourceForm) return null;
        const others = editSources.filter((_, i) => !(sourceForm.mode === 'edit' && i === sourceForm.index));
        return [...subjectsOf(others)][0] ?? null;
    })();
    const pickerOptions = lockedSubject
        ? sourceOptions.filter(o => subjectCidOf(o.value) === lockedSubject) : sourceOptions;
    const subjectFixed  = !!lockedSubject && pickerOptions.length <= 1;
    // Into EACH only while the Whens are about one device.
    const eachBlocked   = sourceLogic !== 'each' && subjectsOf(editSources).size > 1;

    async function onSourceChange(value) {
        if (!value) return;
        if (!sharedRun && sourceForm?.mode === 'add') setBulkAutoOpen(true);
        const group = (groups || []).find(g => g.cluster_group_cid === value);
        if (group) {
            setPickerNodeCid('');
            setPickerEpCid('');
            setEndpointAttrs([]);
            setPickerAttrCid('');
            setPickerValue('');
            setPickerOperator('eq');
            setPickerNumericValue('');
            setPickerNumericValueHi('');
            setPickerGroupCid(value);
            await loadGroupAttrs(value);
        } else {
            setPickerGroupCid('');
            setGroupAttrs([]);
            await onServiceSelect(value);   // value is the endpoint_cid of the chosen service
        }
    }

    const groupAttrSeenCids = new Set();
    const groupAttrOptions = groupAttrs
        .filter(a => { if (groupAttrSeenCids.has(a.attribute_cid)) return false; groupAttrSeenCids.add(a.attribute_cid); return true; })
        .map(a => ({
            value: a.attribute_cid,
            label: a.cluster_name ? `${formatPascalCase(a.cluster_name)} — ${formatPascalCase(a.attribute_name)}` : formatPascalCase(a.attribute_name),
        }));
    const groupValueOptions = groupAttrs
        .filter(a => a.attribute_cid === pickerAttrCid)
        .map(a => ({ value: a.internal_value, label: a.display_name || a.internal_value }));
    const selectedGroupAttrCategory = groupAttrs.find(a => a.attribute_cid === pickerAttrCid)?.value_category ?? 'discrete';

    // ── Choose several ───────────────────────────────────────────────────────
    // Every condition the chosen service (or group) can be watched for that
    // needs nothing more than a pick: each value of a discrete attribute, and
    // each value of an event that has ONE field (a fob's Initial Press × button),
    // or the event itself when it has none. Each tick becomes its own When, so a
    // fob's eight presses or a switch's On and Off are one sheet instead of
    // eight trips through the form. Numeric attributes need a threshold and an
    // event with several fields would need every combination, so those stay in
    // the form. What the watch already has is left out.
    const bulkOptions = (() => {
        if (sourceForm?.mode !== 'add') return [];
        const have  = new Set(editSources.map(existingBulkKey).filter(Boolean));
        const out   = [];   // { header } | { value, label, make }
        const attrs = sourceType === 'group' ? groupAttrs : endpointAttrs;
        const byAttr = new Map();
        for (const a of attrs) {
            if ((a.value_category ?? 'discrete') !== 'discrete' || a.internal_value == null) continue;
            if (!byAttr.has(a.attribute_cid)) byAttr.set(a.attribute_cid, []);
            byAttr.get(a.attribute_cid).push(a);
        }
        for (const [attribute_cid, rows] of byAttr) {
            const picks = rows.filter(a => !have.has(bulkAttrKey(attribute_cid, a.internal_value)));
            if (picks.length === 0) continue;
            const first = rows[0];
            out.push({ header: true, label: first.cluster_name
                ? `${formatPascalCase(first.cluster_name)} — ${formatPascalCase(first.attribute_name)}`
                : formatPascalCase(first.attribute_name) });
            for (const a of picks) {
                out.push({
                    value: bulkAttrKey(attribute_cid, a.internal_value),
                    label: a.display_name || a.internal_value,
                    make:  () => ({
                        target_cid: attribute_cid, target_type: sourceType,
                        internal_value: a.internal_value, comparison_operator: 'eq', threshold_value: null,
                        display_value: a.display_name || a.internal_value,
                    }),
                });
            }
        }
        for (const e of (sourceType === 'group' ? [] : endpointEvents)) {
            if (e.fields.length > 1) continue;
            const field  = e.fields[0] ?? null;
            const values = field ? field.values : [null];
            const picks  = values.filter(v => !have.has(bulkEventKey(e.event_cid, v)));
            if (picks.length === 0) continue;
            const eventLabel = `${formatPascalCase(e.cluster_name)} — ${formatPascalCase(e.event_name)}`;
            if (field) out.push({ header: true, label: eventLabel });
            for (const v of picks) {
                out.push({
                    value: bulkEventKey(e.event_cid, v),
                    label: v == null ? eventLabel : formatPascalCase(v),
                    make:  () => ({
                        target_cid: e.event_cid, target_type: 'event',
                        internal_value: e.event_name, comparison_operator: 'eq', threshold_value: null,
                        display_value: formatPascalCase(e.event_name),
                        fields: v == null ? [] : [{ field_id: field.field_id, values: [v] }],
                    }),
                });
            }
        }
        return out;
    })();

    function openBulkSheet() {
        setPendingBulk([]);
        setBulkSheetOpen(true);
    }

    // ★ Adding under EACH, the form is ONLY the device picker: the pick opens
    // the sheet above, and each ticked When gets its Run on its own row. A
    // threshold or a hold is set by editing a When afterwards. The single form
    // (attribute, value, hold, Run) comes back only when the device offers
    // nothing the sheet can list (numeric-only) — otherwise a dead end.
    const pickedSubject  = sourceType === 'group' ? !!pickerGroupCid : !!pickerEpCid;
    const subjectLoading = sourceType === 'group' ? groupAttrsLoading : attrsLoading;
    const bulkOnlyForm   = !sharedRun && sourceForm?.mode === 'add'
        && !(pickedSubject && !subjectLoading && bulkOptions.length === 0);

    useEffect(() => {
        if (!bulkAutoOpen || !pickedSubject || subjectLoading) return;
        setBulkAutoOpen(false);
        if (bulkOptions.length > 0) openBulkSheet();
    }, [bulkAutoOpen, pickedSubject, subjectLoading, bulkOptions.length]);

    // Done: one new When per tick, in the sheet's order, each firing the
    // moment it happens. Under ANY each starts with nothing to run — the point
    // is that each gets its own; under ALL each joins the shared Run.
    function commitBulkSheet() {
        const picked = bulkOptions.filter(o => !o.header && pendingBulk.includes(o.value));
        setBulkSheetOpen(false);
        if (picked.length === 0) return;
        setEditSources(prev => [...prev, ...picked.map(o => ({
            ...o.make(),
            fire_mode: 'change', hold_duration_seconds: null,
            recurring_interval_minutes: null, max_repeats: null,
            enabled: 1, _key: nextSourceKey(), run: newSourceRun(prev),
        }))]);
        setSourceForm(null);
        setClosingSourceIndex(null);
        resetPickers();
    }

    // ── Drag reorder ─────────────────────────────────────────────────────────
    const { onPointerDown: onSourceDragDown, onPointerMove: onSourceDragMove, onPointerUp: onSourceDragUp, onPointerCancel: onSourceDragCancel, getRowStyle: getSourceRowStyle } = useDragReorder(
        'source-row',
        (from, to) => {
            const arr = [...editSources];
            const [item] = arr.splice(from, 1);
            arr.splice(to, 0, item);
            setEditSources(arr);
        }
    );

    // ⚠ A Do MUST BE NAMED BY HAND, because nothing else will name it now. Its
    // Auto toggle is gone (the server derived it to the word "Schedule", which
    // is the tab it already sits under), and a blank name still reads as auto to
    // the server — so leaving Save open on an empty one would hand the naming
    // straight back to the deriver the toggle was removed to escape. A condition
    // watch keeps its toggle and so keeps its blank.
    const canSave = !saving && (!isScheduleDo || nameValue.trim() !== '');

    const canSaveSource = (() => {
        if (!pickerAttrCid) return false;
        if (selectedEvent) return true;
        // A hold source needs a real duration.
        if (pickerFireMode === 'hold' && !(Math.floor(pickerHoldDuration) >= 1)) return false;
        const activeAttrs = sourceType === 'group' ? groupAttrs : endpointAttrs;
        const category = activeAttrs.find(a => a.attribute_cid === pickerAttrCid)?.value_category ?? selectedAttrCategory;
        if (category === 'numeric') {
            if (!pickerOperator || !pickerNumericValue.trim()) return false;
            if (isRangeOperator(pickerOperator) && !pickerNumericValueHi.trim()) return false;
            return true;
        }
        return !!pickerValue;
    })();

    // The chosen value's display text ("Open", "is above 72") — baked into the
    // fire-timing option labels and their picklist. A comparison is already a
    // phrase ("it is above 72"), so it takes its own sentences: "changes to
    // is above 72" is what dropping it into the value's sentence would say.
    const fireValueText = pickerAttrCid ? (buildSourceFromForm().display_value ?? pickerValue ?? '') : '';
    const fireIsComparison = (sourceType === 'group' ? selectedGroupAttrCategory : selectedAttrCategory) === 'numeric';
    const fireText = (fire_mode) =>
        t(`watchedit.fire_${fire_mode}${fireIsComparison ? '_cond' : ''}`, { value: fireValueText });

    // ── Enable / disable ──────────────────────────────────────────────────────
    // Writes through immediately (same command the card slide/menu uses) rather
    // than riding the dirty draft: it is a record-level flag, not editor content,
    // and the server owns the flip. Unsaved drafts have no row to toggle, so the
    // banner/footer controls are gated on `!isNew`. `onSaved` here only upserts
    // App's list state — it does not navigate — so the lists stay in step.
    async function toggleEnabled() {
        if (isNew || !watch.watch_cid) return;
        const result = await send(COMMANDS.WATCH_TOGGLE, { watch_cid: watch.watch_cid }).catch(() => null);
        if (!result) return;
        setEnabled(isEnabled(result.enabled));
        onSaved?.({ ...watch, enabled: result.enabled });
    }

    // ── Save ──────────────────────────────────────────────────────────────────
    async function saveEditor() {
        // Auto-commit a pending condition form so the user doesn't have to tap the
        // inner ✓ first (the device page auto-opens this form for new watches).
        // Do mode has no source form — a leftover open form is ignored.
        let workingSources = editSources;
        if (sourceForm && !isScheduleDo) {
            if (!canSaveSource) {
                setSaveError(t('watchedit.finish_condition'));
                return;
            }
            workingSources = applySourceForm(editSources);
            setEditSources(workingSources);
            setSourceForm(null);
            setClosingSourceIndex(null);
            resetPickers();
        }

        let sources;

        if (isScheduleDo) {
            // The grid owns what a complete row is; the page owns the wording.
            const problem = scheduleDoRowsError(scheduleDoRows);
            if (problem) { setSaveError(t(problem)); return; }
            sources = scheduleDoRowsToSources(scheduleDoRows);
        } else {
            // Condition watch — device sources, each with its own fire_mode/hold
            // and its own Run. Under ALL every source carries the first one's,
            // so the stored copies cannot drift apart whatever path edited them.
            const shared = sharedRun ? (workingSources[0]?.run ?? []) : null;
            sources = workingSources.map(s => ({
                target_cid:                 s.target_cid,
                target_type:                s.target_type ?? 'cluster',
                internal_value:             s.internal_value,
                comparison_operator:        s.comparison_operator ?? 'eq',
                threshold_value:            s.threshold_value ?? null,
                // Present ONLY for an event source, and then always — its
                // presence is what tells the server this client can state
                // conditions, so a source that matches every occurrence is
                // never written by a caller that simply did not know to ask.
                ...(s.target_type === 'event' ? { fields: s.fields ?? [] } : {}),
                fire_mode:                  s.fire_mode === 'hold' ? 'hold' : 'change',
                hold_duration_seconds:      s.fire_mode === 'hold' ? (s.hold_duration_seconds ?? 0) : null,
                recurring_interval_minutes: s.fire_mode === 'hold' ? (s.recurring_interval_minutes ?? null) : null,
                max_repeats:                s.fire_mode === 'hold' ? (s.max_repeats ?? null) : null,
                enabled:                    enabledFlag(s.enabled),
                actions:                    actionsFromLinked(shared ?? s.run),
            }));
        }

        // Name and description go up exactly as shown. A blank field, or one
        // the Auto toggle has marked, hands the wording to the server, which derives it
        // from the sources and modes just saved — which is what lets an auto name
        // stay current when a group, mode or routine it quotes is renamed
        // elsewhere. See shared/Utils.js (AUTO_NAME_PREFIX) and AutoName.js.
        const name        = nameValue.trim();
        const description = descriptionValue.trim();

        setSaveError(null);
        setSaving(true);
        try {
            let cid = watch.watch_cid;
            if (cid) {
                await send(COMMANDS.WATCH_UPDATE, {
                    watch_cid:  cid,
                    name, description,
                    enabled:      enabledFlag(enabled),
                    source_logic: sourceLogic,
                    mode_cids:    selectedModes,
                    schedule_allow_cids: selectedScheduleAllows,
                    sources,
                });
            } else {
                const result = await send(COMMANDS.WATCH_CREATE, {
                    name, description,
                    source_logic: sourceLogic,
                    mode_cids:    selectedModes,
                    schedule_allow_cids: selectedScheduleAllows,
                    sources,
                });
                cid = result.watch_cid;
            }
            // Hand off the canonical server projection (sources + run +
            // routine_cids, exactly what WATCH_GET_ALL yields) rather than a
            // hand-built partial — otherwise the upserted watch is missing the
            // routine links the device "Control" reverse lens matches on, and it
            // stays invisible until a full refresh. Fall back to a minimal object
            // only if the refetch fails.
            const fresh = await send(COMMANDS.WATCH_GET, { watch_cid: cid }).catch(() => null);
            onSaved?.(fresh?.watch ?? {
                ...watch,
                watch_cid:  cid,
                name, description,
                source_logic: sourceLogic,
                sources,
                enabled:      enabledFlag(enabled),
                is_dangling:  watch.is_dangling ?? 0,
            });
            if (navGuardRef) navGuardRef.current = null;   // saved — bypass the dirty guard
            onClose();
        } catch (err) {
            setSaveError(err.message || t('common.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    // ── Unsaved-changes guard ─────────────────────────────────────────────────
    const currentSig = sigOf({
        name: nameValue, description: descriptionValue, mode: editorMode, sources: editSources, sourceLogic,
        modes: selectedModes, scheduleAllows: selectedScheduleAllows,
        scheduleDoRows,
    });
    // Also dirty when a source form is open with committable content — on the
    // device page a new watch auto-opens a seeded form that saveEditor commits,
    // so Save must enable before the user taps the inner ✓.
    const isDirty = open && loaded && (currentSig !== loadedSig.current || (!!sourceForm && canSaveSource));

    // When the guard blocks an attempted navigation it stashes how to complete it
    // here, so confirming discard performs the SAME move the user made — a plain
    // back-pop, or a full "go Home" — instead of always popping one level.

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'watchedit.discard_body',
    });


    // ── Source form renderer ─────────────────────────────────────────────────
    function renderSourceForm() {
        const isNewSource = sourceForm?.mode === 'add';
        const needsHi     = isRangeOperator(pickerOperator);
        const opLabel     = pickerOperator ? comparisonWords(t)(pickerOperator) : t('watchedit.select_condition');

        // The fire-timing picker only appears once a value is chosen (so the
        // option text "…changes to {value}" is complete).
        const activeCat = sourceType === 'group' ? selectedGroupAttrCategory : selectedAttrCategory;
        const condValueChosen = activeCat === 'numeric'
            ? (!!pickerNumericValue && (!isRangeOperator(pickerOperator) || !!pickerNumericValueHi))
            : !!pickerValue;

        return (
            <div className="editor-form">
                <h4 className="mb-sm">{isNewSource ? t('watchedit.add_condition') : t('watchedit.edit_condition')}</h4>

                {/* The device is always editable. Entering from a device page just
                    pre-fills the first condition (see openAddSourceForm); a watch
                    can mix conditions across devices. */}
                <div className="field">
                    <label className="dim">{t('common.device_or_group')}</label>
                    <button className="sheet-trigger" disabled={subjectFixed} onClick={() => setDeviceSheetOpen(true)}>
                        {sourceType === 'group'
                            ? <ServiceOptionLabel image_key={groupImageByCid.get(pickerGroupCid)} isGroup
                                label={groups.find(g => g.cluster_group_cid === pickerGroupCid)?.name ?? pickerGroupCid} />
                            : (pickerEpCid || pickerNodeCid)
                                ? (() => {
                                    // Selected service: full location path via the shared
                                    // resolver so the closed watch matches the open picklist
                                    // (the compact When rows keep the minimal suffix); icon from
                                    // the flat service entry.
                                    const svc = watchServices.find(x => x.endpoint_cid === pickerEpCid);
                                    return <ServiceOptionLabel image_key={svc?.image_key}
                                        label={pickerEpCid ? fromCid(pickerEpCid, { fullPath: true }).qualified : pickerNodeCid} />;
                                })()
                                : <span className="sheet-trigger-placeholder">{t('common.select_device_group')}</span>}
                        {!subjectFixed && <span className="sheet-trigger-arrow">▾</span>}
                    </button>
                </div>

                {/* Several Whens at once from what this service can report —
                    a fob's presses, a switch's On and Off. Only while ADDING:
                    an edit is about one When. */}
                {!sharedRun && isNewSource && bulkOptions.length > 0 && (
                    <button className="btn font-md text-accent mb-sm" onClick={openBulkSheet}>
                        {t('watchedit.choose_several')}</button>
                )}

                {!bulkOnlyForm && sourceType === 'group' && (
                    <>
                        {groupAttrsLoading && <span className="status-loading">{t('common.loading')}</span>}

                        {pickerGroupCid && !groupAttrsLoading && groupAttrOptions.length > 1 && (
                            <div className="field">
                                <label className="dim">{t('watchedit.attribute')}</label>
                                <button className="sheet-trigger" onClick={() => setAttrSheetOpen(true)}>
                                    {pickerAttrCid
                                        ? <span>{attrFieldLabel(groupAttrOptions)}</span>
                                        : <span className="sheet-trigger-placeholder">{t('watchedit.select_attribute')}</span>}
                                    <span className="sheet-trigger-arrow">▾</span>
                                </button>
                            </div>
                        )}

                        {pickerAttrCid && selectedGroupAttrCategory === 'discrete' && groupValueOptions.length > 0 && (
                            <div className="field">
                                <label className="dim">{t('common.value')}</label>
                                <button className="sheet-trigger" onClick={() => setValueSheetOpen(true)}>
                                    {pickerValue
                                        ? <span>{groupValueOptions.find(o => o.value === pickerValue)?.label ?? pickerValue}</span>
                                        : <span className="sheet-trigger-placeholder">{t('common.select_value')}</span>}
                                    <span className="sheet-trigger-arrow">▾</span>
                                </button>
                            </div>
                        )}

                        {pickerAttrCid && selectedGroupAttrCategory === 'numeric' && (
                            <>
                                <div className="field">
                                    <label className="dim">{t('watchedit.condition')}</label>
                                    <button className="sheet-trigger" onClick={() => setOperatorSheetOpen(true)}>
                                        <span className={pickerOperator ? undefined : 'sheet-trigger-placeholder'}>{opLabel}</span>
                                        <span className="sheet-trigger-arrow">▾</span>
                                    </button>
                                </div>
                                {pickerOperator && (
                                    <div className="field">
                                        <label className="dim">{needsHi ? t('watchedit.from') : t('common.value')}</label>
                                        <input type="number" className="name-edit" value={pickerNumericValue}
                                            onChange={e => setPickerNumericValue(e.target.value)} placeholder={t('watchedit.enter_value')} />
                                    </div>
                                )}
                                {pickerOperator && needsHi && (
                                    <div className="field">
                                        <label className="dim">{t('watchedit.to')}</label>
                                        <input type="number" className="name-edit" value={pickerNumericValueHi}
                                            onChange={e => setPickerNumericValueHi(e.target.value)} placeholder={t('watchedit.enter_upper')} />
                                    </div>
                                )}
                            </>
                        )}
                    </>
                )}

                {!bulkOnlyForm && sourceType === 'cluster' && pickerNodeCid && (
                    <>
                    {attrsLoading && <span className="status-loading">{t('watchedit.loading_attrs')}</span>}

                    {pickerEpCid && !attrsLoading && (attrOptions.length + eventOptions.length) > 1 && (
                        <div className="field">
                            <label className="dim">{t('watchedit.attribute')}</label>
                            <button className="sheet-trigger" onClick={() => setAttrSheetOpen(true)}>
                                {pickerAttrCid
                                    ? <span>{attrFieldLabel(attrOptions)}</span>
                                    : <span className="sheet-trigger-placeholder">— Select Attribute —</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                    )}

                    {/* An EVENT's conditions: one row per payload field. Values
                        chosen within a row are alternatives (any of these), and
                        the rows are ANDed — "Unlock, by keypad or fingerprint".
                        A field left empty asks nothing of that field. */}
                    {selectedEvent && selectedEvent.fields.map(f => (
                        <div className="field" key={f.field_id}>
                            <label className="dim">{formatPascalCase(f.name)}</label>
                            <button className="sheet-trigger" onClick={() => setFieldSheetId(f.field_id)}>
                                {(pickerFields[f.field_id] ?? []).length > 0
                                    ? <span>{(pickerFields[f.field_id] ?? []).map(v => formatPascalCase(v)).join(', ')}</span>
                                    : <span className="sheet-trigger-placeholder">{t('watchedit.any_value')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                    ))}

                    {pickerAttrCid && !selectedEvent && selectedAttrCategory === 'discrete' && valueOptions.length > 0 && (
                        <div className="field">
                            <label className="dim">{t('common.value')}</label>
                            <button className="sheet-trigger" onClick={() => setValueSheetOpen(true)}>
                                {pickerValue
                                    ? <span>{valueOptions.find(o => o.value === pickerValue)?.label ?? pickerValue}</span>
                                    : <span className="sheet-trigger-placeholder">{t('common.select_value')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                    )}

                    {pickerAttrCid && !selectedEvent && selectedAttrCategory === 'numeric' && (
                        <>
                            <div className="field">
                                <label className="dim">{t('watchedit.condition')}</label>
                                <button className="sheet-trigger" onClick={() => setOperatorSheetOpen(true)}>
                                    <span className={pickerOperator ? undefined : 'sheet-trigger-placeholder'}>{opLabel}</span>
                                    <span className="sheet-trigger-arrow">▾</span>
                                </button>
                            </div>
                            {pickerOperator && (
                                <div className="field">
                                    <label className="dim">{needsHi ? t('watchedit.from') : t('common.value')}</label>
                                    <input type="number" className="name-edit" value={pickerNumericValue}
                                        onChange={e => setPickerNumericValue(e.target.value)} placeholder={t('watchedit.enter_value')} />
                                </div>
                            )}
                            {pickerOperator && needsHi && (
                                <div className="field">
                                    <label className="dim">{t('watchedit.to')}</label>
                                    <input type="number" className="name-edit" value={pickerNumericValueHi}
                                        onChange={e => setPickerNumericValueHi(e.target.value)} placeholder={t('watchedit.enter_upper')} />
                                </div>
                            )}
                        </>
                    )}
                    </>
                )}

                {/* Per-source fire mode: fires the moment it changes, or after it
                    has stayed this way for a duration (hold). */}
                {!bulkOnlyForm && pickerAttrCid && !selectedEvent && condValueChosen && (
                    <div className="field">
                        <label className="dim">{t('watchedit.when_happens')}</label>
                        <button className="sheet-trigger" onClick={() => setFireModeSheetOpen(true)}>
                            <span>{fireText(pickerFireMode === 'hold' ? 'hold' : 'change')}</span>
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                        {pickerFireMode === 'hold' && (
                            <>
                                <label className="font-sm dim">{fireIsComparison
                                    ? t('watchedit.stays_cond_for')
                                    : t('watchedit.stays_true_for', { value: fireValueText })}</label>
                                <DurationPicker value={pickerHoldDuration} onChange={setPickerHoldDuration} />
                                <div className="field">
                                    <label className="font-sm dim">{t('watchedit.repeat_every')}</label>
                                    <input className="name-edit" type="number" min="1" step="1"
                                        placeholder={t('watchedit.repeat_placeholder')}
                                        value={pickerHoldInterval} onChange={e => setPickerHoldInterval(e.target.value)} style={{ width: 180 }} />
                                </div>
                                {pickerHoldInterval && (
                                    <div className="field">
                                        <label className="font-sm dim">{t('watchedit.max_fires')}</label>
                                        <input className="name-edit" type="number" min="1" step="1"
                                            placeholder={t('watchedit.unlimited')}
                                            value={pickerHoldMax} onChange={e => setPickerHoldMax(e.target.value)} style={{ width: 180 }} />
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                )}

                {/* This When's own Run. Under ANY/ALL there is one Run for
                    every When, edited once below the list instead — except for
                    the first When, which has to bring it. Never before a device
                    is picked: there is nothing yet for it to answer. */}
                {formOwnsRun && pickedSubject && !bulkOnlyForm && (
                    <RoutineList
                        routines={routines}
                        linked={pickerRun}
                        label={t('watchedit.run_label')}
                        holdable
                        dragKey="source-form-run"
                        onChange={setPickerRun}
                        onOpenItem={onOpenItem}
                        active={active}
                        onCreateRoutine={onCreateRoutine}
                        newRoutineId={newRoutineId}
                        onConsumeNewRoutine={onConsumeNewRoutine}
                        quickActions={quickActions}
                        onQuickAction={ensureQuickRoutine}
                        send={send}
                    />
                )}

                <div className="row-actions form-actions">
                    {sourceForm?.mode === 'edit' && editSources[sourceForm.index]?.target_type === 'group' && (
                        <div className="row mr-auto">
                            <button className="btn font-md text-accent"
                                onClick={() => setDetachIndex(sourceForm.index)}>{t('watchedit.detach_group')}</button>
                            <HelpButton title={t('watchedit.detach_group')}>
                                <HelpBody lead={t('watchedit.detach_help_lead')}>
                                    <HelpItem term={t('watchedit.detach_help_when_term')} desc={t('watchedit.detach_help_when')} />
                                    <HelpItem term={t('watchedit.detach_help_group_term')} desc={t('watchedit.detach_help_group')} />
                                    <HelpItem term={t('watchedit.detach_help_later_term')} desc={t('watchedit.detach_help_later')} />
                                </HelpBody>
                            </HelpButton>
                        </div>
                    )}
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={cancelSourceForm}><CancelIcon /></button>
                    {!bulkOnlyForm && (
                        <button className="btn btn-icon" title={t('common.save')} onClick={saveSourceForm} disabled={!canSaveSource}><SaveIcon /></button>
                    )}
                </div>
            </div>
        );
    }

    // ── Render ────────────────────────────────────────────────────────────────
    // Closed: render nothing. All hooks above run every render, so this guard is
    // safe and keeps the editor JSX from evaluating while the page is shut.
    if (!open) return null;

    return (
        <Page open={open}
            title={isScheduleDo
                ? (isNew ? t('scheddo.title_new') : t('scheddo.title_edit'))
                : (isNew ? t('watchedit.title_new') : t('watchedit.title_edit'))}
            severity={sevLevel}
            onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={saveEditor} disabled={!canSave || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <ModalConfirm
                open={!!detachPending}
                danger={false}
                title={t('watchedit.detach_group')}
                confirmLabel={t('watchedit.detach_confirm')}
                body={detachPending && (
                    <>
                        <p>{t('watchedit.detach_confirm_body', {
                            group: detachPending.group?.name ?? '?',
                            count: detachPending.members.length,
                        })}</p>
                        <ul>
                            {detachPending.members.map(cluster_cid => {
                                const { label, location } = fromCid(cluster_cid);
                                return <li key={cluster_cid}>{qualifyLabel(label, location)}</li>;
                            })}
                        </ul>
                        <p className="dim">{t('watchedit.detach_confirm_later')}</p>
                    </>
                )}
                onConfirm={() => { detachSource(detachIndex); setDetachIndex(null); }}
                onCancel={() => setDetachIndex(null)}
            />
            <main className="card-grid">
                <div className="editor-content">

                    {/* Disabled state — indicator + the Enable control, above
                        everything else so it can't be missed. */}
                    <DisabledBanner
                        disabled={!isNew && !enabled}
                        message={t(isScheduleDo ? 'disabled.schedule' : 'disabled.watch')}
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

                    {/* Name + description. The Auto toggle hands a field to the
                        server or takes it back; shared with the routine editor,
                        which rendered an identical copy of this block.

                        ★ A Do's NAME IS ITS OWN — the toggle is withheld there,
                        because the derived name was the word "Schedule" on a card
                        already filed under Do. The description still derives: it
                        says the times and the modes, which is the half worth
                        writing for you. What KIND of record this is is said by
                        the page title, not beside the name. */}
                    <AutoNameFields
                        name={nameValue}               onNameChange={onNameChange}
                        description={descriptionValue} onDescriptionChange={onDescChange}
                        autoName={!isScheduleDo}
                    />

                    {/* ── Do grid (schedule watch): Time → Run rows ── */}
                    {isScheduleDo && (
                        <ScheduleDoGrid
                            rows={scheduleDoRows}
                            onChange={setScheduleDoRows}
                            active={active}
                            holidayNames={holidayNames}
                            routines={gridRoutines}
                            onCreateRoutine={onCreateRoutine}
                            onOpenItem={onOpenItem}
                            newRoutineId={newRoutineId}
                            onConsumeNewRoutine={onConsumeNewRoutine}
                            quickActions={quickActions}
                            onQuickAction={ensureQuickRoutine}
                            send={send}
                        />
                    )}

                    {/* ── When: condition source list (device-driven watch) ── */}
                    {!isScheduleDo && (
                    <div className="separator-line">
                        {/* The watch's kind, first — it decides the layout
                            below. Locked while a When is open in its form, and
                            out of EACH while the pairs run different things.
                            The ⓘ sits beside the tabs it explains. */}
                        <div className="row">
                            <div className="tab-bar" role="tablist">
                                {logicTabs.map(logic => (
                                    <button key={logic} role="tab" aria-selected={sourceLogic === logic}
                                        className={`tab ${sourceLogic === logic ? 'tab-active' : ''}`}
                                        disabled={!!sourceForm || (logic !== 'each' && leaveEachLocked) || (logic === 'each' && eachBlocked)}
                                        onClick={() => chooseSourceLogic(logic)}>
                                        {t(`watchedit.logic_${logic}`)}
                                    </button>
                                ))}
                            </div>
                            <HelpButton title={t('help.watch_logic.title')}>
                                <HelpBody lead={t('help.watch_logic.lead')}>
                                    {logicTabs.map(logic => (
                                        <HelpItem key={logic} term={t(`watchedit.logic_${logic}`)}
                                            desc={t(`help.watch_logic.${logic}`)} />
                                    ))}
                                </HelpBody>
                            </HelpButton>
                        </div>
                        <p className="font-sm dim mt-xs">
                            {t(leaveEachLocked ? 'watchedit.logic_each_locked' : `watchedit.logic_${sourceLogic}_hint`)}
                        </p>
                        {eachBlocked && offersEach && <p className="font-sm dim">{t('watchedit.logic_each_blocked')}</p>}
                        <div className="section-header">
                            <div className="name font-lg dim">
                                {t('watchedit.when')}
                                {!sourceForm && (
                                    <span className="row-actions ml-sm">
                                        <button className="btn btn-icon btn-icon--small" onClick={openAddSourceForm} title={t('watchedit.add_condition')}><AddIcon/></button>
                                    </span>
                                )}
                            </div>
                        </div>

                        {editSources.length === 0 && !sourceForm && (
                            <p className="detail-empty">{t('watchedit.no_conditions')}</p>
                        )}

                        {editSources.map((source, index) => {
                            const isEditing  = sourceForm?.mode === 'edit' && sourceForm.index === index;
                            const isClosingS = closingSourceIndex === index;
                            const drawerOpen = isEditing && !isClosingS;
                            const showForm   = isEditing || isClosingS;
                            // A source is broken when it references one of the nodes
                            // behind this watch's impairment — mirrors how the routine
                            // editor flags a broken action.
                            const srcBroken  = !!source.target_cid
                                && brokenSourceNodes.has(nodeCidOf(source.target_cid));

                            return (
                                <div key={source._key ?? index}>
                                    <div data-source-row={index} style={{ ...getSourceRowStyle(index), ...(srcBroken ? { background: 'var(--attention-wash)', borderRadius: 'var(--radius-sm)' } : {}) }}>
                                        <SwipeRow className="item-row"
                                            disabled={!!sourceForm}
                                            onDelete={() => deleteSource(source._key)}
                                            onDisable={isEnabled(source.enabled) ? () => setSourceEnabled(index, false) : undefined}
                                            onEnable={!isEnabled(source.enabled) ? () => setSourceEnabled(index, true)  : undefined}
                                            open={!isEnabled(source.enabled)}>
                                            <div className="item-header">
                                                <span className="font-md row-inline gap-sm flex-1 pointer"
                                                    onClick={() => {
                                                        if (isEditing) { cancelSourceForm(); }
                                                        else if (!sourceForm) { setClosingSourceIndex(null); openEditSourceForm(index); }
                                                    }}>{index + 1}: {sourceIcon(source)}{sourceSummary(source)}{source.fire_mode === 'hold' ? ` ${t('watchedit.stays_badge', { dur: formatDurationHMS(Math.floor(source.hold_duration_seconds || 0)) })}` : ''}</span>
                                                <div className="row-actions">
                                                    {editSources.length > 1 && !sourceForm && (
                                                        <span className="btn btn-icon drag-handle" title={t('common.drag_reorder')}
                                                            onPointerDown={e => onSourceDragDown(e, index)}
                                                            onPointerMove={onSourceDragMove}
                                                            onPointerUp={onSourceDragUp}
                                                            onPointerCancel={onSourceDragCancel}><DragIcon /></span>
                                                    )}
                                                </div>
                                            </div>
                                            {srcBroken && (
                                                <div className="pl-xs">
                                                    <span className="font-sm text-attention">{t('common.broken_missing', { refs: source.target_cid })}</span>
                                                </div>
                                            )}
                                            {/* What this When runs, beneath it — the same
                                                nesting as a Do time-frame. Hidden while its
                                                drawer is open (the form holds the editable
                                                copy) and under ALL, where the one Run sits
                                                below the list. */}
                                            {!sharedRun && !showForm && (
                                                <RunPreview run={source.run} routines={routines} onOpenItem={onOpenItem}
                                                    emptyLabel={t('watchedit.no_run')}
                                                    onExpand={() => { if (!sourceForm) { setClosingSourceIndex(null); openEditSourceForm(index); } }} />
                                            )}
                                        </SwipeRow>
                                    </div>
                                    <div className={`drawer--inline${drawerOpen ? ' open' : ''}`}
                                        onTransitionEnd={() => { if (isClosingS) { setSourceForm(null); setClosingSourceIndex(null); } }}>
                                        <div className="drawer-body">
                                            {showForm && renderSourceForm()}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}

                        {sourceForm?.mode === 'add' && (
                            <div className="drawer--inline open">
                                <div className="drawer-body">{renderSourceForm()}</div>
                            </div>
                        )}
                    </div>
                    )}

                    {/* Hold is now a per-source refinement inside the condition
                        form; there is no watch-level hold section. */}

                    {/* ── Run, under ALL: one list for the whole set of Whens,
                        stored on every source. Under ANY each When holds its
                        own (in its row), and a Do row carries its own too. ── */}
                    {!isScheduleDo && sharedRun && editSources.length > 0 && (
                        <RoutineList
                            routines={routines}
                            linked={editSources[0].run}
                            label={t('watchedit.run_label')}
                            holdable
                            onChange={setSharedRunList}
                            onOpenItem={onOpenItem}
                            active={active}
                            onCreateRoutine={onCreateRoutine}
                            newRoutineId={newRoutineId}
                            onConsumeNewRoutine={onConsumeNewRoutine}
                            quickActions={quickActions}
                            onQuickAction={ensureQuickRoutine}
                            send={send}
                        />
                    )}

                    {/* ── Mode modifier ── (shown even with no modes yet so the
                        picker can create the first one) */}
                    {((modes || []).length > 0 || onCreateMode) && (
                        <div className="separator-line">
                            <div className="section-header">
                                <div className="name font-lg dim">
                                    {t('watchedit.only_when_mode')}
                                    <button className="btn btn-icon btn-icon--small" title={t('common.add')}
                                        onClick={openModeSheet}><AddIcon/></button>
                                </div>
                            </div>
                            {selectedModes.length === 0 && (
                                <p className="detail-empty">{t('watchedit.any_mode')}</p>
                            )}
                            {/* Every row parked = no mode constrains this watch, so it
                                fires in all of them. Said in words here because the rows
                                are still on screen and would otherwise read as a live
                                restriction. */}
                            {selectedModes.length > 0 && selectedModes.every(m => !isEnabled(m.enabled)) && (
                                <p className="detail-empty">{t('watchedit.all_modes_held')}</p>
                            )}
                            {selectedModes.map(({ cid, enabled: modeOn }) => {
                                const mode = modes.find(m => m.mode_cid === cid);
                                return (
                                <div key={cid}>
                                    <SwipeRow className="item-row item-row--compact"
                                        onDelete={() => toggleMode(cid)}
                                        undoLabel="common.removing"
                                        onDisable={modeOn !== 0 ? () => setModeEnabled(cid, false) : undefined}
                                        onEnable={modeOn === 0 ? () => setModeEnabled(cid, true)  : undefined}
                                        open={modeOn === 0}>
                                        <div className="item-header">
                                            {/* The name opens the mode's own editor — the same
                                                stance as a Run row opening its routine. A mode
                                                resolved by cid alone (deleted) has nothing to
                                                open, so it stays inert. */}
                                            <span className={`font-md row-inline gap-sm${mode && onOpenMode ? ' pointer' : ''}`}
                                                onClick={mode && onOpenMode ? () => onOpenMode(mode) : undefined}>
                                                <ModeGlyph mode={mode} />{mode?.name ?? cid}
                                            </span>
                                        </div>
                                    </SwipeRow>
                                </div>
                                );
                            })}
                        </div>
                    )}

                    {/* ── Schedule modifier — gate firing to a reusable Schedule.
                        Hidden in Do mode: a Do schedule already fires on its own
                        moments, so an "only during" window would be confusing. ── */}
                    {!isScheduleDo && (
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

                    {saveError && <p className="status-error">{saveError}</p>}

                    {!isNew && (
                        <EditorFooter
                            send={send}
                            onError={showToast}
                            command={COMMANDS.WATCH_DELETE}
                            idParams={{ watch_cid: watch.watch_cid }}
                            itemName={nameValue || watch.name}
                            title={t(isScheduleDo ? 'schedules.delete_title' : 'watches.delete_title')}
                            enabled={enabled}
                            onDisable={toggleEnabled}
                            renderImpacts={r => (
                                <ImpactList heading={t('watches.routines_wont_fire')}
                                    items={r.routines} keyOf={x => x.routine_cid} />
                            )}
                            navGuardRef={navGuardRef}
                            onDeleted={() => onDeleted?.(watch.watch_cid)}
                        />
                    )}
                </div>
            </main>

            {/* Discard unsaved changes */}
            {dirtyModal}

            {/* Bottom sheets */}
            <BottomSheet open={deviceSheetOpen} title={t('watchedit.sheet_device')} options={pickerOptions}
                value={sourceType === 'group' ? pickerGroupCid : pickerEpCid}
                onSelect={v => onSourceChange(v)} onClose={() => setDeviceSheetOpen(false)} searchable />
            <BottomSheet open={attrSheetOpen} title={t('watchedit.sheet_attr')}
                options={sourceType === 'group' ? groupAttrOptions : [...attrOptions, ...eventOptions]} value={pickerAttrCid}
                onSelect={v => { if (sourceType === 'group') { setPickerAttrCid(v); setAttrSheetOpen(false); } else onAttrChange(v); }}
                onClose={() => setAttrSheetOpen(false)} />
            {/* One field's alternatives. Multi-select because the values in a
                field are an OR-set; dismissing keeps what was ticked, so there
                is nothing to commit separately. */}
            <BottomSheet open={fieldSheetId !== null}
                title={formatPascalCase(selectedEvent?.fields.find(f => f.field_id === fieldSheetId)?.name ?? '')}
                options={(selectedEvent?.fields.find(f => f.field_id === fieldSheetId)?.values ?? [])
                            .map(v => ({ value: v, label: formatPascalCase(v) }))}
                multiSelect values={pickerFields[fieldSheetId] ?? []}
                onSelect={v => setPickerFields(prev => {
                    const cur  = prev[fieldSheetId] ?? [];
                    const next = cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v];
                    return { ...prev, [fieldSheetId]: next };
                })}
                onClose={() => setFieldSheetId(null)} onCancel={() => setFieldSheetId(null)} />
            <BottomSheet open={valueSheetOpen} title={t('watchedit.sheet_value')}
                options={sourceType === 'group' ? groupValueOptions : valueOptions} value={pickerValue}
                onSelect={v => { if (sourceType === 'group') { setPickerValue(v); setValueSheetOpen(false); } else onValueChange(v); }}
                onClose={() => setValueSheetOpen(false)} />
            <BottomSheet open={operatorSheetOpen} title={t('watchedit.condition')}
                options={COMPARISONS.map(({ op }) => ({ value: op, label: comparisonWords(t)(op) }))} value={pickerOperator}
                onSelect={v => { onOperatorChange(v); setOperatorSheetOpen(false); }} onClose={() => setOperatorSheetOpen(false)} />
            <BottomSheet open={fireModeSheetOpen} title={t('watchedit.when_happens')}
                options={[
                    { value: 'change', label: fireText('change') },
                    { value: 'hold',   label: fireText('hold') },
                ]}
                value={pickerFireMode}
                onSelect={v => { setPickerFireMode(v); setFireModeSheetOpen(false); }}
                onClose={() => setFireModeSheetOpen(false)} />
            <BottomSheet open={modeSheetOpen} title={t('watchedit.mode_sheet_title')}
                options={[
                    ...(modes || []).map(m => ({ value: m.mode_cid, label: m.name, icon: <ModeGlyph mode={m} /> })),
                    ...newItemOption(ADD_MODE, t('noun.mode'), !!onCreateMode),
                ]} multiSelect
                values={pendingModeCids} onSelect={handlePickMode}
                onClose={commitModeSheet} onCancel={() => setModeSheetOpen(false)} />
            <BottomSheet open={bulkSheetOpen} title={t('watchedit.choose_several_title')}
                options={bulkOptions} multiSelect values={pendingBulk}
                onSelect={v => setPendingBulk(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
                onClose={commitBulkSheet} onCancel={() => setBulkSheetOpen(false)} />

        </Page>
    );
}
