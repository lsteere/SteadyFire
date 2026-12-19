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
// changing; 'do' = run on a schedule, shown as a Time→Run grid); on edit it is
// derived from the saved sources' fire_mode.
// Owns: name, source condition(s), the Do grid, mode modifier, Allow gating
// modifier, and what each When runs.
//
// ★ A NUMBER IS WATCHED BY ITS BANDS (design/Ranges_Design.md §1.9): it is
// offered only as the bands of the Range it wears ("enters Pipes sweating",
// "…or worse"); no Range, it says so and offers "＋ New range…". A state is
// "changes to Open", and where the service can time it, "for at least 10
// minutes" is typed right on the When (held_seconds, design/Time_In_State_
// Design.md §5) — no Range to build first. Reminders ride on a band or a
// held state.
//
// ★ ANY / ALL / EACH, chosen by the tabs at the top of the When section, is
// the watch's KIND and decides the layout (source_logic 'or' / 'and' / 'each'):
//   ANY, ALL — the original watch: conditions, then ONE Run below them.
//   EACH     — When → Run pairs (a fob's eight presses, a switch's On and Off):
//              every When has its own Run nested under it. Adding one is a
//              device pick that opens the multi-select straight away (one
//              When per tick, each given its Run afterwards). Anything the
//              sheet can't list (a band, a reminder) is set by editing a When.
// Storage is the same for all three (migration 3009): every source carries its
// own `run`, and ANY/ALL keep their one Run as identical copies on each. Mixing
// the two — some Whens sharing, some not — is deliberately not offered.
//
// HEADS UP: in Do mode this page IS the "New/Edit Schedule" screen — a Schedule
// of the Do kind is a watch, so it is edited here. pageScheduleAllowEdit.jsx is the
// other kind (Allow: a reusable window that GATES a watch); both are titled
// "Edit Schedule" because that is the user's word for both. Everything about a
// Do row — shape, order, validity, wire translation — is in scheduleDoRow.js.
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
import { COMMANDS, formatDurationHMS } from '../../../shared/Shared.js';
import { parseId, splitAttrSuffix, subjectCidOf, subjectsOf, ENTITY } from '../../../shared/cid.js';
import { watchFireMode, sourceGroupCid, routinesControlEndpoint, findAtomicCommandRoutine,
         quickCommandRows } from '../utils/behavior.js';
import { qualifyLabel, serviceRows, comparisonWords, eventFieldLabel, isWhoField, eventFieldValueLabel, eventFieldValuesText, brokenRefsText } from '../utils/labels.js';
import { isRangeOperator, comparisonText } from '../../../shared/Severity.js';
import { nodeCidOf, newKey, kitOfMember } from '../utils/helpers.js';
import { brokenCauseCids } from '../../../shared/Broken.js';
import { AUTO_NAME_PREFIX, enabledFlag, isEnabled } from '../../../shared/Utils.js';
import { useDragReorder }  from '../hooks/useDragReorder.js';
import { CancelIcon, CheckIcon, DragIcon, AddIcon, ModeGlyph, serviceImageKey } from '../utils/Icons.jsx';
import SaveButton from '../parts/buttonSave.jsx';
import { deviceOrGroupOption, byDeviceName, ServiceOptionLabel } from '../parts/deviceComponents.jsx';
import Page                from '../parts/page.jsx';
import AutoNameFields      from '../parts/inputAutoName.jsx';
import EditorFooter, { ImpactList } from '../parts/editorFooter.jsx';
import DisabledBanner  from '../parts/bannerDisabled.jsx';
import ReasonLine     from '../parts/reasonLine.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import ModalConfirm   from '../parts/modalConfirm.jsx';
import Sheet, { newItemOption } from '../parts/sheet.jsx';
import RoutineList from '../parts/routineList.jsx';
import RunPreview  from '../parts/runPreview.jsx';
import { actionsFromLinked, linkedFromAction, linkedSig } from '../parts/routineLink.js';
import SwipeRow       from '../parts/rowSwipe.jsx';
import NumericCondition    from '../parts/numericCondition.jsx';
import { sortedBands, MAX_WAIT_HOURS } from '../../../shared/Ranges.js';
import { STEP } from '../../../shared/RoutineBlocks.js';
import DurationPicker from '../parts/pickerDuration.jsx';
import { houseReadings, readingCid, readingDescriptor, readingLabel, eventLabel, watchAttrLabel } from '../utils/attributes.js';
import ScheduleAllowPicker      from '../parts/pickerScheduleAllow.jsx';
import ScheduleDoGrid from '../parts/scheduleDoGrid.jsx';
import { scheduleDoRowsFromSources, scheduleDoRowsToSources, scheduleDoRowsError,
         scheduleDoRowSig, scheduleDoRowError, applyScheduleDoForm } from '../parts/scheduleDoRow.js';
import { openFormChanged, openFormOnSave } from '../utils/openForm.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }            from '../context/I18nContext.jsx';
import { useFeature, useModesOffer } from '../hooks/useFeature.js';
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
                                             (s.fields ?? []).map(f => [f.field_id, f.comparison_operator ?? 'eq', f.threshold_value ?? null, [...(f.values ?? [])].sort()]),
                                             s.range_cid ?? null, s.held_seconds ?? null, s.recurring_interval_minutes ?? null, s.max_repeats ?? null,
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
        if (fields.length === 1 && !fields[0].numeric && (fields[0].values ?? []).length === 1)
            return bulkEventKey(s.target_cid, fields[0].values[0]);
        return null;
    }
    if (s.target_type === 'band' || (s.comparison_operator ?? 'eq') !== 'eq' || s.held_seconds) return null;
    return bulkAttrKey(s.target_cid, s.internal_value);
}

// A band in the value sheet: "band|<range_cid>|<band_id>" — a state's value is
// never spelled that way.
const BAND_PICK = 'band|';
const bandPickKey = (range_cid, band_id) => `${BAND_PICK}${range_cid}|${band_id}`;



export default function WatchEditPage({
    open,
    initialWatch = null,
    presetSource = null,
    // Creation intent from the entry point (no in-editor type toggle): 'condition'
    // (watch a device changing) or 'do' (run on a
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
    modesInUse = true,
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
    // "＋ New range…" for a reading with none (App's openRangeEdit).
    onOpenRangeEdit,
}) {
    const { t } = useT();
    const labeler = useLabel();
    const { fromCid, service: labelService } = labeler;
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
    const { level: sevLevel, reasonKey, reasonVars, reasonParts } = severity.forRecord(isNew ? null : watch, devices, routines);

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

    // The source list is device-only; a schedule source is surfaced
    // through the "Fires on" picker, so it's filtered out here. Each carries its
    // own `run`.
    const [editSources, setEditSources] = useState(
        () => (watch.sources || []).filter(s => s.fire_mode !== 'schedule_do').slice().sort((a, b) => (a.evaluation_order ?? 0) - (b.evaluation_order ?? 0)).map(sourceFromServer)
    );
    const [sourceForm,             setSourceForm]             = useState(null);
    const [closingSourceIndex,     setClosingSourceIndex]     = useState(null);
    // The person changed something in the open When form. Called where they do —
    // never by what fills the form in for them (utils/openForm.js `dirty`).
    const touchSource = () => setSourceForm(f => f && !f.dirty ? { ...f, dirty: true } : f);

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
    // 'condition' = watch a device changing; 'do' =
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
    const [scheduleDoForm, setScheduleDoForm] = useState(null);   // the time-frame open in its editor
    const [specialDates, setSpecialDates] = useState([]);   // for the Do schedule special-date picker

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
    const paramsOffered = useFeature('routine_parameters');
    const quickActions = useMemo(
        () => (controlTarget ? quickCommandRows(endpointActions, routines, targetQualified, paramsOffered) : []),
        [endpointActions, routines, controlTarget, targetQualified, paramsOffered]);

    // Find-or-create the atomic routine behind a quick action, add it to the
    // shared routine list (so it is reusable and shows everywhere), and return it
    // for the run picker to link. Reuse keeps a service's On/Off in ONE routine.
    async function ensureQuickRoutine(qa) {
        const existing = findAtomicCommandRoutine(routines, qa.cluster_cid, qa.command);
        if (existing) return { routine_cid: existing.routine_cid, name: existing.name };
        const action = { action_type: STEP.COMMAND, target_cid: qa.cluster_cid, command: qa.command };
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

    // A band When: the band picked ({ range_cid, band_id }, or null for a
    // state), whether it fires on that band alone ('eq') or on it or worse
    // ('gte'), and its reminders — "remind every N min while it stays", at
    // most N times in all.
    const [pickerBand,         setPickerBand]         = useState(null);
    const [pickerBandOp,       setPickerBandOp]       = useState('eq');
    const [pickerRemindEvery,  setPickerRemindEvery]  = useState('');
    const [pickerRemindMax,    setPickerRemindMax]    = useState('');
    // A state When's "for at least" — seconds it must last; 0 fires on entry.
    const [pickerHeld,         setPickerHeld]         = useState(0);
    const [heldSheetOpen,      setHeldSheetOpen]      = useState(false);
    // The open form's Run — this When's own, while each When has one.
    const [pickerRun,          setPickerRun]          = useState([]);

    // ── Picker state ─────────────────────────────────────────────────────────
    const [pickerNodeCid,        setPickerNodeCid]        = useState('');
    const [pickerEpCid,          setPickerEpCid]          = useState('');
    const [pickerAttrCid,        setPickerAttrCid]        = useState('');
    const [pickerValue,          setPickerValue]          = useState('');
    const [endpointAttrs,        setEndpointAttrs]        = useState([]);
    // The Ranges each reading wears — its own and its groups' — keyed by the
    // attribute cid (or the calculated reading's), from the server.
    const [endpointRanges,       setEndpointRanges]       = useState({});
    const [groupRanges,          setGroupRanges]          = useState({});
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
    // A watch already gated on a mode keeps its rows in sight whatever the
    // Modes switch says (see useModesOffer).
    const Modes_ = useModesOffer(modesInUse || selectedModes.length > 0);
    const createMode = Modes_.create ? onCreateMode : null;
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
    // A NUMERIC field's condition — { field_id: { op, lo, hi } } — the same
    // comparison a numeric attribute takes (NumericCondition). One condition
    // per field: "2 or 3 presses" is "between 2 and 3".
    const [pickerNumFields,  setPickerNumFields]  = useState({});
    const [fieldSheetId,     setFieldSheetId]     = useState(null);
    const [valueSheetOpen,    setValueSheetOpen]    = useState(false);
    const [modeSheetOpen,     setModeSheetOpen]     = useState(false);
    const [bandOpSheetOpen,   setBandOpSheetOpen]   = useState(false);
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
                .then(cal => setSpecialDates(cal.special_dates || []))
                .catch(() => {});

            if (!isNew && watch.watch_cid) {
                try {
                    const result = await send(COMMANDS.WATCH_GET, { watch_cid: watch.watch_cid });
                    const full = result.watch;
                    // The source list holds DEVICE sources, each carrying its
                    // own band and reminders when it has them, and its own Run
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
                    setScheduleDoForm(null);   // one opened before this holds a row these replaced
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
        kits:     true,
    });

    // One name per attribute, wherever it is shown (attributes.js).
    const attrRowLabel = a => watchAttrLabel(a, t);

    const seenAttrCids = new Set();
    const attrOptions  = endpointAttrs
        .filter(a => { if (seenAttrCids.has(a.attribute_cid)) return false; seenAttrCids.add(a.attribute_cid); return true; })
        .map(a => ({ value: a.attribute_cid, label: attrRowLabel(a) }));
    // ★ ONE PICKER, TWO KINDS. "What does this watch read" is a single question,
    // so an event sits in the same list as the attributes rather than behind a
    // mode switch the user would have to find first. What CHANGES is below the
    // picker: an attribute has one value, an event has a condition per payload
    // field.
    const eventOptions = endpointEvents.map(e => ({
        value: e.event_cid,
        label: (e.member_name ? `${e.member_name} · ` : '') + eventLabel(e.event_name, t),
    }));
    const selectedEvent = endpointEvents.find(e => e.event_cid === pickerAttrCid) ?? null;

    const valueOptions = endpointAttrs
        .filter(a => a.attribute_cid === pickerAttrCid)
        .map(a => ({ value: a.internal_value, label: a.display_name || a.internal_value }));
    const selectedAttrCategory = endpointAttrs.find(a => a.attribute_cid === pickerAttrCid)?.value_category ?? 'discrete';

    // The Ranges the picked reading wears, and the band picked from one.
    const readingRanges = (sourceType === 'group' ? groupRanges : endpointRanges)[pickerAttrCid] ?? [];
    const pickedRange   = pickerBand ? readingRanges.find(R_ => R_.range_cid === pickerBand.range_cid) ?? null : null;
    const pickedBand    = pickedRange ? pickedRange.bands.find(b => b.band_id === pickerBand.band_id) ?? null : null;
    // "…or worse" only means something when the Range has a worse band.
    const canWorse      = !!pickedBand && pickedRange.bands.some(b => b.level > pickedBand.level);

    // A band as a When reads: its name, and "…or worse" for 'gte'. `Band_` is
    // the server's projection (source.band) or one built here; null names no
    // band at all. The reading beside it ("Open for") says what it times.
    function bandWords(Band_, op) {
        if (!Band_) return t('watchedit.no_band');
        return op === 'gte' ? t('watchedit.band_or_worse', { band: Band_.name }) : Band_.name;
    }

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
    // `keep_cid` — the attribute a source being edited already reads, offered
    // even where the picker would no longer offer it to a new source.
    async function loadGroupAttrs(cluster_group_cid, keep_cid) {
        if (!cluster_group_cid) { setGroupAttrs([]); return []; }
        setGroupAttrsLoading(true);
        setGroupAttrs([]);
        setPickerAttrCid(''); setPickerValue('');
        try {
            const result = await send(COMMANDS.WATCH_GET_GROUP_ATTRS, { cluster_group_cid, keep_cid });
            const rows = result.attrs || [];
            setGroupAttrs(rows);
            setGroupRanges(result.ranges || {});
            const seen = new Set();
            const uniqueAttrs = rows.filter(a => !seen.has(a.attribute_cid) && seen.add(a.attribute_cid));
            if (uniqueAttrs.length === 1) setPickerAttrCid(uniqueAttrs[0].attribute_cid);
            return rows;
        } catch { return []; }
        finally { setGroupAttrsLoading(false); }
    }

    async function loadEndpointAttrs(endpoint_cid, preserve, keep_cid) {
        if (!endpoint_cid) { setEndpointAttrs([]); setEndpointEvents([]); return []; }
        setAttrsLoading(true);
        setEndpointAttrs([]);
        if (!preserve) { setPickerAttrCid(''); setPickerValue(''); }
        try {
            const result = await send(COMMANDS.WATCH_GET_ENDPOINT_ATTRS, { endpoint_cid, keep_cid });
            const rows = result.attrs || [];
            setEndpointAttrs(rows);
            setEndpointEvents(result.events || []);
            setEndpointRanges(result.ranges || {});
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
        setPickerNumFields({});
        setPickerNodeCid('');
        setPickerEpCid('');
        setPickerAttrCid('');
        setPickerValue('');
        setEndpointAttrs([]);
        setEndpointRanges({});
        setPickerGroupCid('');
        setGroupAttrs([]);
        setGroupRanges({});
        setPickerBand(null);
        setPickerBandOp('eq');
        setPickerRemindEvery('');
        setPickerRemindMax('');
        setPickerHeld(0);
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
        setPickerBand(null);
        const rows = await loadEndpointAttrs(endpoint_cid);
        autoSelectAttr(rows);
    }

    function onAttrChange(attribute_cid) {
        setPickerAttrCid(attribute_cid);
        setPickerValue('');
        // Field conditions belong to ONE event: field 0 of InitialPress is
        // not field 0 of MultiPressComplete.
        setPickerFields({});
        setPickerNumFields({});
        setPickerBand(null);
        setPickerHeld(0);
        setSaveError(null);
    }

    // The value sheet holds states and bands: a band is "band|<range>|<id>".
    function onValueChange(value) {
        if (value.startsWith(BAND_PICK)) {
            const [range_cid, band_id] = value.slice(BAND_PICK.length).split('|');
            setPickerBand({ range_cid, band_id: Number(band_id) });
            setPickerValue('');
        } else {
            setPickerBand(null);
            setPickerValue(value);
        }
        setSaveError(null);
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
        const subject = sharedRun ? null : [...subjectsOf(editSources, subjectLookup)][0];
        if (subject) {
            const only = sourceOptions.filter(o => subjectCidOf(o.value, subjectLookup) === subject);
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

        // A band When's band and reminders (independent of the device/group
        // pick). One with no band yet (a hold converted by migration 3046)
        // opens with the value unpicked.
        const isBand = source.target_type === 'band';
        setPickerBand(isBand && source.range_cid
            ? { range_cid: source.range_cid, band_id: Number(source.internal_value) } : null);
        setPickerBandOp(source.comparison_operator === 'gte' ? 'gte' : 'eq');
        setPickerRemindEvery(source.recurring_interval_minutes != null ? String(source.recurring_interval_minutes) : '');
        setPickerRemindMax(source.max_repeats != null ? String(source.max_repeats) : '');
        setPickerHeld(Number(source.held_seconds) || 0);
        setPickerRun(source.run ?? []);

        const group_cid = sourceGroupCid(source);
        if (group_cid) {
            setPickerGroupCid(group_cid);
            await loadGroupAttrs(group_cid, source.target_cid);
            setPickerAttrCid(source.target_cid);
            setPickerValue(isBand ? '' : (source.internal_value || ''));
            return;
        }

        // A calculated reading is picked through the service that shows it, and
        // a kit member's reading through its kit.
        const endpoint_cid = pickedThrough(calcHostOf(source.target_cid) ?? parseId(source.target_cid).endpoint_cid);
        setPickerNodeCid(parseId(endpoint_cid ?? '').node_cid || '');
        setPickerEpCid(endpoint_cid || '');
        setPickerAttrCid(source.target_cid || '');
        setPickerValue(source.target_type === 'event' || isBand ? '' : (source.internal_value || ''));
        setPickerFields(Object.fromEntries(
            (source.fields ?? []).filter(f => !f.numeric).map(f => [f.field_id, f.values ?? []])
        ));
        setPickerNumFields(Object.fromEntries(
            (source.fields ?? []).filter(f => f.numeric).map(f => [f.field_id, {
                op: f.comparison_operator ?? 'eq', lo: f.values?.[0] ?? '', hi: f.threshold_value ?? '',
            }])
        ));

        if (endpoint_cid) await loadEndpointAttrs(endpoint_cid, true, source.target_cid);
    }

    // What a When is ABOUT, for the one-subject rule an Each watch keeps: a
    // kit is one subject, and a calculated attribute is its host's
    // (shared/cid.js subjectCidOf — the server's save refusal asks the same).
    const subjectLookup = {
        kitOf:    endpoint_cid => kitOfMember(devices, endpoint_cid)?.device_cid ?? null,
        calcHost: calcHostOf,
    };

    // The service a service's readings are PICKED through: a kit's member is
    // picked through its kit, which stands in for it (design/Ranges_Design.md
    // §5.5). The stored cid stays the member's.
    function pickedThrough(endpoint_cid) {
        return kitOfMember(devices, endpoint_cid)?.device_cid ?? endpoint_cid;
    }

    // A reading picked through a kit reads as the kit's — "Air Quality · CO₂"
    // — or null for any other cid. An event names no reading: the kit alone.
    function kitReadingLabel(cid) {
        const kit = kitOfMember(devices, parseId(cid ?? '').endpoint_cid);
        if (!kit) return null;
        const svc = kit.services?.[0];
        const reading = (svc?.primary_attrs || [])
            .find(r => readingCid(r) === cid);
        const { label, location } = fromCid(kit.device_cid);
        const named = qualifyLabel(label, location);
        return reading ? `${named} · ${reading.member_name ?? readingLabel(reading, t)}` : named;
    }

    // The service a calculated reading is shown on, or null for any other cid.
    function calcHostOf(cid) {
        if (parseId(cid ?? '').type_id !== ENTITY.CALC) return null;
        return houseReadings(devices).find(r => r.calc_cid === cid)?.service?.endpoint_cid ?? null;
    }

    // What every source the form builds carries besides its condition: no
    // band, no time held, and no reminders — they need a band or a held state
    // to stay in.
    const NO_BAND = { range_cid: null, band: null, held_seconds: null, fire_mode: 'change',
                      recurring_interval_minutes: null, max_repeats: null };

    // The reminders the form holds, for a When that has something to stay in.
    function remindFields() {
        const every = pickerRemindEvery ? (parseInt(pickerRemindEvery, 10) || null) : null;
        return {
            recurring_interval_minutes: every,
            max_repeats:                every && pickerRemindMax ? (parseInt(pickerRemindMax, 10) || null) : null,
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
                display_value:       eventLabel(selectedEvent.event_name, t),
                fields: selectedEvent.fields
                    .map(f => {
                        if (!f.numeric) return { field_id: f.field_id, name: f.name, choices: f.choices ?? null, values: pickerFields[f.field_id] ?? [] };
                        const c = pickerNumFields[f.field_id];
                        return (c?.op && String(c.lo ?? '').trim() !== '')
                            ? { field_id: f.field_id, name: f.name, numeric: true, comparison_operator: c.op,
                                values: [String(c.lo).trim()],
                                threshold_value: isRangeOperator(c.op) ? String(c.hi ?? '').trim() : null }
                            : { field_id: f.field_id, values: [] };
                    })
                    .filter(f => f.values.length > 0),
                ...NO_BAND,
            };
        }
        // A band of the reading's Range — the reading's own, a group's, or a
        // calculated reading's (target_cid is whichever was picked).
        if (pickerBand) {
            const op    = canWorse ? pickerBandOp : 'eq';
            const band  = pickedBand ? {
                range_cid: pickedRange.range_cid, range_name: pickedRange.name, band_id: pickedBand.band_id,
                name: pickedBand.name, level: pickedBand.level,
            } : null;
            return {
                target_cid, target_type: 'band',
                range_cid:           pickerBand.range_cid,
                internal_value:      String(pickerBand.band_id),
                comparison_operator: op,
                threshold_value:     null,
                band,
                display_value:       bandWords(band, op),
                held_seconds:        null,
                fire_mode:           'change',
                ...remindFields(),
            };
        }
        const held = pickedTimeable && pickerHeld > 0 ? pickerHeld : null;
        return {
            target_cid, target_type: sourceType,
            internal_value:      pickerValue,
            comparison_operator: 'eq',
            threshold_value:     null,
            display_value:       pickedStateRow?.display_name ?? pickerValue,
            ...NO_BAND,
            ...(held ? { held_seconds: held, ...remindFields() } : {}),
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
        // one field are alternatives (" or "); separate fields are ANDed (" · ").
        // A number names its field — "2" alone says nothing, where "Keypad"
        // names itself.
        const fieldText = (source.fields ?? [])
            .map(f => f.numeric
                ? `${eventFieldLabel(f, t)} ${comparisonText(f.comparison_operator ?? 'eq', f.values?.[0], f.threshold_value, comparisonWords(t))}`.trim()
                : eventFieldValuesText(f, f.values, t))
            .filter(Boolean).join(' · ');
        const shown = source.target_type === 'band'
            ? bandWords(source.band ?? null, source.comparison_operator)
            : source.target_type === 'event' && source.internal_value
            ? eventLabel(source.internal_value, t)
            : source.held_seconds
            ? t('watchedit.held_summary', { value: source.internal_value, duration: formatDurationHMS(source.held_seconds) })
            : (source.display_value ?? source.internal_value ?? '?');
        const value = fieldText ? `${shown} · ${fieldText}` : shown;
        const group_cid = sourceGroupCid(source);
        if (group_cid) {
            const group     = groups.find(g => g.cluster_group_cid === group_cid);
            return `${t('watchedit.group_prefix')}${group?.name ?? fromCid(group_cid).qualified} → ${value}`;
        }
        // The source targets a specific SERVICE (endpoint). The centralized
        // resolver maps the cid straight to that service's "<name | type>
        // (<location>)" — service names usually default to the endpoint type, and
        // fromCid is service-first so even a multi-service device names the exact
        // service here (never the device/product name).
        const kitLabel = kitReadingLabel(source.target_cid);
        if (kitLabel) return `${kitLabel} → ${value}`;
        const { label, location } = fromCid(source.target_cid);
        return `${qualifyLabel(label, location)} → ${value}`;
    }

    // The same picklist icon shown when the source was chosen — a group badge for
    // group sources, otherwise the service's type image. Built through the shared
    // deviceOrGroupOption so the row and the picker never diverge.
    function sourceIcon(source) {
        const group_cid = sourceGroupCid(source);
        if (group_cid) {
            return deviceOrGroupOption({ is_group: true, cluster_group_cid: group_cid, name: '',
                image_key: groupImageByCid.get(group_cid) ?? null }).icon;
        }
        // target_cid is attribute-level — trim to the endpoint to find the
        // service; a calculated reading wears its host service's icon.
        const endpoint_cid = pickedThrough(calcHostOf(source.target_cid) ?? parseId(source.target_cid).endpoint_cid);
        const svc = watchServices.find(s => s.endpoint_cid === endpoint_cid);
        return deviceOrGroupOption({ endpoint_cid, name: '',
            image_key: svc?.image_key ?? null }).icon;
    }

    // The group behind a group source, and its members as they stand NOW — the
    // confirm names exactly these, and detachSource copies exactly these.
    function detachTarget(index) {
        const source = editSources[index];
        if (!source || !sourceGroupCid(source)) return null;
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
        // A band When stays one — on each member's reading, in the same Range.
        const individuals = members.map(cluster_cid => ({
            _key:                       nextSourceKey(),
            target_type:                source.target_type === 'band' ? 'band' : 'cluster',
            target_cid:                 `${cluster_cid}.${attr_id}`,
            internal_value:             source.internal_value ?? null,
            comparison_operator:        source.comparison_operator ?? 'eq',
            threshold_value:            source.threshold_value ?? null,
            display_value:              source.display_value ?? source.internal_value ?? null,
            range_cid:                  source.range_cid ?? null,
            band:                       source.band ?? null,
            held_seconds:               source.held_seconds ?? null,
            fire_mode:                  'change',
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
        return [...subjectsOf(others, subjectLookup)][0] ?? null;
    })();
    const pickerOptions = lockedSubject
        ? sourceOptions.filter(o => subjectCidOf(o.value, subjectLookup) === lockedSubject) : sourceOptions;
    const subjectFixed  = !!lockedSubject && pickerOptions.length <= 1;
    // Into EACH only while the Whens are about one device.
    const eachBlocked   = sourceLogic !== 'each' && subjectsOf(editSources, subjectLookup).size > 1;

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
            setPickerBand(null);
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
        .map(a => ({ value: a.attribute_cid, label: attrRowLabel(a) }));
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
    // eight trips through the form. A reading's bands and an event with several
    // fields stay in the form. What the watch already has is left out.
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
            out.push({ header: true, label: attrRowLabel(rows[0]) });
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
            // Named-value fields only: a number needs a comparison, which the
            // sheet has nowhere to ask for — it is set by editing the When.
            const named  = e.fields.filter(f => !f.numeric);
            if (named.length > 1) continue;
            const field  = named[0] ?? null;
            const values = field ? field.values : [null];
            const picks  = values.filter(v => !have.has(bulkEventKey(e.event_cid, v)));
            if (picks.length === 0) continue;
            const named_as = eventLabel(e.event_name, t);
            if (field) out.push({ header: true, label: named_as });
            for (const v of picks) {
                out.push({
                    value: bulkEventKey(e.event_cid, v),
                    label: v == null ? named_as : eventFieldValueLabel(field, v, t),
                    make:  () => ({
                        target_cid: e.event_cid, target_type: 'event',
                        internal_value: e.event_name, comparison_operator: 'eq', threshold_value: null,
                        display_value: eventLabel(e.event_name, t),
                        fields: v == null ? [] : [{ field_id: field.field_id, name: field.name, choices: field.choices ?? null, values: [v] }],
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
    // band or a reminder is set by editing a When afterwards. The single form
    // (attribute, value, band, Run) comes back only when the device offers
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
            ...NO_BAND,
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

    // What the Value sheet offers for the picked attribute: its states (a
    // door's Open, Closed), then each of its Ranges under the Range's own name,
    // with its bands. The word "Range" shows exactly where one is used.
    const activeCategory = sourceType === 'group' ? selectedGroupAttrCategory : selectedAttrCategory;
    const stateOptions   = activeCategory === 'discrete'
        ? (sourceType === 'group' ? groupValueOptions : valueOptions) : [];
    const bandOptions    = readingRanges.flatMap(R_ => {
        const picks = sortedBands(R_).map(b => ({
            value: bandPickKey(R_.range_cid, b.band_id),
            label: b.name,
        }));
        return picks.length ? [{ header: true, label: t('watchedit.range_header', { name: R_.name }) }, ...picks] : [];
    });
    const valueSheetOptions = [...stateOptions, ...bandOptions];
    const pickedValueKey   = pickerBand ? bandPickKey(pickerBand.range_cid, pickerBand.band_id) : pickerValue;
    const pickedValueLabel = valueSheetOptions.find(o => !o.header && o.value === pickedValueKey)?.label
        ?? (pickerBand ? t('watchedit.no_band') : pickerValue);
    // A number with no Range of its own kind has nothing to be watched for.
    const needsRange = activeCategory === 'numeric' && readingRanges.length === 0;
    const bandOpText = op => t(op === 'gte' ? 'watchedit.band_enters_or_worse' : 'watchedit.band_enters',
        { band: pickedBand?.name ?? '' });

    // The picked state, and whether its service can time it — the server marks
    // the rows (`timeable`) from the rule the "Open for" attributes are made
    // from, so "for at least" is offered exactly where it can be kept.
    const pickedStateRow  = pickerBand || !pickerValue ? null
        : (sourceType === 'group' ? groupAttrs : endpointAttrs)
            .find(a => a.attribute_cid === pickerAttrCid && a.internal_value === pickerValue) ?? null;
    const pickedTimeable  = !!pickedStateRow?.timeable;
    const heldText        = pickerHeld > 0 ? formatDurationHMS(pickerHeld) : t('watchedit.held_now');

    // "＋ New range…" for a service's reading with none: the Range editor,
    // preset to this reading and putting the new Range on it. Back here, the
    // reading's Ranges are read again so its bands can be picked.
    const newRangeReading = sourceType === 'cluster' && pickerAttrCid
        ? houseReadings(devices).find(r => readingCid(r) === pickerAttrCid) ?? null : null;
    const [awaitingRange, setAwaitingRange] = useState(false);
    const rangesOffered = useFeature('ranges');
    function openNewRange() {
        setAwaitingRange(true);
        onOpenRangeEdit?.({ preset: readingDescriptor(newRangeReading), attachTo: [pickerAttrCid] });
    }
    useEffect(() => {
        if (!awaitingRange || !active) return;
        setAwaitingRange(false);
        if (pickerEpCid) loadEndpointAttrs(pickerEpCid, true, pickerAttrCid);
    }, [awaitingRange, active]); // eslint-disable-line react-hooks/exhaustive-deps

    const canSaveSource = (() => {
        if (!pickerAttrCid) return false;
        if (selectedEvent) {
            // A number condition begun (a condition chosen) must be finished.
            return Object.values(pickerNumFields).every(c => !c?.op
                || (String(c.lo ?? '').trim() !== '' && (!isRangeOperator(c.op) || String(c.hi ?? '').trim() !== '')));
        }
        // A band must still be in its Range; a number is watched only by its
        // bands, so with none picked there is nothing to save.
        if (pickerBand) return !!pickedBand;
        if (activeCategory === 'numeric') return false;
        return !!pickerValue;
    })();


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
    // The forms still open: one sliding shut has been cancelled already.
    const openSourceForm = closingSourceIndex === null ? sourceForm : null;
    const openDoForm     = scheduleDoForm?.closing ? null : scheduleDoForm;
    const doFormReady    = !!openDoForm && scheduleDoRowError(openDoForm.row) === null;

    async function saveEditor() {
        // An open form answers first (utils/openForm.js), so nobody has to tap its
        // ✓ before Save — the device page opens one for a new watch by itself.
        const whenForm = openFormOnSave(openSourceForm, canSaveSource);
        const timeForm = openFormOnSave(openDoForm, doFormReady);
        if (whenForm === 'refuse') { showToast?.(t('watchedit.finish_condition')); return; }
        if (timeForm === 'refuse') { showToast?.(t('scheddo.finish_time')); return; }

        let workingSources = editSources;
        if (whenForm === 'keep') {
            workingSources = applySourceForm(editSources);
            setEditSources(workingSources);
            setSourceForm(null);
            setClosingSourceIndex(null);
            resetPickers();
        }

        let sources;

        if (isScheduleDo) {
            // The grid owns what a complete row is; the page owns the wording.
            const rows    = timeForm === 'keep' ? applyScheduleDoForm(scheduleDoRows, openDoForm) : scheduleDoRows;
            const problem = scheduleDoRowsError(rows);
            if (problem) { setSaveError(t(problem)); return; }
            setScheduleDoRows(rows);
            setScheduleDoForm(null);
            sources = scheduleDoRowsToSources(rows);
        } else {
            // Condition watch — device sources, each with its own band and
            // reminders when it has them, and its own Run. Under ALL every
            // source carries the first one's,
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
                range_cid:                  s.target_type === 'band' ? (s.range_cid ?? null) : null,
                held_seconds:               s.target_type !== 'band' ? (s.held_seconds ?? null) : null,
                fire_mode:                  'change',
                recurring_interval_minutes: s.target_type === 'band' || s.held_seconds ? (s.recurring_interval_minutes ?? null) : null,
                max_repeats:                s.target_type === 'band' || s.held_seconds ? (s.max_repeats ?? null) : null,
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
            saved();
        } catch (err) {
            setSaveError(err.message || t('common.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    // ── Unsaved-changes guard ─────────────────────────────────────────────────
    const watchNow = {
        name: nameValue, description: descriptionValue, mode: editorMode, sources: editSources, sourceLogic,
        modes: selectedModes, scheduleAllows: selectedScheduleAllows,
        scheduleDoRows,
    };
    // An open form counts before its ✓ is tapped (utils/openForm.js).
    const isDirty = open && loaded
        && (sigOf(watchNow) !== loadedSig.current
            || openFormChanged(openSourceForm, canSaveSource)
            || openFormChanged(openDoForm, doFormReady));

    // When the guard blocks an attempted navigation it stashes how to complete it
    // here, so confirming discard performs the SAME move the user made — a plain
    // back-pop, or a full "go Home" — instead of always popping one level.

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal, saved } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        showToast, closeOnSave: true,
        bodyKey: 'watchedit.discard_body',
    });


    // ── Source form renderer ─────────────────────────────────────────────────
    function renderSourceForm() {
        const isNewSource = sourceForm?.mode === 'add';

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
                                label={groups.find(g => g.cluster_group_cid === pickerGroupCid)?.name ?? fromCid(pickerGroupCid).qualified} />
                            : (pickerEpCid || pickerNodeCid)
                                ? (() => {
                                    // Selected service: full location path via the shared
                                    // resolver so the closed watch matches the open picklist
                                    // (the compact When rows keep the minimal suffix); icon from
                                    // the flat service entry.
                                    const svc = watchServices.find(x => x.endpoint_cid === pickerEpCid);
                                    return <ServiceOptionLabel image_key={svc?.image_key}
                                        label={fromCid(pickerEpCid || pickerNodeCid).qualified} />;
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

                    </>
                )}

                {!bulkOnlyForm && sourceType === 'cluster' && (pickerNodeCid || pickerEpCid) && (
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
                    {/* What to know before choosing this event — the adapter
                        says (watchEventNote); worded here. */}
                    {selectedEvent?.note?.every_press && (
                        <span className="font-sm dim">
                            {t('watchedit.hint_every_press', { event: eventLabel(selectedEvent.note.use_event, t) })}
                        </span>
                    )}
                    {selectedEvent && selectedEvent.fields.map(f => f.numeric ? (
                        <NumericCondition key={f.field_id} label={eventFieldLabel(f, t)}
                            op={pickerNumFields[f.field_id]?.op ?? ''}
                            lo={pickerNumFields[f.field_id]?.lo ?? ''}
                            hi={pickerNumFields[f.field_id]?.hi ?? ''}
                            onChange={c => { touchSource(); setPickerNumFields(prev => ({ ...prev, [f.field_id]: c })); }} />
                    ) : (
                        <div className="field" key={f.field_id}>
                            <label className="dim">{eventFieldLabel(f, t)}</label>
                            <button className="sheet-trigger" onClick={() => setFieldSheetId(f.field_id)}>
                                {(pickerFields[f.field_id] ?? []).length > 0
                                    ? <span>{eventFieldValuesText(f, pickerFields[f.field_id], t)}</span>
                                    : <span className="sheet-trigger-placeholder">{t('watchedit.any_value')}</span>}
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                            {/* A person is named only when the device says whose
                                code it was; some ways in name nobody, and a When
                                on a person never fires on those. */}
                            {isWhoField(f) && <span className="font-sm dim">{t('watchedit.hint_who')}</span>}
                        </div>
                    ))}

                    </>
                )}

                {/* The value: a state, or a band of one of the reading's
                    Ranges — one list, the states first. */}
                {!bulkOnlyForm && pickerAttrCid && !selectedEvent && valueSheetOptions.length > 0 && (
                    <div className="field">
                        <label className="dim">{t('common.value')}</label>
                        <button className="sheet-trigger" onClick={() => setValueSheetOpen(true)}>
                            {pickedValueKey
                                ? <span>{pickedValueLabel}</span>
                                : <span className="sheet-trigger-placeholder">{t('common.select_value')}</span>}
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                    </div>
                )}

                {/* A number is watched by its bands: with no Range, say so. */}
                {!bulkOnlyForm && pickerAttrCid && !selectedEvent && needsRange && (
                    <div className="field">
                        <span className="font-sm dim">{t('watchedit.no_range')}</span>
                        {newRangeReading && onOpenRangeEdit && rangesOffered && (
                            <button className="btn font-md text-accent" onClick={openNewRange}>
                                {t('watchedit.new_range')}</button>
                        )}
                    </div>
                )}

                {/* A state its service can time: how long it must last first. */}
                {!bulkOnlyForm && pickedTimeable && (
                    <div className="field">
                        <label className="dim">{t('watchedit.held_for')}</label>
                        <button className="sheet-trigger" onClick={() => setHeldSheetOpen(true)}>
                            <span>{heldText}</span>
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                    </div>
                )}

                {/* A band When: that band alone, or it or worse; and reminders
                    while it — or a held state — stays. */}
                {!bulkOnlyForm && (pickedBand || (pickedTimeable && pickerHeld > 0)) && (
                    <>
                        {pickedBand && canWorse && (
                            <div className="field">
                                <label className="dim">{t('watchedit.when_happens')}</label>
                                <button className="sheet-trigger" onClick={() => setBandOpSheetOpen(true)}>
                                    <span>{bandOpText(pickerBandOp)}</span>
                                    <span className="sheet-trigger-arrow">▾</span>
                                </button>
                            </div>
                        )}
                        <div className="field">
                            <label className="font-sm dim">{t('watchedit.remind_every')}</label>
                            <input className="name-edit" type="number" min="1" step="1"
                                placeholder={t('watchedit.remind_placeholder')}
                                value={pickerRemindEvery} onChange={e => { touchSource(); setPickerRemindEvery(e.target.value); }} style={{ width: 180 }} />
                        </div>
                        {pickerRemindEvery && (
                            <div className="field">
                                <label className="font-sm dim">{t('watchedit.remind_max')}</label>
                                <input className="name-edit" type="number" min="1" step="1"
                                    placeholder={t('watchedit.unlimited')}
                                    value={pickerRemindMax} onChange={e => { touchSource(); setPickerRemindMax(e.target.value); }} style={{ width: 180 }} />
                            </div>
                        )}
                    </>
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
                        onChange={run => { touchSource(); setPickerRun(run); }}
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
                    {sourceForm?.mode === 'edit' && sourceGroupCid(editSources[sourceForm.index] ?? {}) && (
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
                        <button className="btn btn-icon" title={t('common.done')} onClick={saveSourceForm} disabled={!canSaveSource}><CheckIcon /></button>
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
                <SaveButton onSave={saveEditor} ready={canSave && isDirty} saving={saving} />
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
                    <ReasonLine reasonKey={reasonKey} reasonVars={reasonVars} reasonParts={reasonParts} />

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
                            form={scheduleDoForm}
                            onFormChange={setScheduleDoForm}
                            active={active}
                            specialDates={specialDates}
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
                                        {/* The whole row opens the When, the Run lines
                                            beneath its title included. Only the drag
                                            handle stops its own click. */}
                                        <SwipeRow className="item-row pointer"
                                            disabled={!!sourceForm}
                                            onDelete={() => deleteSource(source._key)}
                                            onDisable={isEnabled(source.enabled) ? () => setSourceEnabled(index, false) : undefined}
                                            onEnable={!isEnabled(source.enabled) ? () => setSourceEnabled(index, true)  : undefined}
                                            open={!isEnabled(source.enabled)}
                                            onClick={() => {
                                                if (isEditing) { cancelSourceForm(); }
                                                else if (!sourceForm) { setClosingSourceIndex(null); openEditSourceForm(index); }
                                            }}>
                                            <div className="item-header">
                                                <span className="font-md row-inline gap-sm flex-1">{index + 1}: {sourceIcon(source)}{sourceSummary(source)}{source.target_type === 'band' && source.recurring_interval_minutes ? ` ${t('watchedit.reminds_badge', { min: source.recurring_interval_minutes })}` : ''}</span>
                                                <div className="row-actions">
                                                    {editSources.length > 1 && !sourceForm && (
                                                        <span className="btn btn-icon drag-handle" title={t('common.drag_reorder')}
                                                            onClick={e => e.stopPropagation()}
                                                            onPointerDown={e => onSourceDragDown(e, index)}
                                                            onPointerMove={onSourceDragMove}
                                                            onPointerUp={onSourceDragUp}
                                                            onPointerCancel={onSourceDragCancel}><DragIcon /></span>
                                                    )}
                                                </div>
                                            </div>
                                            {srcBroken && (
                                                <div className="pl-xs">
                                                    <span className="font-sm text-attention">{brokenRefsText([source.target_cid], labeler, t)}</span>
                                                </div>
                                            )}
                                            {/* A band When naming no band: none chosen yet,
                                                or its Range or band since removed. */}
                                            {source.target_type === 'band' && !source.band && (
                                                <div className="pl-xs">
                                                    <span className="font-sm text-attention">{t('watchedit.band_missing')}</span>
                                                </div>
                                            )}
                                            {/* What this When runs, beneath it — the same
                                                nesting as a Do time-frame. Hidden while its
                                                drawer is open (the form holds the editable
                                                copy) and under ALL, where the one Run sits
                                                below the list. */}
                                            {!sharedRun && !showForm && (
                                                <RunPreview run={source.run} routines={routines} emptyLabel={t('watchedit.no_run')} />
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
                    {Modes_.shown && ((modes || []).length > 0 || createMode) && (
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
                                                <ModeGlyph mode={mode} />{mode?.name ?? fromCid(cid).qualified}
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
            <Sheet open={deviceSheetOpen} title={t('watchedit.sheet_device')} options={pickerOptions}
                value={sourceType === 'group' ? pickerGroupCid : pickerEpCid}
                onSelect={v => { touchSource(); onSourceChange(v); }} onClose={() => setDeviceSheetOpen(false)} searchable />
            <Sheet open={attrSheetOpen} title={t('watchedit.sheet_attr')}
                options={sourceType === 'group' ? groupAttrOptions : [...attrOptions, ...eventOptions]} value={pickerAttrCid}
                onSelect={v => { touchSource(); onAttrChange(v); if (sourceType === 'group') setAttrSheetOpen(false); }}
                onClose={() => setAttrSheetOpen(false)} />
            {/* One field's alternatives. Multi-select because the values in a
                field are an OR-set; dismissing keeps what was ticked, so there
                is nothing to commit separately. */}
            <Sheet open={fieldSheetId !== null}
                // Several picks are alternatives — the title says so.
                title={t('watchedit.field_any_of', {
                    field: eventFieldLabel(selectedEvent?.fields.find(f => f.field_id === fieldSheetId), t),
                })}
                options={(() => {
                    const F_ = selectedEvent?.fields.find(f => f.field_id === fieldSheetId);
                    return (F_?.values ?? []).map(v => ({ value: v, label: eventFieldValueLabel(F_, v, t) }));
                })()}
                multiSelect values={pickerFields[fieldSheetId] ?? []}
                onSelect={v => {
                    touchSource();
                    setPickerFields(prev => {
                        const cur  = prev[fieldSheetId] ?? [];
                        const next = cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v];
                        return { ...prev, [fieldSheetId]: next };
                    });
                }}
                onClose={() => setFieldSheetId(null)} onCancel={() => setFieldSheetId(null)} />
            <Sheet open={valueSheetOpen} title={t('watchedit.sheet_value')}
                options={valueSheetOptions} value={pickedValueKey}
                onSelect={v => { touchSource(); onValueChange(v); setValueSheetOpen(false); }}
                onClose={() => setValueSheetOpen(false)} />
            {/* "For at least": applied as the wheels turn; zero fires on entry. */}
            <Sheet open={heldSheetOpen} title={t('watchedit.held_for')}
                onClose={() => setHeldSheetOpen(false)}>
                {heldSheetOpen && (
                    <div className="col gap-sm px-md pb-md">
                        <span className="font-sm dim">{t('watchedit.held_hint')}</span>
                        <DurationPicker value={pickerHeld} maxHours={MAX_WAIT_HOURS}
                            onChange={seconds => { touchSource(); setPickerHeld(seconds); }} />
                    </div>
                )}
            </Sheet>
            <Sheet open={bandOpSheetOpen} title={t('watchedit.when_happens')}
                options={[
                    { value: 'eq',  label: bandOpText('eq') },
                    { value: 'gte', label: bandOpText('gte') },
                ]}
                value={pickerBandOp}
                onSelect={v => { touchSource(); setPickerBandOp(v); setBandOpSheetOpen(false); }}
                onClose={() => setBandOpSheetOpen(false)} />
            <Sheet open={modeSheetOpen} title={t('watchedit.mode_sheet_title')}
                options={[
                    ...(modes || []).map(m => ({ value: m.mode_cid, label: m.name, icon: <ModeGlyph mode={m} /> })),
                    ...newItemOption(ADD_MODE, t('noun.mode'), !!createMode),
                ]} multiSelect
                values={pendingModeCids} onSelect={handlePickMode}
                onClose={commitModeSheet} onCancel={() => setModeSheetOpen(false)} />
            <Sheet open={bulkSheetOpen} title={t('watchedit.choose_several_title')}
                options={bulkOptions} multiSelect values={pendingBulk}
                onSelect={v => setPendingBulk(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
                onClose={commitBulkSheet} onCancel={() => setBulkSheetOpen(false)} />

        </Page>
    );
}
