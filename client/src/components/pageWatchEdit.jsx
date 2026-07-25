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
// changing, with per-source change/hold; 'program' = run on a schedule, shown as
// a Time→Run grid); on edit it is derived from the saved sources' fire_mode.
// Owns: name, source condition(s) with per-source fire mode + hold, the program
// grid, mode modifier, schedule gating modifier, and linked routines/alerts.
//
// Props:
//   open           — whether the page is visible
//   initialWatch — watch summary to edit (with watch_cid), or null for new
//   presetSource   — { node_cid, endpoint_cid } | { cluster_group_cid } to lock
//                    the source device/group (device page); null for the free picker
//   intent         — 'condition' | 'program' creation intent for a NEW watch
//                    (ignored on edit — the saved sources decide the mode)
//   send           — WebSocket send(command, params)
//   devices, endpoints, locations, modes, routines — picker context
//   onSaved(savedWatch) — persist callback; upserts the watch into the parent list
//   onClose()             — dismiss the page (pop the nav stack)
//   navGuardRef    — ref the page populates while dirty so back-navigation prompts
// ============================================================================

import { useState, useRef, useEffect, useMemo } from 'react';
import { COMMANDS, formatDurationHMS, formatPascalCase } from '../../../shared/Shared.js';
import { parseId }         from '../../../shared/cid.js';
import { nodeCidOf, watchFireMode, routinesControlEndpoint, qualifyLabel, findAtomicCommandRoutine } from '../utils/helpers.js';
import { useDragReorder2D }  from '../hooks/useDragReorder2D.js';
import { CancelIcon, SaveIcon, DragIcon, AddIcon, GroupIcon, ModeGlyph } from '../utils/Icons.jsx';
import { deviceOrGroupOption, byDeviceName, ServiceOptionLabel, getWatchIcon } from './_deviceComponents.jsx';
import Page                from './_page.jsx';
import NameInput           from './_nameInput.jsx';
import AutoTextarea        from './_autoTextarea.jsx';
import ModalConfirm        from './_modalConfirm.jsx';
import EditorFooter, { ImpactList } from './_editorFooter.jsx';
import DisabledBanner  from './_disabledBanner.jsx';
import BottomSheet, { newItemOption } from './_bottomSheet.jsx';
import RoutineList         from './_routineList.jsx';
import SwipeRow       from './_swipeRow.jsx';
import DurationPicker      from './_durationPicker.jsx';
import SchedulePicker      from './_schedulePicker.jsx';
import ProgramGrid, { maskToDays, daysToMask } from './_programGrid.jsx';
import { useT }            from '../context/I18nContext.jsx';
import { useLabel }        from '../context/LabelContext.jsx';

// Sentinel option value for the "＋ New mode…" row in the mode picker.
const ADD_MODE = '__add_mode__';

// Serialize a program row for the dirty signature (time + days + run identity).
function rowSig(r) {
    return [JSON.stringify(r.spec ?? null), r.days || 0,
            r.holidays || 'ignore', JSON.stringify(r.special_date ?? null),
            (r.run || []).map(a => [a.kind ?? 'routine', a.kind === 'alert' ? a.alert_id : a.routine_cid])];
}

// Dirty signature — a stable JSON snapshot of every editable field. Captured
// once after the initial load (loadedSig) and recomputed each render; a
// mismatch means the user has unsaved changes (drives the back-navigation guard).
function sigOf({ name, description, mode, sources, sourceLogic, modeCids, scheduleCids, routines, programRows }) {
    return JSON.stringify({
        name:     (name || '').trim(),
        desc:     (description || '').trim(),
        mode,
        sources:  (sources || []).map(s => [s.target_cid, s.internal_value, s.comparison_operator ?? 'eq', s.threshold_value ?? null,
                                             s.fire_mode ?? 'change', s.hold_duration_seconds ?? null, s.recurring_interval_minutes ?? null, s.max_repeats ?? null,
                                             s.enabled === 0 ? 0 : 1]),
        logic:    sourceLogic,
        modes:    [...(modeCids || [])].sort(),
        scheds:   [...(scheduleCids || [])].sort(),
        routines: (routines || []).map(r => [r.kind ?? 'routine', r.kind === 'alert' ? r.alert_id : r.routine_cid, r.enabled === 0 ? 0 : 1]),
        program:  (programRows || []).map(rowSig),
    });
}

// Numeric comparison operators shown in the operator bottom sheet.
const OPERATORS = [
    { value: 'eq',      labelKey: 'watchedit.op_eq' },
    { value: 'gt',      labelKey: 'watchedit.op_gt' },
    { value: 'gte',     labelKey: 'watchedit.op_gte' },
    { value: 'lt',      labelKey: 'watchedit.op_lt' },
    { value: 'lte',     labelKey: 'watchedit.op_lte' },
    { value: 'between', labelKey: 'watchedit.op_between' },
    { value: 'outside', labelKey: 'watchedit.op_outside' },
];
const NEEDS_HI = new Set(['between', 'outside']);

// ── Schedule source ⇄ program row helpers ────────────────────────────────────
function _parseSpec(time_spec) {
    if (time_spec == null) return null;
    if (typeof time_spec === 'object') return time_spec;
    try { return JSON.parse(time_spec); } catch { return null; }
}
// Strip the `days` key (the row tracks it separately as a bitmask) so it can't
// leak back into the TimeSpec passed to TimeSpecField.
// The day-gate fields ride on the row, not on the time spec — strip them so a
// round-trip through the editor can't smuggle a stale copy back into the spec.
function _specOnly(spec) {
    if (!spec) return { type: 'fixed', time: '' };
    const { days, holidays, special_date, ...rest } = spec;
    return rest;
}
function _runItemToLinked(a) {
    return a.kind === 'alert'
        ? { kind: 'alert',   alert_id:    a.action_cid ?? a.alert_id,    name: a.name, execution_order: a.execution_order, enabled: a.enabled }
        : { kind: 'routine', routine_cid: a.action_cid ?? a.routine_cid, name: a.name, execution_order: a.execution_order, enabled: a.enabled };
}
// Build program rows from a watch's schedule sources. A schedule source's own
// per-source run (s.run) wins; a migrated single-source watch with no per-source
// run folds the watch-default run into its one row.
function scheduleSourcesToRows(sources, watchDefaultRun, keyOf) {
    const sched = (sources || []).filter(s => s.fire_mode === 'schedule')
        .slice().sort((a, b) => (a.evaluation_order ?? 0) - (b.evaluation_order ?? 0));
    return sched.map(s => {
        const spec = _parseSpec(s.time_spec);
        const own  = (s.run && s.run.length) ? s.run.map(_runItemToLinked) : null;
        return {
            _key:         keyOf(),
            spec:         _specOnly(spec),
            days:         spec?.days ? daysToMask(spec.days) : 0,
            holidays:     spec?.holidays ?? 'ignore',
            special_date: spec?.special_date?.name
                ? { name: spec.special_date.name, offset_days: spec.special_date.offset_days ?? 0 }
                : null,
            run:          own ?? (sched.length === 1 ? (watchDefaultRun || []) : []),
        };
    });
}

function numericDisplayValue(op, lo, hi) {
    switch (op) {
        case 'eq':      return `= ${lo}`;
        case 'gt':      return `> ${lo}`;
        case 'gte':     return `≥ ${lo}`;
        case 'lt':      return `< ${lo}`;
        case 'lte':     return `≤ ${lo}`;
        case 'between': return `between ${lo} and ${hi}`;
        case 'outside': return `outside ${lo}–${hi}`;
        default:        return `${op} ${lo}`;
    }
}

export default function WatchEditPage({
    open,
    initialWatch = null,
    presetSource = null,
    // Creation intent from the entry point (no in-editor type toggle): 'condition'
    // (watch a device changing — change/hold sources) or 'program' (run on a
    // schedule). On edit the mode is inferred from the saved sources instead.
    intent = 'condition',
    // "Add to existing" entry: open an EXISTING watch with the add-source form
    // pre-seeded to the preset device (fan-out tier 2 — grow the inline set).
    addSource = false,
    // When a program is authored from a device's "Control" lens, the endpoint it
    // controls. The program's run picklist is then filtered to routines that act
    // on this service — the only thing linking the program to the device.
    controlTarget = null,
    send,
    devices = [], endpoints = [], locations = [], modes = [], routines = [], alerts = [],
    onSaved,
    // Add a quick-action-created routine into App's shared list so it is reusable
    // and appears everywhere (the run picker's "Lamp — On" one-tap flow).
    onRoutinesChange,
    onClose,
    onDeleted,
    navGuardRef,
    // RoutineList "＋ New routine / alert…" flow (from App).
    active, onCreateRoutine, onCreateAlert, newRoutineId, newAlertId,
    onConsumeNewRoutine, onConsumeNewAlert,
    // Tapping a linked routine row in the Run list opens its editor.
    onOpenRoutine,
    // Mode picker "＋ New mode…" flow (from App).
    onCreateMode, newModeId, onConsumeNewMode,
    // Schedule modifier picker "＋ New schedule…" flow (from App).
    onCreateSchedule, newScheduleId, onConsumeNewSchedule,
}) {
    const { t } = useT();
    const { fromCid, service: labelService } = useLabel();
    const watch = initialWatch || {};
    const isNew   = !watch.watch_cid;

    // Node the broken cascade blamed (offline device) — used to flag the
    // source(s) that reference it, the way the routine editor flags actions.
    const brokenSourceNode = watch.is_broken === 1 && watch.broken_cid
        ? nodeCidOf(watch.broken_cid) : null;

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
    const [enabled, setEnabled] = useState(watch.enabled !== 0);

    // ── Name / description ─────────────────────────────────────────────────
    // The description is editable; when left blank it falls back to the
    // auto-generated summary (buildDescription) at save time.
    const [nameValue, setNameValue] = useState(watch.name || '');
    const [descriptionValue, setDescriptionValue] = useState(watch.description || '');
    // A watch name/description defaults to a summary derived from its config (the
    // first "When" condition). While a value is still that auto default it FOLLOWS
    // the config: on save it re-derives from the current conditions, so editing the
    // "When" never leaves a stale name behind. Typing a custom value opts out;
    // clearing the field back to blank re-arms auto. The auto/custom state is the
    // persisted auto_derived_* flag (read on load), not a guess from the text.
    const [nameIsAuto, setNameIsAuto] = useState(!watch.name);
    const [descIsAuto, setDescIsAuto] = useState(!watch.description);
    const onNameChange = (v) => { setNameValue(v); setNameIsAuto(v.trim() === ''); };
    const onDescChange = (v) => { setDescriptionValue(v); setDescIsAuto(v.trim() === ''); };

    // ── Source list / keys ───────────────────────────────────────────────────
    const sourceKeyRef = useRef(0);
    const nextSourceKey = () => `sk-${++sourceKeyRef.current}`;
    const autoKeyRef = useRef(0);
    const nextAutoKey = () => `ak-${++autoKeyRef.current}`;

    // The source list is device-only (change/hold); a schedule source is surfaced
    // through the "Fires on" picker, so it's filtered out here.
    const [editSources, setEditSources] = useState(
        () => (watch.sources || []).filter(s => s.fire_mode !== 'schedule').slice().sort((a, b) => (a.evaluation_order ?? 0) - (b.evaluation_order ?? 0)).map(s => ({ ...s, _key: nextSourceKey() }))
    );
    const [sourceForm,             setSourceForm]             = useState(null);
    const [closingSourceIndex,     setClosingSourceIndex]     = useState(null);
    const [pendingSourceDeleteIdx, setPendingSourceDeleteIdx] = useState(null);

    const [sourceLogic,          setSourceLogic]          = useState(watch.source_logic ?? 'or');
    const [sourceLogicSheetOpen, setSourceLogicSheetOpen] = useState(false);

    // ── Editor mode (inferred from context — no in-editor type toggle) ────────
    // 'condition' = watch a device changing (change/hold sources); 'program' =
    // run on a schedule (schedule sources rendered as a Time→Run grid). On a NEW
    // watch the entry-point `intent` decides; on EDIT the saved sources decide.
    const rowKeyRef = useRef(0);
    const nextRowKey = () => `pr-${++rowKeyRef.current}`;

    const [editorMode] = useState(
        () => (watch.sources?.length
            ? (watchFireMode(watch) === 'schedule' ? 'program' : 'condition')
            : (intent === 'program' ? 'program' : 'condition'))
    );
    const isProgram = editorMode === 'program';

    // Program rows (one per schedule source). Seeded from the summary for the
    // pre-load view; the full-detail load effect re-seeds with per-row runs.
    const [programRows, setProgramRows] = useState(() => scheduleSourcesToRows(watch.sources, [], nextRowKey));
    const [holidayNames, setHolidayNames] = useState([]);   // for the program special-date picker

    // Run picklist scoping (ask #3): when a program is authored against a device
    // service (controlTarget), restrict its Run picklist to routines that act on
    // that service — the only thing tying the program to the device. A "show all"
    // escape hatch lifts the filter. No controlTarget ⇒ no filter (all routines).
    const [showAllRuns, setShowAllRuns] = useState(false);
    const _routineMap = useMemo(() => new Map((routines || []).map(r => [r.routine_cid, r])), [routines]);
    const deviceRoutines = useMemo(() => {
        if (!controlTarget) return routines;
        return (routines || []).filter(r =>
            routinesControlEndpoint([r.routine_cid], [controlTarget], _routineMap, groups));
    }, [routines, controlTarget, _routineMap, groups]);
    const gridRoutines = (controlTarget && !showAllRuns) ? deviceRoutines : routines;

    // ── One-tap quick actions for the target service ─────────────────────────
    // A freshly commissioned device has no routine yet, so the Run picklist would
    // offer only "New routine…". Instead we surface the service's own
    // parameterless commands (On / Off / Toggle) as one-tap rows that
    // find-or-create a tiny "Lamp — On" routine on demand and reuse it thereafter.
    // Scoped to an endpoint target (a group uses the intersection API; not wired
    // here). The command catalog already knows what a service can do — no routine
    // has to exist for us to offer its capabilities.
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

    // Parameterless commands that DON'T already have a materialized atomic routine
    // (once created, one shows up as a normal routine row instead — never both).
    const targetQualified = controlTarget ? fromCid(controlTarget)?.qualified ?? '' : '';
    const quickActions = useMemo(() => {
        if (!controlTarget) return [];
        return endpointActions
            .filter(a => a.kind === 'command' && !a.has_args)
            .filter(a => !findAtomicCommandRoutine(routines, a.cluster_cid, a.action_name))
            .map(a => ({
                cluster_cid: a.cluster_cid,
                command:     a.action_name,
                // Name + label share one string, matching the routine editor's
                // auto-derived "Device — Command" form, so what you pick is what
                // it is called.
                name:  `${targetQualified} — ${formatPascalCase(a.action_name)}`,
                label: `${targetQualified} — ${formatPascalCase(a.action_name)}`,
            }));
    }, [endpointActions, routines, controlTarget, targetQualified]);

    // Find-or-create the atomic routine behind a quick action, add it to the
    // shared routine list (so it is reusable and shows everywhere), and return it
    // for the run picker to link. Reuse keeps a service's On/Off in ONE routine.
    async function ensureQuickRoutine(qa) {
        const existing = findAtomicCommandRoutine(routines, qa.cluster_cid, qa.command);
        if (existing) return { routine_cid: existing.routine_cid, name: existing.name };
        const action = { action_type: 'command', target_cid: qa.cluster_cid, command: qa.command, params: null };
        const res = await send(COMMANDS.ROUTINE_CREATE, {
            name: qa.name, auto_derived_name: 1, auto_derived_description: 1, actions: [action],
        });
        if (!res?.routine_cid) return null;
        const routine = {
            routine_cid: res.routine_cid, name: qa.name, enabled: 1,
            auto_derived_name: 1, auto_derived_description: 1,
            actions: [{ ...action, routine_cid: res.routine_cid, execution_order: 1 }],
        };
        onRoutinesChange?.([...routines, routine]);
        return { routine_cid: res.routine_cid, name: qa.name };
    }

    // Per-source fire mode + hold fields live in the source FORM now (a watch can
    // hold several sources independently): 'change' fires on the rising edge,
    // 'hold' fires after the condition has been held for the duration.
    const [pickerFireMode,     setPickerFireMode]     = useState('change');
    const [pickerHoldDuration, setPickerHoldDuration] = useState(0);
    const [pickerHoldInterval, setPickerHoldInterval] = useState('');
    const [pickerHoldMax,      setPickerHoldMax]      = useState('');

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
    const [selectedModeCids, setSelectedModeCids] = useState(
        () => (watch.mode_modifier || []).map(m => m.mode_cid)
    );
    // Buffered picks in the open mode sheet — committed on Done, discarded on
    // Cancel (the Kit member / Run buffered multi-select pattern). Reset each open.
    const [pendingModeCids, setPendingModeCids] = useState([]);
    const [selectedScheduleCids, setSelectedScheduleCids] = useState(() => watch.schedule_cids ?? []);
    const [editRoutines, setEditRoutines] = useState([]);

    // Armed while the user is off creating a new mode in its editor; baseline is
    // the newest mode id at arm time so only a real creation auto-selects.
    const [awaitingMode, setAwaitingMode] = useState(false);
    const modeBaselineRef = useRef(null);

    // ── Saving / sheets ──────────────────────────────────────────────────────
    const [saving,    setSaving]    = useState(false);
    const [saveError, setSaveError] = useState(null);
    const [deviceSheetOpen,   setDeviceSheetOpen]   = useState(false);
    const [attrSheetOpen,     setAttrSheetOpen]     = useState(false);
    const [valueSheetOpen,    setValueSheetOpen]    = useState(false);
    const [operatorSheetOpen, setOperatorSheetOpen] = useState(false);
    const [modeSheetOpen,     setModeSheetOpen]     = useState(false);
    const [fireModeSheetOpen, setFireModeSheetOpen] = useState(false);

    // ── Save-as-group (decision #16) ──────────────────────────────────────────
    // Promote ≥2 individually-listed cluster sources that share one watched
    // attribute+condition into a real reusable Group, then collapse them to a
    // single group source. saveGroupPick holds the chosen subset; the sheet only
    // appears when more than one distinct condition is promotable.
    const [saveGroupPick,  setSaveGroupPick]  = useState(null); // { key, sources }
    const [saveGroupName,  setSaveGroupName]  = useState('');
    const [saveGroupSheet, setSaveGroupSheet] = useState(false);
    const [savingGroup,    setSavingGroup]    = useState(false);
    const [saveGroupError, setSaveGroupError] = useState(null);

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

            // Named dates a program row can anchor to (same list the Allow editor
            // offers). Failure just leaves the picker with "None" — a program can
            // always fall back to weekdays.
            send(COMMANDS.CALENDAR_GET_ALL, {})
                .then(cal => setHolidayNames([...new Set((cal.dates || []).map(d => d.name))]))
                .catch(() => {});

            if (!isNew && watch.watch_cid) {
                try {
                    const result = await send(COMMANDS.WATCH_GET, { watch_cid: watch.watch_cid });
                    const full = result.watch;
                    // Merge linked routines + alerts into one ordered action list.
                    const acts = [
                        ...(full.routines || []).map(r => ({ kind: 'routine', routine_cid: r.routine_cid, name: r.name, execution_order: r.execution_order, enabled: r.enabled })),
                        ...(full.alerts   || []).map(a => ({ kind: 'alert',   alert_id: a.alert_id,       name: a.name, execution_order: a.execution_order, enabled: a.enabled })),
                    ].sort((x, y) => (x.execution_order ?? 0) - (y.execution_order ?? 0)).map(it => ({ ...it, _key: nextAutoKey() }));
                    // The source list holds DEVICE sources (change/hold) each
                    // carrying its own fire_mode + hold params; schedule sources
                    // become program-grid rows instead. editorMode was fixed at
                    // init (inferred from these same sources).
                    const deviceSrcs = (full.sources || []).filter(s => s.fire_mode !== 'schedule');
                    const sortedSources = deviceSrcs.slice().sort((a, b) => (a.evaluation_order ?? 0) - (b.evaluation_order ?? 0)).map(s => ({ ...s, _key: nextSourceKey() }));
                    const modeCids     = (full.mode_modifier || []).map(m => m.mode_cid);
                    const scheduleCids = full.schedule_cids ?? [];
                    const rows         = scheduleSourcesToRows(full.sources, acts, nextRowKey);

                    setNameValue(full.name || '');
                    setDescriptionValue(full.description || '');
                    setEnabled(full.enabled !== 0);
                    // Auto/custom comes straight from the stored flags (default 0 =
                    // custom for rows predating the flag).
                    setNameIsAuto(full.auto_derived_name === 1);
                    setDescIsAuto(full.auto_derived_description === 1);
                    setSelectedModeCids(modeCids);
                    setSelectedScheduleCids(scheduleCids);
                    setEditRoutines(acts);
                    setEditSources(sortedSources);
                    setProgramRows(rows);
                    setSourceLogic(full.source_logic ?? 'or');

                    loadedSig.current = sigOf({
                        name: full.name || '', description: full.description || '',
                        mode: editorMode, sources: sortedSources,
                        sourceLogic: full.source_logic ?? 'or',
                        modeCids, scheduleCids, routines: acts, programRows: rows,
                    });

                    // "Add to existing": jump straight into the add-source form,
                    // seeded to the preset device, so the user only picks attr+value.
                    if (addSource && sourceLocked && editorMode !== 'program') {
                        await openAddSourceForm(true);
                    }
                } catch {}
            } else {
                // New watch — baseline is the empty initial state.
                loadedSig.current = sigOf({
                    name: '', description: '', mode: editorMode, sources: [], sourceLogic,
                    modeCids: [], scheduleCids: [], routines: [], programRows: [],
                });
                if (!isProgram && sourceLocked && (watch.sources || []).length === 0) {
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
    const watchServices = (() => {
        const watchableEpCids = new Set(
            (endpoints || [])
                .filter(ep => ep.has_watch_attrs && ep.status !== 3)
                .map(ep => ep.endpoint_cid)
        );
        const out = [];
        for (const d of (devices || [])) {
            if (d.is_bridge) continue;
            if (d.is_group)  continue; // groups come from the `groups` prop — avoid a duplicate entry
            if (d.is_kit)    continue; // kits are display-only co-locations, never routine sources/targets
            for (const s of (d.services || [])) {
                if (!watchableEpCids.has(s.endpoint_cid)) continue;
                // Picklist rows show the full location path (not the minimal suffix).
                const { label, location } = labelService(s, d, { fullPath: true });
                out.push({ node_cid: d.node_cid, endpoint_cid: s.endpoint_cid, name: label, location, icon_name: s.icon_name ?? null });
            }
        }
        return out;
    })();

    const seenAttrCids = new Set();
    const attrOptions  = endpointAttrs
        .filter(a => { if (seenAttrCids.has(a.attribute_cid)) return false; seenAttrCids.add(a.attribute_cid); return true; })
        .map(a => ({
            value: a.attribute_cid,
            label: a.cluster_name ? `${formatPascalCase(a.cluster_name)} — ${formatPascalCase(a.attribute_name)}` : formatPascalCase(a.attribute_name),
        }));
    const valueOptions = endpointAttrs
        .filter(a => a.attribute_cid === pickerAttrCid)
        .map(a => ({ value: a.internal_value, label: a.display_name || a.internal_value }));
    const selectedAttrCategory = endpointAttrs.find(a => a.attribute_cid === pickerAttrCid)?.value_category ?? 'discrete';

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
        if (!endpoint_cid) { setEndpointAttrs([]); return []; }
        setAttrsLoading(true);
        setEndpointAttrs([]);
        if (!preserve) { setPickerAttrCid(''); setPickerValue(''); }
        try {
            const result = await send(COMMANDS.WATCH_GET_ENDPOINT_ATTRS, { endpoint_cid });
            const rows = result.attrs || [];
            setEndpointAttrs(rows);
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
        if (!NEEDS_HI.has(op)) setPickerNumericValueHi('');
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
        if (sourceLocked && (forceSeed || editSources.length === 0)) await seedPresetSource();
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

        if (source.target_type === 'group') {
            const colon    = source.target_cid.indexOf(':');
            const group_cid = colon >= 0 ? source.target_cid.slice(0, colon) : source.target_cid;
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
        setPickerValue(source.internal_value || '');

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
        const activeAttrs = sourceType === 'group' ? groupAttrs : endpointAttrs;
        const activeAttrCategory = activeAttrs.find(a => a.attribute_cid === target_cid)?.value_category ?? 'discrete';

        if (activeAttrCategory === 'numeric') {
            return {
                target_cid, target_type: sourceType,
                internal_value:      pickerNumericValue,
                comparison_operator: pickerOperator,
                threshold_value:     NEEDS_HI.has(pickerOperator) ? pickerNumericValueHi : null,
                display_value:       numericDisplayValue(pickerOperator, pickerNumericValue, pickerNumericValueHi),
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

    // Apply the open source form's built source to a source list (add or edit).
    function applySourceForm(list) {
        const built = buildSourceFromForm();
        if (sourceForm.mode === 'edit') {
            // Preserve the source's held/enabled state across an edit — `built`
            // deliberately omits `enabled`, so the existing flag on `s` survives.
            return list.map((s, i) => i === sourceForm.index ? { ...s, ...built } : s);
        }
        return [...list, { ...built, enabled: 1, evaluation_order: list.length + 1, _key: nextSourceKey() }];
    }

    function saveSourceForm() {
        if (!canSaveSource) return;
        setEditSources(applySourceForm(editSources));
        setSourceForm(null);
        setClosingSourceIndex(null);
        resetPickers();
    }

    function cancelSourceForm() {
        if (sourceForm?.mode === 'edit') {
            setClosingSourceIndex(sourceForm.index);
        } else {
            setSourceForm(null);
        }
        resetPickers();
    }

    function deleteSource(index) {
        const remaining = editSources.filter((_, i) => i !== index)
            .map((s, i) => ({ ...s, evaluation_order: i + 1 }));
        setEditSources(remaining);
        setPendingSourceDeleteIdx(null);
    }

    // Hold (disable) / resume (enable) a condition — buffered like every other
    // edit; the flag persists on Save and the matcher skips held sources.
    function setSourceEnabled(index, on) {
        setEditSources(prev => prev.map((s, i) => i === index ? { ...s, enabled: on ? 1 : 0 } : s));
    }

    function toggleMode(mode_cid) {
        setSelectedModeCids(prev =>
            prev.includes(mode_cid) ? prev.filter(c => c !== mode_cid) : [...prev, mode_cid]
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

    // Done: commit the buffer to the live selection.
    function commitModeSheet() {
        setSelectedModeCids(pendingModeCids);
        setModeSheetOpen(false);
    }

    // On return from the mode editor, auto-select the new mode if one appeared
    // (id changed vs. arm-time baseline). `modes` is a live prop so its name
    // resolves without a refresh. No sheet reopen.
    useEffect(() => {
        if (!awaitingMode || !active) return;
        if (newModeId != null && newModeId !== modeBaselineRef.current) {
            setSelectedModeCids(prev => prev.includes(newModeId) ? prev : [...prev, newModeId]);
            onConsumeNewMode?.();
        }
        setAwaitingMode(false);
    }, [awaitingMode, active, newModeId]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Summary / option builders ─────────────────────────────────────────────
    // withGroupPrefix=false drops the "Group: " prefix — used for the
    // auto-generated name, where it is just noise.
    function sourceSummary(source, withGroupPrefix = true) {
        if (!source.target_cid) return '?';
        const value = source.display_value ?? source.internal_value ?? '?';
        if (source.target_type === 'group') {
            const colon    = source.target_cid.indexOf(':');
            const group_cid = colon >= 0 ? source.target_cid.slice(0, colon) : source.target_cid;
            const group    = groups.find(g => g.cluster_group_cid === group_cid);
            return `${withGroupPrefix ? t('watchedit.group_prefix') : ''}${group?.name ?? group_cid ?? '?'} → ${value}`;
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
            const colon     = source.target_cid.indexOf(':');
            const group_cid = colon >= 0 ? source.target_cid.slice(0, colon) : source.target_cid;
            return deviceOrGroupOption({ is_group: true, cluster_group_cid: group_cid, name: '',
                icon_name: groupIconByCid.get(group_cid) ?? null }).icon;
        }
        // target_cid is attribute-level — trim to the endpoint to find the service.
        const { endpoint_cid } = parseId(source.target_cid);
        const svc = watchServices.find(s => s.endpoint_cid === endpoint_cid);
        return deviceOrGroupOption({ endpoint_cid, name: '',
            icon_name: svc?.icon_name ?? null }).icon;
    }

    // ── Save-as-group (decision #16, Approach A) ──────────────────────────────
    // A cluster source is promotable with others sharing the same watched
    // attribute AND condition, so collapsing to one group source is lossless:
    // same cluster_id + attribute_id + value/operator/threshold + fire_mode/hold.
    function _conditionKey(s) {
        if ((s.target_type ?? 'cluster') !== 'cluster' || !s.target_cid) return null;
        const { cluster_id, attribute_id, depth } = parseId(s.target_cid);  // …ep.cluster.attr
        if (depth < 6) return null;
        return [cluster_id, attribute_id, s.internal_value ?? '', s.comparison_operator ?? 'eq',
                s.threshold_value ?? '', s.fire_mode ?? 'change', s.hold_duration_seconds ?? '',
                s.recurring_interval_minutes ?? '', s.max_repeats ?? ''].join('|');
    }

    // Map(conditionKey → sources[]) for cluster sources, keeping only keys with
    // ≥2 members. Empty while a source form is open or in program mode.
    function promotableGroups() {
        if (sourceForm || isProgram) return new Map();
        const byKey = new Map();
        for (const s of editSources) {
            const key = _conditionKey(s);
            if (!key) continue;
            if (!byKey.has(key)) byKey.set(key, []);
            byKey.get(key).push(s);
        }
        for (const [k, list] of [...byKey]) if (list.length < 2) byKey.delete(k);
        return byKey;
    }

    // ⋯ gesture: one promotable condition → straight to the name prompt; several
    // → a sheet to choose which condition to promote first.
    function startSaveAsGroup() {
        const g = promotableGroups();
        if (g.size === 0) return;
        if (g.size === 1) {
            const [[key, sources]] = [...g];
            setSaveGroupName('');
            setSaveGroupError(null);
            setSaveGroupPick({ key, sources });
        } else {
            setSaveGroupSheet(true);
        }
    }

    // An existing group whose membership EXACTLY matches the picked subset — if
    // one exists, "Save as group" reuses it instead of creating a duplicate.
    function _existingGroupForPick(pick) {
        if (!pick) return null;
        const want = new Set(pick.sources.map(s => parseId(s.target_cid).cluster_cid));
        return groups.find(g => {
            const mem = g.members || [];
            return mem.length === want.size && mem.every(m => want.has(m));
        }) ?? null;
    }

    // Materialize a real Group from the picked subset (or reuse an exact-match
    // existing one), then replace those N cluster sources with one group source
    // (pinning the shared attribute_id). A new Group persists immediately (a
    // reusable object); the source-list change is part of the pending edit.
    async function doSaveAsGroup() {
        if (!saveGroupPick) return;
        const reuse = _existingGroupForPick(saveGroupPick);
        const name  = saveGroupName.trim();
        if (!reuse && !name) return;
        setSavingGroup(true);
        setSaveGroupError(null);
        try {
            const { sources } = saveGroupPick;
            const rep          = sources[0];
            const attribute_id = parseId(rep.target_cid).attribute_id;
            const cluster_cids = sources.map(s => parseId(s.target_cid).cluster_cid);

            let gcid;
            if (reuse) {
                gcid = reuse.cluster_group_cid;
            } else {
                const { group } = await send(COMMANDS.GROUP_CREATE, { name });
                gcid = group.cluster_group_cid;
                for (const cid of cluster_cids) {
                    await send(COMMANDS.GROUP_ADD_MEMBER, { cluster_group_cid: gcid, cluster_cid: cid });
                }
                const gr = await send(COMMANDS.GROUP_GET_ALL).catch(() => null);
                if (gr) setGroups(gr.groups || []);
            }

            const groupSource = {
                _key:                       nextSourceKey(),
                target_type:                'group',
                target_cid:                 `${gcid}:${attribute_id}`,
                internal_value:             rep.internal_value ?? null,
                comparison_operator:        rep.comparison_operator ?? 'eq',
                threshold_value:            rep.threshold_value ?? null,
                display_value:              rep.display_value ?? rep.internal_value ?? null,
                fire_mode:                  rep.fire_mode ?? 'change',
                hold_duration_seconds:      rep.hold_duration_seconds ?? null,
                recurring_interval_minutes: rep.recurring_interval_minutes ?? null,
                max_repeats:                rep.max_repeats ?? null,
                enabled:                    1,
            };
            const keep = editSources.filter(s => !sources.includes(s));
            setEditSources([...keep, groupSource].map((s, i) => ({ ...s, evaluation_order: i + 1 })));
            setSaveGroupPick(null);
            setSaveGroupName('');
        } catch (e) {
            setSaveGroupError(e.message || t('watchedit.save_group_failed'));
        } finally {
            setSavingGroup(false);
        }
    }

    // Inverse of Save-as-group (decision #16): expand a group source back into one
    // individual cluster source per member, carrying the same condition. A COPY
    // that breaks the link — the Group itself is left intact for other users.
    function detachSource(index) {
        const source = editSources[index];
        if (!source || source.target_type !== 'group') return;
        const colon     = source.target_cid.indexOf(':');
        const group_cid = colon >= 0 ? source.target_cid.slice(0, colon) : source.target_cid;
        const attr_id   = colon >= 0 ? source.target_cid.slice(colon + 1) : '';
        const members   = groups.find(g => g.cluster_group_cid === group_cid)?.members ?? [];
        if (members.length === 0) return;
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
        }));
        setEditSources(editSources.flatMap((s, i) => i === index ? individuals : [s])
            .map((s, i) => ({ ...s, evaluation_order: i + 1 })));
        setSourceForm(null);
        setClosingSourceIndex(null);
        resetPickers();
    }

    // Auto-generated description — rebuilt from the editor state on every save
    // so it always reflects the current configuration (there is no manual
    // description field).
    function buildDescription(workingSources) {
        const parts = [];

        // The "When <conditions>" clause is deliberately omitted for condition
        // watches — the watch name is already derived from the same source
        // summary, so it would just repeat the name. A program watch keeps its
        // schedule summary (not a condition, so no repetition).
        if (isProgram) {
            parts.push(t('watchedit.desc_program', { count: programRows.length }));
        }

        if (selectedModeCids.length > 0) {
            parts.push(t('watchedit.desc_in_mode', { modes: selectedModeCids.map(c => modes?.find(m => m.mode_cid === c)?.name ?? c).join('/') }));
        }

        // Program runs are per-row; only the condition watch has a shared Run list.
        if (!isProgram && editRoutines.length > 0) {
            parts.push(t('watchedit.desc_runs', { list: editRoutines.map(it => `"${it.name}"`).join(', '), repeat: '' }));
        }

        const text = parts.join(', ');
        return text ? text.charAt(0).toUpperCase() + text.slice(1) : null;
    }

    // Representative service icon per group, read from the synthetic group
    // device (is_group) that DEVICE_GET_ALL emits alongside real devices.
    const groupIconByCid = new Map(
        (devices || [])
            .filter(d => d.is_group)
            .map(d => [d.device_cid, d.services?.[0]?.icon_name ?? null])
    );

    const sourceOptions = [
        ...(groups || []).map(g => ({
            is_group:          true,
            cluster_group_cid: g.cluster_group_cid,
            name:              g.name,
            icon_name:         groupIconByCid.get(g.cluster_group_cid) ?? null,
        })),
        ...watchServices,
    ].sort(byDeviceName).map(deviceOrGroupOption);

    async function onSourceChange(value) {
        if (!value) return;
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

    // ── Drag reorder ─────────────────────────────────────────────────────────
    const { onPointerDown: onSourceDragDown, onPointerMove: onSourceDragMove, onPointerUp: onSourceDragUp, onPointerCancel: onSourceDragCancel, getRowStyle: getSourceRowStyle } = useDragReorder2D(
        'source-row',
        (from, to) => {
            const arr = [...editSources];
            const [item] = arr.splice(from, 1);
            arr.splice(to, 0, item);
            setEditSources(arr.map((s, i) => ({ ...s, evaluation_order: i + 1 })));
        }
    );

    const canSave = !saving;

    // Whether any subset of the current sources can be promoted to a group.
    const canSaveAsGroup = promotableGroups().size > 0;

    const canSaveSource = (() => {
        if (!pickerAttrCid) return false;
        // A hold source needs a real duration.
        if (pickerFireMode === 'hold' && !(Math.floor(pickerHoldDuration) >= 1)) return false;
        const activeAttrs = sourceType === 'group' ? groupAttrs : endpointAttrs;
        const category = activeAttrs.find(a => a.attribute_cid === pickerAttrCid)?.value_category ?? selectedAttrCategory;
        if (category === 'numeric') {
            if (!pickerOperator || !pickerNumericValue.trim()) return false;
            if (NEEDS_HI.has(pickerOperator) && !pickerNumericValueHi.trim()) return false;
            return true;
        }
        return !!pickerValue;
    })();

    // The chosen value's display text ("Open", "> 72") — baked into the
    // fire-timing option labels and their picklist.
    const fireValueText = pickerAttrCid ? (buildSourceFromForm().display_value ?? pickerValue ?? '') : '';

    // Map a row's linked run items → the server `actions` shape.
    const toActions = (list) => (list || []).map(it => ({
        kind:    it.kind ?? 'routine',
        id:      (it.kind === 'alert') ? it.alert_id : it.routine_cid,
        enabled: it.enabled === 0 ? 0 : 1,
    }));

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
        setEnabled(result.enabled !== 0);
        onSaved?.({ ...watch, enabled: result.enabled });
    }

    // ── Save ──────────────────────────────────────────────────────────────────
    async function saveEditor() {
        // Auto-commit a pending condition form so the user doesn't have to tap the
        // inner ✓ first (the device page auto-opens this form for new watches).
        // Program mode has no source form — a leftover open form is ignored.
        let workingSources = editSources;
        if (sourceForm && !isProgram) {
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

        // A blank field is always auto (clearing re-arms it), so fold that in here —
        // the effective flag drives both the value we save and the flag we persist.
        const nameAuto = nameIsAuto || !nameValue.trim();
        const descAuto = descIsAuto || !descriptionValue.trim();

        let sources, actions, name;

        if (isProgram) {
            // Each program row → a schedule source carrying its own run. Validate
            // every row resolves to a time + runs at least one thing.
            if (programRows.length === 0) { setSaveError(t('program.need_row')); return; }
            for (const r of programRows) {
                const timeOk = !!(r.spec && r.spec.type && (r.spec.type !== 'fixed' || r.spec.time));
                if (!timeOk)            { setSaveError(t('program.need_time')); return; }
                if (!(r.run?.length))   { setSaveError(t('program.need_run'));  return; }
            }
            sources = programRows.map((r, i) => {
                // A special date anchors the row outright — the weekday gate and
                // its holiday rule don't apply, so they're left off the spec
                // entirely rather than stored as dead fields.
                const special = r.special_date?.name
                    ? { name: r.special_date.name, offset_days: r.special_date.offset_days || 0 }
                    : null;
                const mask = r.days || 0;
                const days = (!special && mask && mask !== 0x7F) ? maskToDays(mask) : undefined;
                const rule = (!special && r.holidays && r.holidays !== 'ignore') ? r.holidays : undefined;
                const spec = {
                    ...r.spec,
                    ...(days    ? { days }                  : {}),
                    ...(rule    ? { holidays: rule }        : {}),
                    ...(special ? { special_date: special } : {}),
                };
                return {
                    fire_mode:     'schedule',
                    target_type:   'moment',
                    target_cid:    null,
                    time_spec:     spec,
                    evaluation_order: i + 1,
                    actions:       toActions(r.run),   // per-row run (override)
                };
            });
            // Program runs are per-row, so the watch-level run list is cleared.
            actions = [];
            name = nameAuto ? t('watchedit.name_schedule') : nameValue.trim();
        } else {
            // Condition watch — device sources, each with its own fire_mode/hold.
            sources = workingSources.map(s => ({
                target_cid:                 s.target_cid,
                target_type:                s.target_type ?? 'cluster',
                internal_value:             s.internal_value,
                comparison_operator:        s.comparison_operator ?? 'eq',
                threshold_value:            s.threshold_value ?? null,
                fire_mode:                  s.fire_mode === 'hold' ? 'hold' : 'change',
                hold_duration_seconds:      s.fire_mode === 'hold' ? (s.hold_duration_seconds ?? 0) : null,
                recurring_interval_minutes: s.fire_mode === 'hold' ? (s.recurring_interval_minutes ?? null) : null,
                max_repeats:                s.fire_mode === 'hold' ? (s.max_repeats ?? null) : null,
                enabled:                    s.enabled === 0 ? 0 : 1,
            }));
            actions = toActions(editRoutines);
            // Auto name re-derives from the CURRENT conditions on every save, so a
            // changed "When" never leaves the old name behind.
            name = nameAuto
                ? (workingSources[0] ? sourceSummary(workingSources[0], false) : t('watchedit.name_fallback'))
                : nameValue.trim();
        }

        // Auto description likewise re-derives from the current config; a custom one
        // is saved as typed.
        const description = descAuto ? buildDescription(workingSources) : descriptionValue.trim();

        setSaveError(null);
        setSaving(true);
        try {
            let cid = watch.watch_cid;
            if (cid) {
                await send(COMMANDS.WATCH_UPDATE, {
                    watch_cid:  cid,
                    name, description,
                    auto_derived_name:        nameAuto ? 1 : 0,
                    auto_derived_description: descAuto ? 1 : 0,
                    enabled:      enabled ? 1 : 0,
                    source_logic: sourceLogic,
                    mode_cids:    selectedModeCids,
                    schedule_cids: selectedScheduleCids,
                    actions,
                    sources,
                });
            } else {
                const result = await send(COMMANDS.WATCH_CREATE, {
                    name, description,
                    auto_derived_name:        nameAuto ? 1 : 0,
                    auto_derived_description: descAuto ? 1 : 0,
                    source_logic: sourceLogic,
                    mode_cids:    selectedModeCids,
                    schedule_cids: selectedScheduleCids,
                    actions,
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
                auto_derived_name:        nameAuto ? 1 : 0,
                auto_derived_description: descAuto ? 1 : 0,
                source_logic: sourceLogic,
                sources,
                enabled:      enabled ? 1 : 0,
                is_broken:    watch.is_broken ?? 0,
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
        modeCids: selectedModeCids, scheduleCids: selectedScheduleCids,
        routines: editRoutines, programRows,
    });
    // Also dirty when a source form is open with committable content — on the
    // device page a new watch auto-opens a seeded form that saveEditor commits,
    // so Save must enable before the user taps the inner ✓.
    const isDirty = open && loaded && (currentSig !== loadedSig.current || (!!sourceForm && canSaveSource));
    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

    const [discardOpen, setDiscardOpen] = useState(false);
    // When the guard blocks an attempted navigation it stashes how to complete it
    // here, so confirming discard performs the SAME move the user made — a plain
    // back-pop, or a full "go Home" — instead of always popping one level.
    const pendingNavRef = useRef(null);

    // While this is the ACTIVE (top) page, register a nav guard so ANY navigation
    // away — the back arrow, browser/hardware back, or the Home button — prompts
    // before discarding unsaved edits. Returning false blocks the move; the guard
    // is handed a `proceed` callback that re-runs it after the user confirms.
    // Gated on `active`, not just `open`: when a sub-editor (e.g. "＋ New
    // schedule…") is pushed on top, this page stays mounted but must release the
    // shared guard so the sub-editor's own back/close works — otherwise this
    // page's stale dirty-guard blocks every pop above it.
    useEffect(() => {
        if (!open || !active || !navGuardRef) return;
        navGuardRef.current = (proceed) => {
            if (!isDirtyRef.current) return true;
            pendingNavRef.current = proceed ?? null;
            setDiscardOpen(true);
            return false;
        };
        // Reload / tab-close / PWA swipe-away can't be caught by the in-app modal
        // (browsers only allow a native "Leave site?" prompt), but this still
        // stops a full page unload from silently dropping unsaved edits.
        const onBeforeUnload = (e) => {
            if (!isDirtyRef.current) return;
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => {
            navGuardRef.current = null;
            window.removeEventListener('beforeunload', onBeforeUnload);
        };
    }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps

    function confirmDiscard() {
        setDiscardOpen(false);
        if (navGuardRef) navGuardRef.current = null;
        const proceed = pendingNavRef.current;
        pendingNavRef.current = null;
        // proceed re-runs the guarded navigation (now unblocked); with none
        // recorded (plain back-pop) just close this page.
        if (proceed) proceed(); else onClose();
    }

    // ── Source form renderer ─────────────────────────────────────────────────
    function renderSourceForm() {
        const isNewSource = sourceForm?.mode === 'add';
        const needsHi     = NEEDS_HI.has(pickerOperator);
        const opEntry     = OPERATORS.find(o => o.value === pickerOperator);
        const opLabel     = opEntry ? t(opEntry.labelKey) : t('watchedit.select_condition');

        // The fire-timing picker only appears once a value is chosen (so the
        // option text "…changes to {value}" is complete).
        const activeCat = sourceType === 'group' ? selectedGroupAttrCategory : selectedAttrCategory;
        const condValueChosen = activeCat === 'numeric'
            ? (!!pickerNumericValue && (!NEEDS_HI.has(pickerOperator) || !!pickerNumericValueHi))
            : !!pickerValue;

        return (
            <div className="editor-form">
                <h4 className="mb-sm">{isNewSource ? t('watchedit.add_condition') : t('watchedit.edit_condition')}</h4>

                {/* The device is always editable. Entering from a device page just
                    pre-fills the first condition (see openAddSourceForm); a watch
                    can mix conditions across devices. */}
                <div className="field">
                    <label className="dim">{t('routineedit.device_or_group')}</label>
                    <button className="sheet-trigger" onClick={() => setDeviceSheetOpen(true)}>
                        {sourceType === 'group'
                            ? <ServiceOptionLabel icon_name={groupIconByCid.get(pickerGroupCid)} isGroup
                                label={groups.find(g => g.cluster_group_cid === pickerGroupCid)?.name ?? pickerGroupCid} />
                            : (pickerEpCid || pickerNodeCid)
                                ? (() => {
                                    // Selected service: full location path via the shared
                                    // resolver so the closed watch matches the open picklist
                                    // (the compact When rows keep the minimal suffix); icon from
                                    // the flat service entry.
                                    const svc = watchServices.find(x => x.endpoint_cid === pickerEpCid);
                                    return <ServiceOptionLabel icon_name={svc?.icon_name}
                                        label={pickerEpCid ? fromCid(pickerEpCid, { fullPath: true }).qualified : pickerNodeCid} />;
                                })()
                                : <span className="sheet-trigger-placeholder">{t('routineedit.select_device_group')}</span>}
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                </div>

                {sourceType === 'group' && (
                    <>
                        {groupAttrsLoading && <span className="status-loading">{t('common.loading')}</span>}

                        {pickerGroupCid && !groupAttrsLoading && groupAttrOptions.length > 1 && (
                            <div className="field">
                                <label className="dim">{t('watchedit.attribute')}</label>
                                <button className="sheet-trigger" onClick={() => setAttrSheetOpen(true)}>
                                    {pickerAttrCid
                                        ? <span>{groupAttrOptions.find(o => o.value === pickerAttrCid)?.label ?? pickerAttrCid}</span>
                                        : <span className="sheet-trigger-placeholder">{t('watchedit.select_attribute')}</span>}
                                    <span className="sheet-trigger-arrow">▾</span>
                                </button>
                            </div>
                        )}

                        {pickerAttrCid && selectedGroupAttrCategory === 'discrete' && groupValueOptions.length > 0 && (
                            <div className="field">
                                <label className="dim">{t('routineedit.value')}</label>
                                <button className="sheet-trigger" onClick={() => setValueSheetOpen(true)}>
                                    {pickerValue
                                        ? <span>{groupValueOptions.find(o => o.value === pickerValue)?.label ?? pickerValue}</span>
                                        : <span className="sheet-trigger-placeholder">{t('routineedit.select_value')}</span>}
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
                                        <label className="dim">{needsHi ? t('watchedit.from') : t('routineedit.value')}</label>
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

                {sourceType === 'cluster' && pickerNodeCid && (
                    <>
                    {attrsLoading && <span className="status-loading">{t('watchedit.loading_attrs')}</span>}

                    {pickerEpCid && !attrsLoading && attrOptions.length > 1 && (
                        <div className="field">
                            <label className="dim">{t('watchedit.attribute')}</label>
                            <button className="sheet-trigger" onClick={() => setAttrSheetOpen(true)}>
                                {pickerAttrCid
                                    ? <span>{attrOptions.find(o => o.value === pickerAttrCid)?.label ?? pickerAttrCid}</span>
                                    : <span className="sheet-trigger-placeholder">— Select Attribute —</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                    )}

                    {pickerAttrCid && selectedAttrCategory === 'discrete' && valueOptions.length > 0 && (
                        <div className="field">
                            <label className="dim">{t('routineedit.value')}</label>
                            <button className="sheet-trigger" onClick={() => setValueSheetOpen(true)}>
                                {pickerValue
                                    ? <span>{valueOptions.find(o => o.value === pickerValue)?.label ?? pickerValue}</span>
                                    : <span className="sheet-trigger-placeholder">{t('routineedit.select_value')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                    )}

                    {pickerAttrCid && selectedAttrCategory === 'numeric' && (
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
                                    <label className="dim">{needsHi ? t('watchedit.from') : t('routineedit.value')}</label>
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
                {pickerAttrCid && condValueChosen && (
                    <div className="field">
                        <label className="dim">{t('watchedit.when_happens')}</label>
                        <button className="sheet-trigger" onClick={() => setFireModeSheetOpen(true)}>
                            <span>{pickerFireMode === 'hold'
                                ? t('watchedit.fire_hold',   { value: fireValueText })
                                : t('watchedit.fire_change', { value: fireValueText })}</span>
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                        {pickerFireMode === 'hold' && (
                            <>
                                <label className="font-sm dim">{t('watchedit.stays_true_for', { value: fireValueText })}</label>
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

                <div className="form-actions">
                    {sourceForm?.mode === 'edit' && editSources[sourceForm.index]?.target_type === 'group' && (
                        <button className="btn font-md text-accent mr-auto"
                            onClick={() => detachSource(sourceForm.index)}>{t('watchedit.detach_group')}</button>
                    )}
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={cancelSourceForm}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.save')} onClick={saveSourceForm} disabled={!canSaveSource}><SaveIcon /></button>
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
            title={isProgram
                ? (isNew ? t('schededit.title_new') : t('schededit.title_edit'))
                : (isNew ? t('watchedit.title_new') : t('watchedit.title_edit'))}
            onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={saveEditor} disabled={!canSave || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <main className="card-grid">
                <div className="editor-content">

                    {/* Disabled state — indicator + the Enable control, above
                        everything else so it can't be missed. */}
                    <DisabledBanner
                        disabled={!isNew && !enabled}
                        message={t(isProgram ? 'disabled.schedule' : 'disabled.watch')}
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
                            <AutoTextarea value={descriptionValue}
                                onChange={e => onDescChange(e.target.value)}
                                placeholder={t('common.description_auto_placeholder')} />
                        </div>
                    </div>

                    {/* ── Program grid (schedule watch): Time → Run rows ── */}
                    {isProgram && (
                        <>
                        {controlTarget && (
                            <div className="field row wrap">
                                <span className="font-sm dim">
                                    {showAllRuns ? t('watchedit.runs_all') : t('watchedit.runs_device')}
                                </span>
                                <button type="button" className="font-sm"
                                    style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--accent)' }}
                                    onClick={() => setShowAllRuns(v => !v)}>
                                    {showAllRuns ? t('watchedit.runs_only_device') : t('watchedit.runs_show_all')}
                                </button>
                            </div>
                        )}
                        <ProgramGrid
                            rows={programRows}
                            onChange={setProgramRows}
                            active={active}
                            holidayNames={holidayNames}
                            routines={gridRoutines}
                            alerts={alerts}
                            onCreateRoutine={onCreateRoutine}
                            onCreateAlert={onCreateAlert}
                            newRoutineId={newRoutineId}
                            newAlertId={newAlertId}
                            onConsumeNewRoutine={onConsumeNewRoutine}
                            onConsumeNewAlert={onConsumeNewAlert}
                            quickActions={quickActions}
                            onQuickAction={ensureQuickRoutine}
                        />
                        </>
                    )}

                    {/* ── When: condition source list (device-driven watch) ── */}
                    {!isProgram && (
                    <div className="separator-line">
                        <div className="section-header">
                            <div className="name font-lg dim">
                                {editSources.length >= 2 && !sourceForm ? (
                                    <button onClick={() => setSourceLogicSheetOpen(true)}
                                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'inherit', display: 'flex', alignItems: 'center', gap: 'var(--space-xs)' }}>
                                        {t('watchedit.when')} <span className="fw-bold text-accent">{sourceLogic === 'or' ? t('watchedit.any') : t('watchedit.all')}</span> {t('watchedit.are_true')} <span style={{ color: 'var(--text-muted)', fontSize: '1.2em', lineHeight: 1 }}>▾</span>
                                    </button>
                                ) : (<>{t('watchedit.when')}</>)}
                                {!sourceForm && (
                                    <button className="btn btn-icon btn-icon--small ml-sm" onClick={openAddSourceForm} title={t('watchedit.add_condition')}><AddIcon/></button>
                                )}
                                {!sourceForm && canSaveAsGroup && (
                                    <button className="btn btn-icon btn-icon--small ml-xs" onClick={startSaveAsGroup} title={t('watchedit.save_as_group')}><GroupIcon/></button>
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
                            // A source is broken when the watch is flagged broken and
                            // this source references the offending (offline) node —
                            // mirrors how the routine editor flags a broken action.
                            const srcBroken  = brokenSourceNode && source.target_cid
                                && nodeCidOf(source.target_cid) === brokenSourceNode;

                            return (
                                <div key={source._key ?? index}>
                                    <div data-source-row={index} style={{ ...getSourceRowStyle(index), ...(srcBroken ? { background: 'var(--palette-amber-wash)', borderRadius: 'var(--radius-sm)' } : {}) }}>
                                        <SwipeRow className="item-row"
                                            disabled={!!sourceForm}
                                            onDelete={() => setPendingSourceDeleteIdx(index)}
                                            onDisable={source.enabled !== 0 ? () => setSourceEnabled(index, false) : undefined}
                                            onEnable={source.enabled === 0 ? () => setSourceEnabled(index, true)  : undefined}
                                            open={source.enabled === 0}>
                                            <div className="item-header">
                                                <span className="font-md row-inline gap-sm flex-1 pointer"
                                                    onClick={() => {
                                                        if (isEditing) { cancelSourceForm(); }
                                                        else if (!sourceForm) { setClosingSourceIndex(null); openEditSourceForm(index); }
                                                    }}>{source.evaluation_order}: {sourceIcon(source)}{sourceSummary(source)}{source.fire_mode === 'hold' ? ` ${t('watchedit.stays_badge', { dur: formatDurationHMS(Math.floor(source.hold_duration_seconds || 0)) })}` : ''}</span>
                                                <div className="row-actions">
                                                    {editSources.length > 1 && !sourceForm && (
                                                        <span className="btn btn-icon drag-handle" title={t('home.drag_reorder')}
                                                            onPointerDown={e => onSourceDragDown(e, index)}
                                                            onPointerMove={onSourceDragMove}
                                                            onPointerUp={onSourceDragUp}
                                                            onPointerCancel={onSourceDragCancel}><DragIcon /></span>
                                                    )}
                                                </div>
                                            </div>
                                            {srcBroken && (
                                                <div className="pl-xs">
                                                    <span className="font-sm text-amber">{t('routinelist.broken_missing', { refs: source.target_cid })}</span>
                                                </div>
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

                    {/* ── Run: linked routines + alerts (one ordered list). Hidden
                        in program mode — each program row carries its own run. ── */}
                    {!isProgram && (
                        <RoutineList
                            routines={routines}
                            alerts={alerts}
                            linked={editRoutines}
                            label={t('watchedit.run_label')}
                            holdable
                            onChange={setEditRoutines}
                            onOpenRoutine={onOpenRoutine}
                            active={active}
                            onCreateRoutine={onCreateRoutine}
                            onCreateAlert={onCreateAlert}
                            newRoutineId={newRoutineId}
                            newAlertId={newAlertId}
                            onConsumeNewRoutine={onConsumeNewRoutine}
                            onConsumeNewAlert={onConsumeNewAlert}
                            quickActions={quickActions}
                            onQuickAction={ensureQuickRoutine}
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
                            {selectedModeCids.length === 0 && (
                                <p className="detail-empty">{t('watchedit.any_mode')}</p>
                            )}
                            {selectedModeCids.map(cid => {
                                const mode = modes.find(m => m.mode_cid === cid);
                                return (
                                <div key={cid}>
                                    <SwipeRow className="item-row item-row--compact" onDelete={() => toggleMode(cid)}>
                                        <div className="item-header">
                                            <span className="font-md row-inline gap-sm">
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
                        Hidden in program mode: a program already fires on its own
                        moments, so an "only during" window would be confusing. ── */}
                    {!isProgram && (
                        <SchedulePicker
                            value={selectedScheduleCids}
                            onChange={setSelectedScheduleCids}
                            send={send}
                            active={active}
                            single
                            onCreateSchedule={onCreateSchedule}
                            newScheduleId={newScheduleId}
                            onConsumeNewSchedule={onConsumeNewSchedule}
                        />
                    )}

                    {saveError && <p className="status-error">{saveError}</p>}

                    {!isNew && (
                        <EditorFooter
                            send={send}
                            command={COMMANDS.WATCH_DELETE}
                            idParams={{ watch_cid: watch.watch_cid }}
                            itemName={nameValue || watch.name}
                            label={t(isProgram ? 'schededit.delete' : 'watchedit.delete')}
                            title={t(isProgram ? 'schedules.delete_title' : 'watches.delete_title')}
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
            <ModalConfirm
                open={discardOpen}
                title={t('common.discard_title')}
                body={t('watchedit.discard_body')}
                confirmLabel={t('common.discard')}
                danger={true}
                onConfirm={confirmDiscard}
                onCancel={() => { pendingNavRef.current = null; setDiscardOpen(false); }}
            />

            {/* Source delete confirmation */}
            {pendingSourceDeleteIdx != null && (() => {
                const source = editSources[pendingSourceDeleteIdx];
                return (
                    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setPendingSourceDeleteIdx(null)}>
                        <div className="modal">
                            <h2 className="font-xl">{t('watchedit.delete_source_title')}</h2>
                            <p className="mb-lg">{t('watchedit.delete_source_body', { summary: sourceSummary(source) })}</p>
                            <div className="modal-buttons">
                                <button className="btn btn-secondary" onClick={() => setPendingSourceDeleteIdx(null)}>{t('common.cancel')}</button>
                                <button className="btn btn-primary" onClick={() => deleteSource(pendingSourceDeleteIdx)}>{t('common.delete')}</button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Bottom sheets */}
            <BottomSheet open={deviceSheetOpen} title={t('watchedit.sheet_device')} options={sourceOptions}
                value={sourceType === 'group' ? pickerGroupCid : pickerEpCid}
                onSelect={v => onSourceChange(v)} onClose={() => setDeviceSheetOpen(false)} searchable />
            <BottomSheet open={attrSheetOpen} title={t('watchedit.sheet_attr')}
                options={sourceType === 'group' ? groupAttrOptions : attrOptions} value={pickerAttrCid}
                onSelect={v => { if (sourceType === 'group') { setPickerAttrCid(v); setAttrSheetOpen(false); } else onAttrChange(v); }}
                onClose={() => setAttrSheetOpen(false)} />
            <BottomSheet open={valueSheetOpen} title={t('watchedit.sheet_value')}
                options={sourceType === 'group' ? groupValueOptions : valueOptions} value={pickerValue}
                onSelect={v => { if (sourceType === 'group') { setPickerValue(v); setValueSheetOpen(false); } else onValueChange(v); }}
                onClose={() => setValueSheetOpen(false)} />
            <BottomSheet open={operatorSheetOpen} title={t('watchedit.condition')} options={OPERATORS} value={pickerOperator}
                onSelect={v => { onOperatorChange(v); setOperatorSheetOpen(false); }} onClose={() => setOperatorSheetOpen(false)} />
            <BottomSheet open={fireModeSheetOpen} title={t('watchedit.when_happens')}
                options={[
                    { value: 'change', label: t('watchedit.fire_change', { value: fireValueText }) },
                    { value: 'hold',   label: t('watchedit.fire_hold',   { value: fireValueText }) },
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
            <BottomSheet open={sourceLogicSheetOpen} title={t('watchedit.logic_sheet_title')}
                options={[
                    { value: 'or',  label: <span>{t('watchedit.when')} <span className="fw-bold text-accent">{t('watchedit.any')}</span> {t('watchedit.are_true')}</span> },
                    { value: 'and', label: <span>{t('watchedit.when')} <span className="fw-bold text-accent">{t('watchedit.all')}</span> {t('watchedit.are_true')}</span> },
                ]}
                value={sourceLogic} onSelect={v => { setSourceLogic(v); setSourceLogicSheetOpen(false); }} onClose={() => setSourceLogicSheetOpen(false)} />

            {/* Save-as-group: pick which condition to promote (only when several
                distinct conditions are each promotable). */}
            <BottomSheet open={saveGroupSheet} title={t('watchedit.save_as_group')}
                options={[...promotableGroups()].map(([key, sources]) => ({
                    value: key,
                    label: `${sourceSummary(sources[0], false)} · ${t('watchedit.group_member_count', { count: sources.length })}`,
                }))}
                onSelect={key => {
                    const sources = promotableGroups().get(key);
                    setSaveGroupSheet(false);
                    if (sources) { setSaveGroupName(''); setSaveGroupError(null); setSaveGroupPick({ key, sources }); }
                }}
                onClose={() => setSaveGroupSheet(false)} />

            {/* Save-as-group: name prompt → materializes the Group + collapses
                the sources to one group chip. */}
            {(() => {
                // If the picked members already form a group, reuse it instead of
                // making a duplicate — show that hint and drop the name prompt.
                const reuse = _existingGroupForPick(saveGroupPick);
                return (
                    <ModalConfirm
                        open={!!saveGroupPick}
                        title={t('watchedit.save_as_group')}
                        danger={false}
                        confirmLabel={savingGroup ? t('common.saving')
                            : reuse ? t('watchedit.use_group', { name: reuse.name })
                            : t('common.save')}
                        body={(
                            <div>
                                {reuse ? (
                                    <p className="mt-0">{t('watchedit.group_matches_existing', { name: reuse.name })}</p>
                                ) : (
                                    <>
                                        <p className="mt-0">{t('watchedit.save_group_body', { count: saveGroupPick?.sources?.length ?? 0 })}</p>
                                        <NameInput value={saveGroupName} onChange={setSaveGroupName} placeholder={t('watchedit.group_name_placeholder')} autoFocus onCommit={doSaveAsGroup} />
                                    </>
                                )}
                                {saveGroupError && <p className="status-error mb-0">{saveGroupError}</p>}
                            </div>
                        )}
                        onConfirm={doSaveAsGroup}
                        onCancel={() => { if (!savingGroup) { setSaveGroupPick(null); setSaveGroupError(null); } }}
                    />
                );
            })()}
        </Page>
    );
}
