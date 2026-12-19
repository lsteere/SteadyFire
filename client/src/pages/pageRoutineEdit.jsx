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
//   devices — context for the action service/group picker
//   routines         — full routine list for the run_routine picker
//   favorites, onToggleFavorite — favorite star for the routine
//   onSaved(routine) — persist callback; upserts the routine into the parent list
//   onClose()        — dismiss the page (pop the nav stack)
//   navGuardRef      — ref the page populates while dirty so back-navigation prompts

import { CancelIcon, CheckIcon, DragIcon, FavoriteButton, AddIcon, ModeGlyph, ChosenIcon, RunIcon, serviceImageKey } from '../utils/Icons.jsx';
import SaveButton from '../parts/buttonSave.jsx';
import { deviceOrGroupOption, byDeviceName, ServiceOptionLabel, getWatchIcon, watchImageMaps } from '../parts/deviceComponents.jsx';
import { useState, useRef, useEffect, useId } from 'react';
import { COMMANDS, canRun, formatPascalCase } from '../../../shared/Shared.js';
import { parseId, isGroupCid, isKitCid, TARGET } from '../../../shared/cid.js';
import { toDisplayTemp, fromDisplayTemp, tempUnitLabel } from '../utils/display.js';
import { isSystemRoutine, pickableRoutines, watchKindLabelKey, KIND_LABEL_KEY,
         askableCommandsOn, askableClusters } from '../utils/behavior.js';
import { commandLabel, paramValueLabel, argApplies, isArgShown, argName, argToDisplay, argUnit, COMPOSED_ARG_INPUT_TYPES } from '../utils/args.js';
import { deviceNameFromCid, qualifyLabel, serviceRows, subsystemName, comparisonWords, brokenRefsText } from '../utils/labels.js';
import { comparisonText } from '../../../shared/Severity.js';
import { newKey, noisemakerIn, kitOfMember } from '../utils/helpers.js';
import { AUTO_NAME_PREFIX, enabledFlag, isEnabled } from '../../../shared/Utils.js';
import { useDragReorder } from '../hooks/useDragReorder.js';
import styles from './pageRoutineEdit.module.css';
import Page         from '../parts/page.jsx';
import AutoNameFields from '../parts/inputAutoName.jsx';
import IconPicker     from '../parts/pickerIcon.jsx';
import ScheduleAllowPicker from '../parts/pickerScheduleAllow.jsx';
import MessageInput   from '../parts/inputMessage.jsx';
import Sheet from '../parts/sheet.jsx';
import SheetSound from '../parts/sheetSound.jsx';
import ConditionSheets from '../parts/sheetConditions.jsx';
import { TokenScopeContext } from '../context/TokenScopeContext.js';
import { BLOCK, STEP, STOP_WITH_ERROR, stopMessage, opensBlock, blockStructure, invalidBlocksReason, TEST_KIND,
         repeatSpec, invalidRepeatReason, repeatLimits, mayRunInParallel } from '../../../shared/RoutineBlocks.js';
import { offeredSubsystems, SUBSYSTEM_STATES } from '../../../shared/Subsystems.js';
import EditorFooter, { ImpactList } from '../parts/editorFooter.jsx';
import DisabledBanner  from '../parts/bannerDisabled.jsx';
import ReasonLine     from '../parts/reasonLine.jsx';
import LinkRow        from '../parts/rowLink.jsx';
import SwipeRow from '../parts/rowSwipe.jsx';
import { useSlideGroups } from '../hooks/useSwipeRow.js';
import { blockSlides, blockFollow } from '../utils/blockSlides.js';
import { AskableArg } from '../parts/inputArg.jsx';
import AskMark from '../parts/askMark.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import { FieldInfo } from '../parts/configComponents.jsx';
import RoutineValueField, { useRoutineRun } from '../parts/routineValue.jsx';
import RunButton from '../parts/buttonRun.jsx';
import { PARAM_MARK, isMark, marksCommand, marksTarget, routineDisplayName, questionOf, routineQuestion, withAnswerType } from '../../../shared/RoutineParam.js';
import { NOTIFY_CHANNELS, usesSpeaker, needsMessage, needsAudience, playArgApplies,
         notifyProblem, normalizeAudience, soundArg, playArgsOf, isSoundArg, AUDIENCE_EVERYONE,
         AUDIENCE_ROLE_PREFIX, AUDIENCE_USER_PREFIX } from '../../../shared/Notify.js';
import { openFormChanged, openFormOnSave } from '../utils/openForm.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { stopRun }   from '../utils/runReport.js';
import { useT }      from '../context/I18nContext.jsx';
import { useUser }   from '../context/UserContext.js';
import { useFeature, useModesOffer } from '../hooks/useFeature.js';
import { useLabel }  from '../context/LabelContext.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';

const { COMMAND_GET_ARG_SCHEMA, ROUTINE_GET_ENDPOINT_ACTIONS, ROUTINE_GET_GROUP_ACTIONS, ROUTINE_GET_INVOKERS } = COMMANDS;

// ── Helpers ───────────────────────────────────────────────────────────────────

// Translation keys for stored action types (resolved with t() at each use).
const ACTION_TYPE_LABEL_KEYS = {
    [STEP.COMMAND]:           'routineedit.type_control',
    [STEP.WRITE_ATTRIBUTE]:   'routineedit.type_control',  // same label — kind is the internal fork
    [STEP.DELAY]:             'routineedit.type_delay',
    [STEP.RUN_ROUTINE]:       'routineedit.type_run_routine',
    [STEP.NOTIFY]:            'routineedit.type_notify',
    // set_mode / clear_mode share one "Change Mode" picker entry (value
    // 'set_mode'); the "Clear active mode" sentinel row forks to clear_mode at save.
    [STEP.SET_MODE]:          'routineedit.type_set_mode',
    [STEP.CLEAR_MODE]:        'routineedit.type_set_mode',
    // The block markers (migration 3007). Else and End are never PICKED — an
    // If brings its End with it, and its form offers the Else.
    [BLOCK.IF]:        'routineedit.type_if',
    [BLOCK.ELSE]:      'routineedit.type_else',
    [BLOCK.END]:       'routineedit.type_end',
    // Same rule: a Repeat brings its End Repeat with it.
    [BLOCK.REPEAT]:     'routineedit.type_repeat',
    [BLOCK.END_REPEAT]: 'routineedit.type_end_repeat',
    [STOP_WITH_ERROR]: 'routineedit.type_stop_with_error',
};

// Types shown in the action type picker. "Send a Message" was retired — App
const ACTION_TYPE_OPTIONS = [
    STEP.COMMAND, STEP.DELAY, STEP.RUN_ROUTINE, STEP.NOTIFY, STEP.SET_MODE, BLOCK.IF, BLOCK.REPEAT, STOP_WITH_ERROR,
];

// The System Settings › User Interface › Features switch that offers each advanced type. Stop with
// Error rides with Run Another Routine: failing a caller only means something
// when a routine has one. Change Mode answers to useModesOffer's `shown`, not
// to the bare switch.
const FEATURE_OF_TYPE = {
    [STEP.RUN_ROUTINE]: 'run_routine',
    [STEP.SET_MODE]:    'modes',
    [STOP_WITH_ERROR]: 'run_routine',
    [BLOCK.IF]:        'routine_conditions',
    [BLOCK.REPEAT]:    'routine_repeat',
};

/**
 * Which block each step sits inside — BLOCK.IF, BLOCK.REPEAT or null — so the
 * list can indent it and the form knows what it may quote. The marker rows
 * themselves stay at the left edge. Blocks do not nest (see
 * shared/RoutineBlocks.js), so there is only ever one level.
 */
function insideBlock(actions) {
    let inside = null;
    return (actions || []).map(a => {
        if (opensBlock(a)) { inside = a.action_type; return null; }
        if (a.action_type === BLOCK.END || a.action_type === BLOCK.END_REPEAT) { inside = null; return null; }
        if (a.action_type === BLOCK.ELSE) return null;
        return inside;
    });
}

/**
 * One If test as a sentence: "Front Door — Contact State is Closed",
 * "Mode is Away", "Voice is Up".
 */
function conditionSentence(c, { groups, modes, labelFor, devices }, t) {
    const op = comparisonWords(t)(c.comparison_operator ?? 'eq');
    const who = () => {
        const base = (c.target_cid || '').split(':')[0];
        if (isGroupCid(base)) return (groups || []).find(g => g.cluster_group_cid === base)?.name ?? labelFor?.(base)?.qualified ?? '';
        const parsed = labelFor?.(c.target_cid);
        return qualifyLabel(parsed?.label || deviceNameFromCid(c.target_cid, devices), parsed?.location);
    };
    const members = c.member_match ? ` (${t(`condition.members_${c.member_match}`)})` : '';

    switch (c.test_kind) {
        case TEST_KIND.ATTRIBUTE: {
            const reading = c.attribute_name ? ` ${formatPascalCase(c.attribute_name)}` : '';
            const said = comparisonText(c.comparison_operator ?? 'eq', c.internal_value, c.threshold_value, comparisonWords(t));
            return `${who()}${reading} ${said}${members}`;
        }
        case TEST_KIND.ONLINE:
            return `${who()} ${t(c.internal_value === 'offline' ? 'condition.is_offline' : 'condition.is_online')}${members}`;
        case TEST_KIND.MODE: {
            const mode = (modes || []).find(m => m.mode_cid === c.target_cid)?.name ?? '?';
            return `${t('condition.mode')} ${op} ${mode}`;
        }
        case TEST_KIND.MODE_FROM:
        case TEST_KIND.MODE_TO:
            return modeSwitchSentence(c.test_kind, c.comparison_operator, c.target_cid, modes, t);
        case TEST_KIND.SUBSYSTEM:
            return `${subsystemName(c.subsystem_key, t)} ${op} ${t(`serverconfig.state_${c.internal_value}`)}`;
        default:
            return '?';
    }
}

/**
 * A mode switch test as a sentence: "Switching from Away", "Not switching to
 * No mode". Also the op sheet's two choices, so the picker offers exactly the
 * sentence the list will show.
 */
function modeSwitchSentence(kind, op, target_cid, modes, t) {
    const mode = target_cid == null
        ? t('condition.no_mode')
        : (modes || []).find(m => m.mode_cid === target_cid)?.name ?? '?';
    const end = kind === TEST_KIND.MODE_FROM ? 'from' : 'to';
    return `${t(op === 'ne' ? `condition.not_switching_${end}` : `condition.switching_${end}`)} ${mode}`;
}

// Sentinel mode-picker value for a mode switch test's "no mode" end (stored as
// a NULL target_cid).
const NO_MODE = '__no_mode__';

// ⚠ THE CHANNEL LIST AND ITS RULES LIVE IN shared/Notify.js, not here. The
// executor reads the same ones, so what the form OFFERS and what the server
// SENDS cannot drift — which is the failure this whole action was merged to
// stop. Import them; do not restate them.

// Sentinel mode-picker value: deactivate the current mode with no replacement
// (stored as a clear_mode action rather than set_mode).
const CLEAR_MODE = '__clear_mode__';

// The columns one If test is saved with — everything else on the row (the
// reading's display name, the keys it was loaded under) is for showing.
function testFields(c) {
    return {
        test_kind:           c.test_kind,
        target_cid:          c.target_cid ?? null,
        target_type:         c.target_type ?? null,
        subsystem_key:       c.subsystem_key ?? null,
        comparison_operator: c.comparison_operator ?? 'eq',
        internal_value:      c.internal_value ?? null,
        threshold_value:     c.threshold_value ?? null,
        member_match:        c.member_match ?? null,
    };
}

// The fields one step is saved with — everything else on the row (its type
// stamps, display names, keys) is for showing. ★ ONE LIST FOR THE SAVE AND THE
// DIRTY SIGNATURE: each used to list the fields itself, and 3071 added
// annunciator_cid to neither, so every Save wiped each Tell Someone step's
// speaker and a speaker change alone left Save greyed out.
function stepFields(a) {
    return {
        action_type:          a.action_type,
        target_cid:           a.target_cid           ?? null,
        command:              a.command              ?? null,
        // Every argument as one plain object (3074): a command's, a Tell
        // Someone step's Play arguments, a write's `value`.
        args:                 a.args                 ?? {},
        attribute_id:         a.attribute_id         ?? null,
        repeat_times:         a.repeat_times         ?? null,
        repeat_seconds:       a.repeat_seconds       ?? null,
        delay_ms:             a.delay_ms             ?? null,
        target_routine_cid:   a.target_routine_cid   ?? null,
        annunciator_cid:      a.annunciator_cid      ?? null,
        // A Run Routine step's answer to the routine it calls (3072).
        answer:               a.answer,
        // A Tell Someone step's settings (3073); absent on every other step.
        ...(a.action_type === STEP.NOTIFY ? {
            channels:        a.channels ?? [],
            audience:        a.audience ?? [],
        } : {}),
        // The sentence a Tell Someone step says or a Stop with error stops with.
        message:              a.message              ?? null,
        on_error:             a.on_error             ?? 'continue',
        enabled:              enabledFlag(a.enabled),
        is_parallel:          a.is_parallel ? 1 : 0,
        ...(a.action_type === BLOCK.IF ? {
            condition_match: a.condition_match === 'any' ? 'any' : 'all',
            conditions:      (a.conditions || []).map(testFields),
        } : {}),
    };
}

// What a stored command or write step was set to, in the shape the restore
// paths match against: a write's attribute and value, a command's arguments.
function storedSettings(a) {
    return a.action_type === STEP.WRITE_ATTRIBUTE
        ? { attribute_id: a.attribute_id ?? undefined, value: a.args?.value }
        : (a.args ?? {});
}

// askableCommandsOn / askableClusters — WHICH COMMANDS A CALLER MAY BE ASKED TO
// NAME — live in utils/behavior.js, because the run picker's "?" quick action
// asks the identical question of the identical payload. Do not restate them.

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
function actionSummary(action, devices, routines, groups, modes, { labelFor = null, deviceFirst = false, audienceOptions = [], settings = null, soundNames = null } = {}, t) {
    function targetLabel() {
        if (action.target_cid?.startsWith('Group.')) {
            return (groups || []).find(g => g.cluster_group_cid === action.target_cid)?.name ?? labelFor?.(action.target_cid)?.qualified ?? '';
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
        case STEP.WRITE_ATTRIBUTE: {
            // ⚠ THE STORED NUMBER IS NOT THE ONE TO PRINT. A setpoint is kept in
            // the system's units, so a value entered as 71 °F is stored as
            // 21.666… and String() would put the whole float on the row.
            // `attr_type` rides on the action for exactly this (the server has
            // the dictionary; the user's unit is only known here).
            const attrName = toWords(action.command || 'Attribute');
            const value    = action.args?.value;
            const dispVal  = value === undefined ? '?'
                           : action.attr_type === 'temperature' && typeof value === 'number'
                               ? `${Math.round(toDisplayTemp(value, settings))}${tempUnitLabel(settings)}`
                               : String(value);
            return compose(t('routineedit.summary_set', { attr: attrName }), dispVal);
        }
        case STEP.COMMAND: {
            // A marked command IS the "?" — the row reads "Front Door — ?", and
            // the caller's choice fills it in wherever the routine is named.
            const cmd     = marksCommand(action) ? PARAM_MARK
                          : commandLabel(action.command || PARAM_MARK, t);
            // ⚠ THE ROW MUST NOT SAY WHAT THE FIELD DOES NOT. A transition of 0
            // is the absence of one — it is what the save path stores for a fade
            // nobody asked for — so a row that printed "Transition: 0s" would
            // report a decision on every color and brightness step on the
            // server. A fade the user actually typed is worth the words.
            const entries = Object.entries(action.args ?? {})
                .filter(([k, v]) => !(k === 'transition_ms' && !v));
            const paramStr = entries.map(([k, v]) => {
                // ⚠ THE STORED NUMBER IS NOT THE ONE TO PRINT — the same rule
                // write_attribute states above, and for the same reason. A Level
                // is stored 0-254 and a color temperature in mireds; the type
                // rides on the action (param_types) because the unit belongs to
                // the ARGUMENT, and its descriptor is only fetched when a step
                // is actually opened.
                const Arg_ = { name: k, input_type: action.param_types?.[k]
                                                 ?? COMPOSED_ARG_INPUT_TYPES[k] ?? null };
                const label = argName(k, t);
                if (v && typeof v === 'object') {
                    // Two composed values, each named by its SHAPE rather than by
                    // the argument it arrived under: a curve, and a color the
                    // adapter offered as one control over hue and saturation.
                    if (Array.isArray(v.curve))  return `${label}: ${t('curve.mode_by_time')}`;
                    if (v.hue_deg != null)       return `${label}: ${Math.round(v.hue_deg)}°, ${Math.round(v.sat_pct)}%`;
                    return `${label}: ${JSON.stringify(v)}`;
                }
                // A sound is stored as its cid; the row says its name.
                if (soundNames?.has(v)) return `${label}: ${soundNames.get(v)}`;
                return `${label}: ${argToDisplay(Arg_, v, settings)}${argUnit(Arg_, settings)}`;
            }).join(', ');
            return compose(cmd, paramStr);
        }
        case STEP.DELAY: {
            const s = (action.delay_ms ?? 0) / 1000;
            return t('routineedit.summary_wait', { count: s });
        }
        case STEP.RUN_ROUTINE: {
            // This row's answer is the called routine's "?", so the row names
            // what it will actually run: "Run Cool To (?=73)".
            const target = routines?.find(r => r.routine_cid === action.target_routine_cid);
            const name   = target
                ? routineDisplayName(target.name, !!target.is_parameterized,
                                     paramValueLabel(action.answer, t, settings, target.param_type, target.param_options))
                : (labelFor?.(action.target_routine_cid)?.qualified ?? '?');
            return t('routineedit.summary_run', { name });
        }
        case STEP.NOTIFY: {
            // The MESSAGE is deliberately absent from this line. It is the
            // step's own now, but a summary that prints the whole sentence stops
            // being a summary — the row already sits above the form that shows
            // it, and the routine's list would become a wall of prose.
            const list = action.channels ?? [];
            const channel = list.map(c => t(`routineedit.channel_${c}`, {}) || c).join(' + ') || '?';
            // An app-only step stores no audience because it has none — say
            // "everyone" rather than printing a default nothing chose.
            const audience = !list.includes('email')
                ? t('routineedit.audience_everyone')
                : (action.audience?.length
                    // ⚠ RESOLVED THROUGH THE PICKER'S OWN OPTIONS, never by
                    // slicing the token. 'user:User.019de…' would otherwise put
                    // a cid in front of a person, which is the one thing a name
                    // may never contain.
                    ? action.audience.map(a =>
                        audienceOptions.find(o => o.value === a)?.label
                        ?? (a.startsWith(AUDIENCE_ROLE_PREFIX) ? a.slice(AUDIENCE_ROLE_PREFIX.length) : '?')
                      ).join(', ')
                    : t('routineedit.audience_everyone'));
            return t('routineedit.summary_notify', { channel, audience });
        }
        case STEP.SET_MODE: {
            // Asking, so the row names the QUESTION — "Change mode: ?" — the same
            // way a marked command's row does. The answer belongs to whoever
            // links this routine, and naming a mode here would promise one.
            if (marksTarget(action)) return t('routineedit.summary_set_mode', { name: PARAM_MARK });
            const target = (modes || []).find(m => m.mode_cid === action.target_cid);
            return t('routineedit.summary_set_mode', { name: target?.name ?? labelFor?.(action.target_cid)?.qualified ?? '?' });
        }
        case STEP.CLEAR_MODE:
            return t('routineedit.summary_clear_mode');
        case BLOCK.IF: {
            const tests = (action.conditions || [])
                .map(c => conditionSentence(c, { groups, modes, labelFor, devices }, t));
            return t(action.condition_match === 'any' ? 'routineedit.summary_if_any' : 'routineedit.summary_if_all',
                     { tests: tests.join(' · ') || '?' });
        }
        case BLOCK.ELSE: return t('routineedit.summary_else');
        case BLOCK.END:  return '';
        case BLOCK.REPEAT: {
            const Spec_ = repeatSpec(action);
            if (!Spec_) return '?';
            return Spec_.times != null
                ? t('routineedit.summary_repeat_times', { count: Spec_.times })
                : t('routineedit.summary_repeat_seconds', { count: Spec_.seconds });
        }
        case BLOCK.END_REPEAT: return '';
        // Unlike Tell Someone's, this message IS the step — the reason the
        // routine stops is what a reader of the list needs to see.
        case STOP_WITH_ERROR:
            return t('routineedit.summary_stop_with_error', { message: stopMessage(action) || '?' });
        default: return action.action_type ?? t('routineedit.unknown_action');
    }
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function RoutineEditPage({
    open, auto, send, showToast, devices, routines, favorites, onToggleFavorite, onSaved, onClose, onDeleted, navGuardRef, hideWatches = false,
    // Soft anchor: when a routine is authored from a service's "Control" lens,
    // open the first action pre-targeted to that service (endpoint_cid) so the
    // user only picks the command — the routine then acts on the service, which
    // is what makes it show up under that service's Control lens.
    presetTarget = null,
    // "＋ New …" picker flows. `active` is the pane-active flag from renderPage;
    // the return effects only fire when this page is back on top.
    active,
    onCreateSchedule, onOpenSchedule, newScheduleId, onConsumeNewSchedule,
    // Where each kind of "Run by" row is AUTHORED — tapping one opens the record
    // that holds the link, not the thing it acts on. A watch row edits that watch
    // (not the service it happens to listen to); a mode row its select/deselect
    // list; a caller row that routine's own steps.
    onOpenWatchEdit,
    onOpenModeEdit,
    onOpenRoutineEdit,
}) {
    const { t } = useT();
    const labeler = useLabel();
    const { fromCid, service: labelService } = labeler;
    const { user, settings } = useUser();
    // From this editor's own MODE_GET_ALL (below). TRUE until it answers: hiding
    // modes in use is the harmful way to be wrong.
    const [modesInUse, setModesInUse] = useState(true);
    const offers = {
        modes:              useModesOffer(modesInUse).shown,
        run_routine:        useFeature('run_routine'),
        routine_conditions: useFeature('routine_conditions'),
        routine_repeat:     useFeature('routine_repeat'),
        routine_parameters: useFeature('routine_parameters'),
    };
    const severity = useSeverity();
    const isNew = !auto?.routine_cid;

    // The page's own edge, tinted from the SAME resolution the card in the list
    // uses — so a broken routine does not go quiet the moment it is opened.
    // Suppressed while new: a record still being built has nothing wrong with it
    // yet, and coloring the page the user is mid-way through filling in reports
    // their unfinished work as a fault.
    const { level: sevLevel, reasonKey, reasonVars, reasonParts } = severity.forRecord(isNew ? null : auto, devices, routines);

    // ── Self-loaded picker context ───────────────────────────────────────────
    // Watches (for the Run by rows' names and icons) and groups (for the action
    // device/group picker) load on open.
    const [watches, setWatches] = useState([]);
    const [groups,   setGroups]   = useState([]);
    const [modes,    setModes]    = useState([]);   // for the Change Mode action picker

    // Representative service icon per group, and resolved image per service.
    // Shared by the action picker and the Run by watch icons.
    const { groupImageByCid, serviceImageByEp } = watchImageMaps(devices);

    // Flat action-target list: ONE entry per commandable SERVICE (labelled
    // "Service (Location)" via the shared resolver) plus each commandable group.
    // The picker selects a service directly — no device→service two-step — so every
    // option matches the resolved labels in the action summaries and elsewhere.
    const routineSources = (() => {
        const out = serviceRows(devices, {
            label:    labelService,
            imageKey: serviceImageKey,
            include:  s => s.has_commands,
            kits:     true,
        });
        for (const g of (groups || [])) {
            if (!g.has_commands) continue;
            out.push({ is_group: true, cluster_group_cid: g.cluster_group_cid, name: g.name, image_key: groupImageByCid.get(g.cluster_group_cid) ?? null });
        }
        return out.sort(byDeviceName);
    })();

    // What an If can test. A READING needs a service with watchable
    // attributes — the same filter the watch editor's sources use, since a
    // test reads exactly the way a watch source does. REACHABILITY is asked of
    // any service at all. Every group is offered to both; a group's test asks
    // whether every member or any one must pass.
    const ifGroupRows = (groups || []).map(g => ({
        is_group: true, cluster_group_cid: g.cluster_group_cid, name: g.name,
        image_key: groupImageByCid.get(g.cluster_group_cid) ?? null,
    }));
    // A kit stands in for its members as a READING (§5.5) — but not for
    // reachability: a kit has no online state of its own, so that question
    // still names the members.
    const ifReadOptions = [
        ...serviceRows(devices, { label: labelService, imageKey: serviceImageKey, include: s => s.has_watch_attrs, kits: true }),
        ...ifGroupRows,
    ].sort(byDeviceName).map(deviceOrGroupOption);
    const ifReachOptions = [
        ...serviceRows(devices, { label: labelService, imageKey: serviceImageKey }),
        ...ifGroupRows,
    ].sort(byDeviceName).map(deviceOrGroupOption);

    // ── Editor state ─────────────────────────────────────────────────────────
    const [editAuto,    setEditAuto]    = useState(isNew ? auto : null);
    // In flight when the page opened (routine.get's `running`): { doing } — the
    // strip with Stop, for a run stuck on a step that will never finish.
    const [runningNow,  setRunningNow]  = useState(null);
    const [editActions, setEditActions] = useState([]);

    // Enabled is held locally, not read off the `auto` prop at save time: the
    // in-editor toggle writes through immediately (ROUTINE_TOGGLE), so the prop
    // goes stale and saving would silently re-enable a just-disabled routine.
    // Refreshed from the server's copy by the load effect below.
    const [enabled, setEnabled] = useState(isEnabled(auto?.enabled));

    // From the one app-wide counter (see newKey) — a per-mount ref restarts each
    // time this editor opens while the rows it keyed are still in state.
    const nextActionKey = () => newKey('ak');

    // ── Run by ─────────────────────────────────────────────────────────────
    // Everything that starts this routine: the watches that fire it, the modes
    // whose select/deselect list names it, and the routines that call it as a
    // step. All three links are authored on the OTHER record, so there is
    // nothing to buffer and nothing to save — the row's job is to say who, and
    // to go there.
    const [watchInvokers,     setWatchInvokers]     = useState([]);
    const [modeInvokers,      setModeInvokers]      = useState([]);
    // A mode runs this routine, directly or down a Run Routine chain — the only
    // routines whose If can ask which mode a switch is leaving or entering.
    const [runByModeSwitch,   setRunByModeSwitch]   = useState(false);
    const [routineInvokers,   setRoutineInvokers]   = useState([]);

    // ── Allow schedule state ───────────────────────────────────────────────
    // WHEN the routine may run, as opposed to WHO asks (Run by).
    // Saved with the routine rather than written through, so it follows Save and
    // Cancel like every other field on this page.
    // Rows, not bare cids: each attachment carries its own switch
    // (routine_mod.enabled, migration 2086), so holding one suspends the gate on
    // this routine without touching the schedule or any other record using it.
    const [selectedScheduleAllows, setSelectedScheduleAllows] = useState([]);

    // ── Action form state ────────────────────────────────────────────────────
    const [actionForm,           setActionForm]           = useState(null);
    const [closingActionIndex,   setClosingActionIndex]   = useState(null);
    // The form still open: one sliding shut has been cancelled already.
    const openActionForm = closingActionIndex === null ? actionForm : null;
    const [actionTypeSheetOpen,  setActionTypeSheetOpen]  = useState(false);
    const [deviceSheetOpen,      setDeviceSheetOpen]      = useState(false);
    const [actionSheetOpen,      setActionSheetOpen]      = useState(false);
    const [attrValueSheetOpen,   setAttrValueSheetOpen]   = useState(false);
    const [routineSheetOpen,     setRoutineSheetOpen]     = useState(false);
    const [onErrorSheetOpen,         setOnErrorSheetOpen]         = useState(false);
    const dontWaitId = useId();
    const [repeatBySheetOpen,        setRepeatBySheetOpen]        = useState(false);
    const [modeSheetOpen,            setModeSheetOpen]            = useState(false);
    // The If form's test walk: which sheet is up, and the test being built.
    // Device readings hand over to the shared ConditionSheets ('attribute').
    const [testSheet,  setTestSheet]  = useState(null);
    const [testDraft,  setTestDraft]  = useState({});
    // The test being CHANGED — { index, test } — or null while adding one. The
    // walk is the same either way; this decides where its answer lands and
    // which choices each sheet shows as already made.
    const [editingTest, setEditingTest] = useState(null);
    const wasTest = editingTest?.test ?? {};
    const [matchSheetOpen, setMatchSheetOpen] = useState(false);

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
    const [soundNames,       setSoundNames]       = useState(null);
    const [soundMax,         setSoundMax]         = useState(30);
    // Which list a "＋ New sound…" was picked from — 'notify' (a Tell Someone
    // speaker) or 'command' (a Play step) — while its sheet is open.
    const [newSoundFor,      setNewSoundFor]      = useState(null);
    // Channels this SERVER cannot deliver on, { channel: reason }, from the same
    // response the annunciator list arrives in. A hint beside the buttons, never
    // a gate on Save — see the note on the server side.
    const [deadChannels,     setDeadChannels]     = useState({});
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
    // On a kit each action is worded by its OWN member's type, which the
    // server sends with it (`endpoint_type_name`); the kit's type says nothing
    // about a member's commands.
    function actionLabel(action) {
        return action.kind === 'command'
            ? commandLabel(action.action_name, t, action.endpoint_type_name ?? pickedTypeName)
            : formatPascalCase(action.action_name);
    }

    // What tells two same-named actions apart: on a kit, the member's own
    // service name; on one service, the cluster each belongs to.
    const actionQualifier = action => action?.member_name ?? formatPascalCase(action?.cluster_name ?? '');

    // Block lines slide as one — see blockSlides.js.
    const { groups: slideGroups, report: reportSlide } = useSlideGroups();

    // ── Drag reorder ─────────────────────────────────────────────────────────
    const { onPointerDown: onActionDragDown, onPointerMove: onActionDragMove, onPointerUp: onActionDragUp, onPointerCancel: onActionDragCancel, getRowStyle: getActionRowStyle } = useDragReorder(
        'action-row',
        (from, to) => {
            const arr = [...editActions];
            const [item] = arr.splice(from, 1);
            arr.splice(to, 0, item);
            // A drop that would put an End above its If, or an Else outside
            // one, is refused rather than saved — the row springs back, and the
            // blocks keep meaning what the user built.
            if (blockStructure(arr).problem) return;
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
        setEnabled(isEnabled(result.enabled));
        onSaved?.({ ...auto, enabled: result.enabled });
    }

    // Ends the run the strip above names — the chain it is part of, and any
    // mode switch it was making (routine.stop).
    async function stopRunning() {
        if (await stopRun(auto.routine_cid, { send, t, showToast })) setRunningNow(null);
    }

    // ── Open / close editor ───────────────────────────────────────────────────

    async function saveEditor() {
        const onSave = openFormOnSave(openActionForm, actionFormReady());
        if (onSave === 'refuse') { showToast?.(t('routineedit.finish_action')); return; }
        const currentActions = onSave === 'keep' ? saveActionForm() : editActions;
        // Name and description go up exactly as shown. A blank field, or one
        // the Auto toggle has marked, hands the wording to the server, which derives it
        // from the actions just saved and returns what it stored — so an edited
        // routine can never keep a stale auto name. See shared/Utils.js
        // (AUTO_NAME_PREFIX) and server AutoName.js.
        const name = nameValue.trim();
        const description = descValue.trim();
        const actions = currentActions.map(stepFields);
        try {
            let cid = auto.routine_cid;
            // The response carries the text as STORED — derived when the field
            // was auto, as typed when it was not — so the list reflects the row
            // without a re-fetch.
            let stored;
            if (cid) {
                stored = await send(COMMANDS.ROUTINE_UPDATE, { routine_cid: cid, name, description, icon: iconValue, enabled: enabledFlag(enabled), actions, schedule_allow_cids: selectedScheduleAllows });
            } else {
                stored = await send(COMMANDS.ROUTINE_CREATE, { name, description, icon: iconValue, actions, schedule_allow_cids: selectedScheduleAllows });
                cid = stored.routine_cid;
            }
            // Server-derived, like name/description: everything about this
            // routine's QUESTION — whether it asks, what KIND of value, and the
            // key an answer that names a record is read back through. Carried
            // through because the upserted object IS the list entry every other
            // surface reads.
            //
            // ⚠ SPREAD, NEVER RESTATED. This named is_parameterized alone and
            // left param_type and param_options behind, so a run list printed a
            // mode ANSWER as its raw cid — a cid in front of a person — until the
            // next full refetch. Same rule, same reason, as ensureQuickRoutine in
            // pageWatchEdit.jsx: the fields a caller cannot compute are the
            // server's to enumerate, not this one's.
            const { routine_cid: _cid, name: _name, description: _desc, ...Param_ } = stored ?? {};
            onSaved({ ...auto, routine_cid: cid,
                name:        stored?.name        ?? name,
                description: stored?.description ?? description,
                ...Param_,
                // Sent, not echoed: the icon is exactly what was chosen here, so
                // the upsert carries it rather than waiting for a refetch — the
                // Home tile is drawn from this same list entry.
                icon: iconValue,
                enabled: enabledFlag(enabled), actions: currentActions, action_count: currentActions.length });
        } catch (e) {
            // A refused Save stays, with the reason — this used to swallow it
            // and close, losing the edit unexplained.
            showToast?.(e?.message || t('common.save_failed'));
            return;
        }
        saved();
    }

    // Signature of the loaded routine, captured on load for dirty detection.
    const loadedSig = useRef('');
    // Takes the gate ROWS, not their cids: holding one changes no membership, so
    // a cid-only signature would call that edit "no change" and let the user
    // walk away from it unprompted.
    function allowSig(list) {
        return (list || []).map(a => `${a.cid}:${enabledFlag(a.enabled)}`).sort().join(',');
    }
    function actionsSig(list) {
        return JSON.stringify((list || []).map(stepFields));
    }

    // Load the routine (and what runs it) whenever the page opens or the
    // edited routine changes, and self-load the watch/group context.
    useEffect(() => {
        if (!open || !auto) return;
        let cancelled = false;
        // watch.getAll needs watch.author, but this editor opens on
        // routine.author — so an author without the watch capability would ask
        // on every open and have the refusal swallowed.
        if (canRun(user, COMMANDS.WATCH_GET_ALL)) {
            send(COMMANDS.WATCH_GET_ALL).then(r => !cancelled && setWatches(r.watches || [])).catch(() => {});
        }
        send(COMMANDS.GROUP_GET_ALL).then(r => !cancelled && setGroups(r.groups || [])).catch(() => {});
        send(COMMANDS.MODE_GET_ALL).then(r => {
            if (cancelled) return;
            setModes(r.modes || []);
            setModesInUse(r.in_use !== false);
        }).catch(() => {});
        // Everything that can be told to Play — the server answers "can it
        // sound?" from the cluster's own Play declaration, so this list never
        // needs a device type written down here.
        annunciatorListRef.current = send(COMMANDS.NOTIFICATION_ANNUNCIATOR_LIST);
        annunciatorListRef.current
            .then(r => {
                if (cancelled) return;
                setAnnunciators(r.targets || []);
                setDeadChannels(r.not_working_channels || {});
            })
            // A rejected promise left in the ref would deny every later Play
            // schema the '@speaker' resolution it awaits. Dropped so the next
            // ask re-requests instead of re-failing.
            .catch(() => { annunciatorListRef.current = null; });
        // A step stores its sound as a cid; the step rows print its name.
        send(COMMANDS.NOTIFICATION_SOUND_LIST)
            .then(r => {
                if (cancelled) return;
                setSoundNames(new Map((r.sounds || []).map(s => [s.sound_cid, s.name])));
                if (r.max_seconds) setSoundMax(r.max_seconds);
            })
            .catch(() => {});
        // Who an email can name. ⚠ ROLES ARE DERIVED FROM THE PEOPLE WHO HOLD
        // THEM, not listed separately, which answers two things at once: a role
        // nobody holds is an audience of nobody, and the `ai` role disappears
        // along with the AI account rather than needing a rule of its own.
        // Mailing the agent that edits the server is not an audience.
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
            setRunningNow(full.running ?? null);
            setNameValue(full.name || '');
            setDescValue(full.description ?? AUTO_NAME_PREFIX);
            setEnabled(isEnabled(full.enabled));
            setIconValue(full.icon ?? null);
            setEditActions(sorted);
            setActionForm(null);
            const allows = (full.schedule_allow_modifier || []).map(a => ({ cid: a.schedule_allow_cid, enabled: enabledFlag(a.enabled) }));
            setSelectedScheduleAllows(allows);
            loadedSig.current = `${(full.name || '').trim()}|${(full.description ?? AUTO_NAME_PREFIX).trim()}|`
                + `${full.icon ?? ''}|${allowSig(allows)}|${actionsSig(sorted)}`;

            // Everything that runs this routine, in one ask. Every link is
            // authored on the other record, so it is read once and shown as it
            // is — see the "Run by" section.
            if (full.routine_cid) {
                try {
                    const r = await send(ROUTINE_GET_INVOKERS, { routine_cid: full.routine_cid });
                    if (!cancelled) {
                        setWatchInvokers(r.watches || []);
                        setModeInvokers(r.modes || []);
                        setRunByModeSwitch(!!r.run_by_mode_switch);
                        setRoutineInvokers(r.routines || []);
                    }
                } catch {}
            }
            if (cancelled) return;

            // Soft anchor for a Control-authored routine: open an action form
            // pre-targeted to the service (or group) so the user only picks the
            // command. Route through onPickerNodeChange so a group cid and a
            // service endpoint_cid both resolve the same correct way.
            if (isNew && presetTarget) {
                setActionForm({ mode: 'add', index: null, draft: { ...blankDraft(), action_type: STEP.COMMAND }, dirty: false });
                await onPickerNodeChange(presetTarget);
                if (cancelled) return;
                setActionForm(prev => ({ ...prev, dirty: false }));
            }
        })();
        return () => { cancelled = true; };
    }, [open, auto?.routine_cid]); // eslint-disable-line react-hooks/exhaustive-deps

    // One "Run by" row — a watch, a mode, or a routine that calls this one.
    function invokerRow(key, icon, name, labelKey, onOpen) {
        return <LinkRow key={key} icon={icon} name={name} labelKey={labelKey} onOpen={onOpen} />;
    }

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

    function deleteAction(key) {
        // By KEY and against the latest list: the swipe commits from a timer
        // after the cancel window, when indexes (and this render's list) may
        // be stale — a pending empty Else whose If goes first must not take
        // whatever step slid into its old position.
        // An If goes with its Else and End, and the steps inside STAY — they
        // become ordinary steps. An Else goes with its WHOLE branch: the line
        // alone would move "otherwise" steps into the If's branch, silently.
        // A Repeat goes with its End Repeat the same way.
        setEditActions(prev => {
            const index = prev.findIndex(a => a._key === key);
            if (index < 0) return prev;
            const gone = new Set([index]);
            const Jump = blockStructure(prev).jumps.get(index);
            if (opensBlock(prev[index])) {
                if (Jump?.else_at !== undefined) gone.add(Jump.else_at);
                if (Jump) gone.add(Jump.end_at);
            } else if (prev[index].action_type === BLOCK.ELSE && Jump) {
                for (let i = index + 1; i < Jump.end_at; i++) gone.add(i);
            }
            return prev.filter((_, i) => !gone.has(i))
                .map((a, i) => ({ ...a, execution_order: i + 1 }));
        });
    }

    // Hold (disable) / resume (enable) an action — buffered like every other
    // edit; the flag persists on Save and the runtime skips held steps.
    function setActionEnabled(index, on) {
        setEditActions(prev => prev.map((a, i) => i === index ? { ...a, enabled: enabledFlag(on) } : a));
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
            delay_secs:            '0',
            target_routine_cid:   '',
            run_answer:           undefined, // answer to a called routine's "?"
            mode_cid:             '',    // set_mode target; CLEAR_MODE sentinel = clear_mode
            ask_mode:             false, // the mark sits on target_cid (which mode)
            // ── Tell Someone ──
            channels:             [],    // any of NOTIFY_CHANNELS ("How")
            message:              '',    // the sentence — this step's own, not the routine's
            audience:             [],    // email only: ['all'] | ['role:x','user:y']
            annunciator_cid:      '',    // speaker channels only — NEVER action.target_cid
            // ── If ──
            conditions:           [],    // the tests, in order
            condition_match:      'all', // 'all' | 'any'
            has_else:             false, // the block carries an Else
            // ── Repeat ──
            repeat_by:            'times', // 'times' | 'seconds'
            repeat_count:         '',      // how many of them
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

    // `insert_at` places the new step before that row — the + on an If or Else
    // row passes the end of its branch. Omitted, the step goes at the end.
    function openAddActionForm(insert_at = null) {
        setActionForm({ mode: 'add', index: null, insert_at, draft: blankDraft(), dirty: false });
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
            delay_secs:            String((a.delay_ms ?? 0) / 1000),
            target_routine_cid:    a.target_routine_cid || '',
            // A run_routine row's answer to the routine it calls (its own column
            // since 3072, a plain value on the wire).
            run_answer:            a.action_type === STEP.RUN_ROUTINE ? a.answer : undefined,
            on_error:              a.on_error || 'continue',
            is_parallel:           a.is_parallel ? 1 : 0,
        };

        if (a.action_type === STOP_WITH_ERROR) draft.message = stopMessage(a);
        if (a.action_type === BLOCK.REPEAT) {
            const Spec_ = repeatSpec(a);
            draft.repeat_by    = Spec_?.seconds != null ? 'seconds' : 'times';
            draft.repeat_count = String(Spec_?.times ?? Spec_?.seconds ?? '');
        }
        if (a.action_type === BLOCK.IF) {
            draft.conditions      = (a.conditions || []).map(c => ({ ...c }));
            draft.condition_match = a.condition_match === 'any' ? 'any' : 'all';
            draft.has_else        = blockStructure(editActions).jumps.get(index)?.else_at !== undefined;
        }

        setActionForm({ mode: 'edit', index, draft, dirty: false });
        setActionsList([]); setArgSchema(null); setArgValues({});

        if (a.action_type === STEP.NOTIFY) {
            // A Tell Someone step's arguments are its Play's; the channels,
            // sentence and audience are the step's own columns and rows.
            const p = a.args ?? {};
            draft.channels        = a.channels ?? [];
            draft.message         = a.message ?? '';
            draft.annunciator_cid = a.annunciator_cid ?? '';
            // The Play arguments ride at the top level so each is a leaf a "?"
            // can be written on — see playArgsOf. Spread onto the draft the same
            // way, so AskableArg reads and writes them exactly as a Play row's.
            Object.assign(draft, playArgsOf(p));
            draft.audience = a.audience ?? [];
            // Reopening a step that speaks must show what it says it will play.
            // The schema is the annunciator's, so it can only be fetched once the
            // stored cid is known — which is here, not at mount.
            setPlayArgSchema(null);
            if (a.annunciator_cid) loadPlayArgs(a.annunciator_cid, playArgsOf(p));
        }

        // set_mode and clear_mode share one "Change Mode" draft type: normalize
        // the stored type to 'set_mode' and carry the clear-ness in mode_cid.
        if (a.action_type === STEP.SET_MODE) {
            draft.action_type = STEP.SET_MODE;
            draft.ask_mode    = isMark(a.target_cid);
            // The mark is not a mode, so it must not land in the picker's value
            // — a draft holding "?" would offer it back as a selected mode.
            draft.mode_cid    = isMark(a.target_cid) ? '' : (a.target_cid ?? '');
        } else if (a.action_type === STEP.CLEAR_MODE) {
            draft.action_type = STEP.SET_MODE;
            draft.mode_cid    = CLEAR_MODE;
        }

        if (a.target_cid && (a.action_type === STEP.COMMAND || a.action_type === STEP.WRITE_ATTRIBUTE)) {
            if (a.target_cid.startsWith('Group.')) {
                // Group target — server returns the intersected action list
                setPickerGroupCid(a.target_cid);
                setPickerNodeCid(''); setPickerEpCid('');
                restoreGroupActionSelection(a.target_cid, null, null, a.command || '', storedSettings(a));

            } else {
                // Individual cluster target — a kit member's reopens on its kit.
                setPickerGroupCid('');
                const ep_cid = pickedThrough(a.target_cid);
                setPickerNodeCid(parseId(ep_cid).node_cid ?? '');
                setPickerEpCid(ep_cid);
                restoreActionSelection(a.target_cid, a.command || '', storedSettings(a));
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
     * LocalAdapter.getArgApplies from the LIVE sounds directory and arrives as an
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
            // The server's speaker list names the Play each target sounds with
            // — the one rule for "can this sound" — so nothing here looks a
            // command up by name. No default speaker configured, or a target
            // no longer listed: there is no Play to describe, and the step
            // will find that out the same way when it fires.
            const List_ = await (annunciatorListRef.current ??= send(COMMANDS.NOTIFICATION_ANNUNCIATOR_LIST));
            const play = annunciator_cid === TARGET.SPEAKER
                ? List_?.default_play
                : (List_?.targets || []).find(T_ => T_.cid === annunciator_cid)?.play;
            if (!play) { setPlayArgSchema(null); return; }

            const schema = await send(COMMAND_GET_ARG_SCHEMA,
                { cluster_id: play.cluster_id, command_id: play.command_id, protocol: play.protocol });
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

    // The service a stored target is picked through: a kit's member through
    // its kit, which stands in for it (§5.5). The stored cid stays the member's
    // — except a kit's Open / Close, which is stored on the kit itself.
    function pickedThrough(target_cid) {
        if (isKitCid(target_cid)) return target_cid;
        const endpoint_cid = parseId(target_cid ?? '').endpoint_cid ?? '';
        return kitOfMember(devices, endpoint_cid)?.device_cid ?? endpoint_cid;
    }

    async function restoreActionSelection(cluster_cid, command_name_or_attr_name, stored) {
        const ep_cid  = pickedThrough(cluster_cid);
        const p       = stored;
        // What this row ALREADY points at, handed to the server so it is not
        // filtered out of the list this restore has to match against. A "?"
        // names no one command, so it keeps nothing — the stand-in below is
        // found among the askable commands, which are offered anyway.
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
            // restore — every askable command on this cluster is equally the
            // answer. The first stands in as the representative (it carries the
            // cluster and kind the form needs) and the box below says the caller
            // chooses; the picker shows the question, not this stand-in.
            match  = askableCommandsOn(actions, cluster_cid)[0] ?? null;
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
            await loadArgSchema(match.cluster_cid, match.command_id, Object.keys(p).length > 0 ? p : null);
        }
    }

    /**
     * Restore a group action when editing an existing action whose target_cid
     * is a cluster_group_cid. Loads actions from the first member's endpoint
     * (all group members share the same cluster_id), then matches the saved
     * command or attribute and updates the draft — keeping target_cid as the
     * group cid, not the individual cluster cid.
     */
    async function restoreGroupActionSelection(group_cid, _firstClusterCid, _ep_cid, command_name, stored) {
        const p       = stored;
        // What this row ALREADY points at, handed to the server so it is not
        // filtered out of the list this restore has to match against. A "?"
        // names no one command, so it keeps nothing — the stand-in below is
        // found among the askable commands, which are offered anyway.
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
            await loadArgSchema(match.cluster_cid, match.command_id, Object.keys(p).length > 0 ? p : null);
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

    // What tells two commands apart. A kit's Open / Close names a STATE of the
    // kit, not a cluster command, so it has no command_id and its state is its
    // identity — keyed by command_id alone, both share one key, both read as
    // picked, and picking either lands on the first.
    function commandIdentity(command_id, action_name) {
        return String(command_id ?? action_name);
    }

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
                ? commandIdentity(a.command_id, a.action_name) === commandIdentity(draft.command_id, draft.command)
                : String(a.attribute_id) === String(draft.attribute_id)));
        if (!entry) return null;
        return {
            kind:         draft.kind,
            cluster_id:   parseId(entry.cluster_cid).cluster_id,
            command_id:   draft.command_id,
            command:      draft.command,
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
                    ? commandIdentity(a.command_id, a.action_name) === commandIdentity(carry.command_id, carry.command)
                    : String(a.attribute_id) === String(carry.attribute_id)));
        if (!match) return false;

        const options = match.kind === 'attribute' ? (match.value_options ?? []) : [];
        // A value comes along only if the new attribute still accepts it — a
        // discrete value the new service never offers would be a broken row.
        const keepValue = match.kind === 'attribute' && carry.attr_value !== '' && (
            isMark(carry.attr_value) ||
            match.value_category !== 'discrete' ||
            options.some(o => String(o.internal_value) === String(carry.attr_value)));
        // The mark survives only where it would still be offered: two askable
        // commands make the choice, and a group is never asked (askCluster).
        const keepAsk = carry.ask_command && !group_cid
            && askableCommandsOn(actions, match.cluster_cid).length > 1;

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

        // ⚠ THE MARK GOES WITH THE TARGET IT WAS SET ON. It names that target's
        // cluster (askCluster), so leaving it set over a blank target_cid shows a
        // lit "?" with nothing behind it and a Save that stays down unexplained.
        // carry was read above, so applyCarriedSelection still hands it back
        // wherever the new target offers the same choice.
        setActionForm(prev => ({ ...prev, dirty: true, draft: {
            ...prev.draft, target_cid: '', command: '', command_id: '', ask_command: false } }));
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
        setPickerNodeCid(parseId(value).node_cid ?? '');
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
                    // Picking an action no caller could be asked to name is
                    // picking one with no alternatives to be asked between.
                    ask_command:         prev.draft.ask_command && !!action.is_askable,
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

    /**
     * Put the mark on the COMMAND, or take it off.
     *
     * ★ MARKING IS ALSO WHAT NAMES THE CLUSTER when no command has been picked.
     * The row is stored as target_cid + "?", so the mark cannot be set on a draft
     * that points at nothing — and `kind` has to become 'command' with it, since
     * that is what forks the save path away from writing an attribute. Which
     * cluster is askCluster's answer; nothing calls this without one.
     *
     * Taking the mark off leaves the cluster in place: the picklist goes back to
     * reading "Select action", Save stays down until one is chosen, and the mark
     * stays on offer. `command` is untouched either way, which is what lets an
     * unticked mark hand back the command that was picked before it.
     */
    function onAskCommandToggle(next, cluster_cid) {
        setActionForm(prev => prev ? { ...prev, dirty: true, draft: {
            ...prev.draft,
            ask_command: next,
            ...(next && !prev.draft.target_cid
                ? { target_cid: cluster_cid, kind: 'command' }
                : null),
        } } : prev);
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
            is_parallel:           draft.is_parallel && mayRunInParallel(draft, noisemakerIn(devices)) ? 1 : 0,
            target_cid:            null,
            command:               null,
            args:                  {},
            delay_ms:              null,
            target_routine_cid:    null,
            // A Tell Someone step's speaker: its own column, never target_cid
            // (an offline target would skip the whole step) and never an argument.
            annunciator_cid:       null,
            is_dangling:           0,
        };

        switch (draft.action_type) {
            // One picker composes both: an existing row opens as 'write_attribute'
            // and a new one as 'command', and the kind below is what actually
            // forks them. Reaching this switch under either name must save the
            // same row — otherwise editing a stored write_attribute drops its
            // target on the way out.
            case STEP.WRITE_ATTRIBUTE:
            case STEP.COMMAND:
                if (draft.kind === 'attribute') {
                    action.action_type = STEP.WRITE_ATTRIBUTE;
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
                        action.attribute_id = Number(draft.attribute_id);
                        action.args         = { value: rawVal };
                    }
                } else {
                    action.target_cid  = draft.target_cid || null;
                    // The mark goes in the command's own slot: this row sends
                    // whichever of the cluster's askable commands the caller picks.
                    action.command     = draft.ask_command ? PARAM_MARK : (draft.command || null);
                    // ★ AN ASKED COMMAND TAKES NO ARGUMENTS. Its answer is a bare
                    // command name, and the schema still loaded is the command
                    // picked BEFORE the mark — storing its values would send them
                    // with whatever the caller answers, and a marked one would be
                    // a second "?" the server refuses (RoutineParam.markedSlots).
                    if (!draft.ask_command && argSchema?.args?.length > 0) {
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
                        action.args = paramsObj;
                    }
                }
                break;
            case STEP.DELAY:
                action.delay_ms = Math.round(Number(draft.delay_secs || 0) * 1000);
                break;
            case STEP.RUN_ROUTINE:
                action.target_routine_cid = draft.target_routine_cid || null;
                action.answer             = draft.run_answer;
                break;
            case STEP.NOTIFY: {
                // Only the fields that are actually applied get stored. An
                // annunciator left behind from an earlier choice would otherwise
                // ride along on an app-only row and read as a rule that is not
                // being applied — the same trap argApplies guards on the command
                // side. The visibility rules answer it, so what is stored is by
                // construction what was on screen.
                const channels = draft.channels || [];
                action.channels = channels;
                action.message  = needsMessage(channels)  ? (draft.message || '') : null;
                action.audience = needsAudience(channels) ? normalizeAudience(draft.audience) : [];
                // The step's args are its Play arguments alone — PascalCase leaves.
                const p = {};
                if (usesSpeaker(channels)) {
                    action.annunciator_cid = draft.annunciator_cid || null;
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
                action.args = p;
                break;
            }
            case BLOCK.IF:
                action.conditions      = draft.conditions || [];
                action.condition_match = draft.condition_match === 'any' ? 'any' : 'all';
                action.is_parallel     = 0;
                break;
            case BLOCK.REPEAT:
                Object.assign(action, repeatFields(draft));
                // Nothing in a Repeat itself can fail.
                action.on_error    = 'continue';
                action.is_parallel = 0;
                break;
            case STOP_WITH_ERROR:
                // Stopping IS what it does, so it keeps no "if this fails".
                action.message     = draft.message || '';
                action.on_error    = 'continue';
                action.is_parallel = 0;
                break;
            case STEP.SET_MODE:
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
                    action.action_type = STEP.CLEAR_MODE;
                } else {
                    action.target_cid = draft.mode_cid;
                }
                break;
        }

        let newActions;
        if (draft.action_type === BLOCK.IF) {
            newActions = placeIfBlock(action, draft, mode, index);
        } else if (draft.action_type === BLOCK.REPEAT && mode === 'add') {
            newActions = [...editActions, { ...action, enabled: 1, _key: nextActionKey() }, marker(BLOCK.END_REPEAT)]
                .map((a, i) => ({ ...a, execution_order: i + 1 }));
        } else if (mode === 'add') {
            const at = actionForm.insert_at ?? editActions.length;
            newActions = [...editActions.slice(0, at), { ...action, _key: nextActionKey() }, ...editActions.slice(at)]
                .map((a, i) => ({ ...a, execution_order: i + 1 }));
        } else {
            // A held Repeat stays held when its count is edited, like a held If.
            newActions = editActions.map((a, i) => i === index
                ? { ...action, ...(opensBlock(a) ? { enabled: a.enabled } : {}), _key: a._key } : a);
        }
        setEditActions(newActions);
        setActionForm(null);
        return newActions;
    }

    // A Repeat row's count from the form — the columns repeatSpec reads.
    function repeatFields(draft) {
        const n = Number(draft.repeat_count);
        return draft.repeat_by === 'seconds'
            ? { repeat_times: null, repeat_seconds: n }
            : { repeat_times: n,    repeat_seconds: null };
    }

    // An If never stands alone. Added, it arrives with its End (and an Else
    // when asked for); edited, its Else is added or removed to match the form.
    // Removing one is only offered while its branch is empty.
    function marker(type) {
        return { action_type: type, on_error: 'continue', enabled: 1, is_parallel: 0,
                 is_dangling: 0, target_cid: null, _key: nextActionKey() };
    }
    function placeIfBlock(action, draft, mode, index) {
        let list;
        if (mode === 'add') {
            list = [...editActions, { ...action, enabled: 1, _key: nextActionKey() },
                    ...(draft.has_else ? [marker(BLOCK.ELSE)] : []), marker(BLOCK.END)];
        } else {
            const old = editActions[index];
            list = editActions.map((a, i) => i === index
                ? { ...action, enabled: old.enabled, is_dangling: old.is_dangling, dangling_cid: old.dangling_cid, _key: old._key }
                : a);
            const Jump = blockStructure(list).jumps.get(index);
            if (Jump) {
                if (draft.has_else && Jump.else_at === undefined) {
                    list.splice(Jump.end_at, 0, marker(BLOCK.ELSE));
                } else if (!draft.has_else && Jump.else_at !== undefined && Jump.end_at === Jump.else_at + 1) {
                    list.splice(Jump.else_at, 1);
                }
            }
        }
        return list.map((a, i) => ({ ...a, execution_order: i + 1 }));
    }

    // ── Render: arg inputs ────────────────────────────────────────────────────

    // A sound list's sample button: that sound, on the step's own speaker, at
    // the step's own volume — the server plays it as the step's Play would.
    // Undefined where nothing can be heard (not a sound list, or a step aimed
    // at '@watch', which names no speaker until a watch fires).
    function sampler(target_cid, arg_name, volume) {
        if (!target_cid || target_cid === TARGET.WATCH || !isSoundArg(arg_name)) return undefined;
        return value => {
            const args = { [arg_name]: value };
            if (volume != null && !isMark(volume)) args.Volume = volume;
            send(COMMANDS.NOTIFICATION_SOUND_SAMPLE, { target_cid, args })
                .catch(e => showToast?.(t('common.error', { error: e?.message ?? '' })));
        };
    }

    // A Sound list's "＋ New sound…": record or upload one without leaving the
    // step, and it is chosen once saved. Only the Sound argument — a
    // SpeakerHub's tones (Urgency) are the hub's own and cannot be added to.
    function soundCreator(kind, arg_name) {
        if (arg_name !== 'Sound' || !canRun(user, COMMANDS.SOUND_ADD)) return undefined;
        return () => setNewSoundFor(kind);
    }

    // The new sound joins the list that is open, under its heading — the
    // schema came from the server before it existed — and becomes the step's.
    function newSoundSaved(sound) {
        const option = { value: sound.sound_cid, label: sound.name, group: sound.heading,
                         group_label: sound.heading_label, loops: !!sound.is_loopable, missing: false };
        const withOption = (schema) => schema && ({
            ...schema,
            args: schema.args.map(arg => {
                if (arg.name !== 'Sound' || !Array.isArray(arg.options)) return arg;
                const at = arg.options.map(o => o.group).lastIndexOf(sound.heading);
                const options = [...arg.options];
                options.splice(at >= 0 ? at + 1 : options.length, 0, option);
                return { ...arg, options };
            }),
        });
        setSoundNames(prev => new Map([...(prev ?? []), [sound.sound_cid, sound.name]]));
        if (newSoundFor === 'notify') {
            setPlayArgSchema(withOption);
            updateDraft('Sound', sound.sound_cid);
        } else {
            setArgSchema(withOption);
            setArgValue('Sound', sound.sound_cid);
        }
    }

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
                clash={markClash({ action_type: STEP.COMMAND, target_cid: actionForm?.draft.target_cid,
                                   command: actionForm?.draft.command, args: { [arg.name]: PARAM_MARK } })}
                onSample={actionForm?.draft.command === 'Play'
                    ? sampler(actionForm.draft.target_cid, arg.name, argValues.Volume) : undefined}
                onCreateOption={actionForm?.draft.command === 'Play' ? soundCreator('command', arg.name) : undefined}
                createNoun={t('noun.sound')}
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
     * ⚠ THE SENTINEL IS NAMED, NEVER PRINTED RAW. '@speaker' means "the server's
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
                    clash={markClash({ action_type: STEP.NOTIFY, args: { [arg.name]: PARAM_MARK } })}
                    onSample={sampler(draft.annunciator_cid, arg.name, draft.Volume)}
                    onCreateOption={soundCreator('notify', arg.name)}
                    createNoun={t('noun.sound')}
                />
            ));
    }

    // ── The routine's one question ────────────────────────────────────────────
    // A "?" on this step that asks something other than what the routine's
    // OTHER steps ask is not offered — the rule the server refuses a save by
    // (shared questionOf), applied before it. A routine passing its "?" down
    // asks its callee's question, which rides on the list as `question`.
    const calledQuestions = new Map((routines ?? []).map(r => [r.routine_cid, r.question ?? null]));
    const otherQuestion = routineQuestion(
        editActions.filter((_, i) => !(actionForm?.mode === 'edit' && i === actionForm.index)).map(withAnswerType),
        calledQuestions);

    /** What the other steps ask, when marking `step` would ask something else. */
    function markClash(step) {
        if (!otherQuestion) return null;
        const asked = questionOf(step, calledQuestions);
        return asked && asked.key !== otherQuestion.key ? otherQuestion : null;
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

        // WHICH cluster this mark would ask about — null when there is nothing to
        // ask. A picked command names its own cluster; before anything is picked,
        // the target's one askable cluster is the answer (askableClusters), so the
        // mark is there from the moment the device is chosen instead of appearing
        // only after a command is picked for it to overrule.
        //
        // ⚠ NEVER ON AN ATTRIBUTE ROW, and the kind has to say so rather than the
        // cid: a write to the OnOff attribute sits on the very cluster whose
        // On/Off commands make it askable, so target_cid alone would offer a
        // command question in front of a value picklist.
        const Askable_ = pickerGroupCid || draft.kind === 'attribute' ? [] : askableClusters(actionsList);
        const askCluster = draft.target_cid
            ? (Askable_.includes(draft.target_cid) ? draft.target_cid : null)
            : (Askable_.length === 1 ? Askable_[0] : null);

        return (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
                <div className="field">
                    <label className="dim">{t('common.device_or_group')}</label>
                    <button className="sheet-trigger" onClick={() => setDeviceSheetOpen(true)}>
                        {(() => {
                            if (pickerGroupCid) {
                                const g = (routineSources || []).find(d => d.cluster_group_cid === pickerGroupCid);
                                return <ServiceOptionLabel image_key={g?.image_key} isGroup
                                    label={g?.name ?? (groups || []).find(x => x.cluster_group_cid === pickerGroupCid)?.name ?? fromCid(pickerGroupCid).qualified} />;
                            }
                            if (pickerEpCid || pickerNodeCid) {
                                // Selected service: full location path via the shared resolver
                                // so the closed watch matches the open picklist (the compact
                                // action summaries keep the minimal suffix); icon from the flat
                                // service entry.
                                const svc = (routineSources || []).find(x => x.endpoint_cid === pickerEpCid);
                                return <ServiceOptionLabel image_key={svc?.image_key}
                                    label={fromCid(pickerEpCid || pickerNodeCid).qualified} />;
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
                    asked about: two or more commands on one cluster that a caller
                    could name — askCluster, which does NOT wait for a command to
                    be picked. Group targets are excluded — the server
                    resolves the option list from a live cluster, and a group is
                    not one — so without the mark the picklist stands alone. */}
                {(pickerEpCid || pickerGroupCid) && !actionsLoading && actionsList.length > 0 && (
                    <AskMark
                        label={t('routineedit.action_singular')}
                        offered={!!askCluster}
                        asking={!!draft.ask_command}
                        clash={askCluster && markClash({ action_type: STEP.COMMAND, target_cid: askCluster, command: PARAM_MARK })}
                        onToggle={next => onAskCommandToggle(next, askCluster)}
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
                                    const picked = actionsList.find(a => a.cluster_cid === draft.target_cid && a.action_name === draft.command);
                                    const shown = commandLabel(draft.command, t, picked?.endpoint_type_name ?? pickedTypeName);
                                    return ambiguous ? `${shown} (${actionQualifier(picked)})` : shown;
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
                        clash={markClash({ action_type: STEP.WRITE_ATTRIBUTE, target_cid: draft.target_cid,
                                           command: draft.command, attribute_id: draft.attribute_id,
                                           args: { value: PARAM_MARK } })}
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

                {draft.kind === 'command' && draft.command && !draft.ask_command && renderArgInputs()}
            </div>
        );
    }

    // The routines a "Run Routine" step may point at: never this one (a routine
    // cannot call itself), and never a system routine — those are the server's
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

    // ── If ─────────────────────────────────────────────────────────────────
    // An If is its tests, whether all or any of them must hold, and whether
    // the block has an Else. What it does when it cannot tell is the ordinary
    // "if this fails" field below, worded for an If.
    function renderIfFields(draft) {
        const index   = actionForm.mode === 'edit' ? actionForm.index : null;
        const Jump    = index != null ? blockStructure(editActions).jumps.get(index) : null;
        // An Else with steps under it cannot be switched off here: those steps
        // would have to go somewhere, and every answer to where changes what
        // they mean. Move or delete them first.
        const elseLocked = !!Jump && Jump.else_at !== undefined && Jump.end_at > Jump.else_at + 1;
        const conditions = draft.conditions || [];
        return (
            <>
                <div className="field">
                    <label className="dim">{t('routineedit.if_match')}</label>
                    <button className="sheet-trigger" onClick={() => setMatchSheetOpen(true)}>
                        <span>{t(draft.condition_match === 'any' ? 'routineedit.if_match_any' : 'routineedit.if_match_all')}</span>
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                </div>

                {/* .row, not .drawer-item: a drawer row's own side padding set
                    Tests and Else in from Action Type and Check above. */}
                <div className="row between">
                    <span className="dim">{t('routineedit.if_tests')}</span>
                    <button className="btn btn-icon btn-icon--small" title={t('routineedit.if_add_test')}
                            onClick={() => { setEditingTest(null); setTestDraft({}); setTestSheet('kind'); }}>
                        <AddIcon />
                    </button>
                </div>
                <div className="pl-md">
                    {conditions.length === 0 && <p className="detail-empty">{t('routineedit.if_no_tests')}</p>}
                    {conditions.map((c, i) => (
                        // Tap anywhere on the row to change it: the walk for this
                        // test's own kind, its choices marked. A different kind is
                        // a new test.
                        <SwipeRow key={`test-${i}`} className="item-row item-row--compact pointer" undo={false}
                                  onDelete={() => updateDraft('conditions', conditions.filter((_, j) => j !== i))}
                                  onClick={() => { setEditingTest({ index: i, test: c }); setTestDraft(c); setTestSheet(c.test_kind); }}>
                            <div className="item-header">
                                <span className="font-md flex-1">
                                    {conditionSentence(c, { groups, modes, labelFor: fromCid, devices }, t)}
                                </span>
                            </div>
                        </SwipeRow>
                    ))}
                </div>

                <label className="row between pointer">
                    <span className="dim">{t('routineedit.if_has_else')}</span>
                    <span className="toggle-switch">
                        <input type="checkbox" checked={!!draft.has_else} disabled={elseLocked}
                            onChange={e => updateDraft('has_else', e.target.checked)} />
                        <span className="toggle-slider" />
                    </span>
                </label>
                {elseLocked && <div className="dim font-sm pl-md">{t('routineedit.if_else_locked')}</div>}
            </>
        );
    }

    // A test finished in any of the walks below joins the If being edited — or,
    // when it was a change, takes the old test's place.
    function addTest(test) {
        const conditions = actionForm?.draft?.conditions || [];
        const at = editingTest?.index;
        setTestSheet(null);
        setTestDraft({});
        setEditingTest(null);
        updateDraft('conditions', at == null
            ? [...conditions, test]
            : conditions.map((c, j) => j === at ? test : c));
    }

    function renderActionFields() {
        if (!actionForm) return null;
        const { draft } = actionForm;

        switch (draft.action_type) {
            case BLOCK.IF:
                return renderIfFields(draft);
            case BLOCK.REPEAT: {
                const limit = draft.repeat_by === 'seconds' ? repeatLimitsNow.seconds : repeatLimitsNow.times;
                return (
                    <>
                        <div className="field">
                            <label className="dim">{t('routineedit.repeat_by')}</label>
                            <button className="sheet-trigger" onClick={() => setRepeatBySheetOpen(true)}>
                                <span>{t(draft.repeat_by === 'seconds' ? 'routineedit.repeat_by_seconds' : 'routineedit.repeat_by_times')}</span>
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                        <div className="field">
                            <label className="dim">{t(draft.repeat_by === 'seconds' ? 'routineedit.repeat_seconds' : 'routineedit.repeat_times')}</label>
                            <input type="number" min="1" max={limit} step="1" value={draft.repeat_count}
                                   onChange={e => updateDraft('repeat_count', e.target.value)} />
                            <div className="dim font-sm">{t(draft.repeat_by === 'seconds' ? 'routineedit.repeat_seconds_hint' : 'routineedit.repeat_times_hint', { limit })}</div>
                        </div>
                        {repeatProblem && draft.repeat_count !== '' && <div className="dim font-sm">{repeatProblem}</div>}
                    </>
                );
            }
            case STOP_WITH_ERROR:
                return (
                    <div className="field">
                        <label className="dim">{t('routineedit.message')}</label>
                        <MessageInput
                            value={draft.message || ''}
                            onChange={v => updateDraft('message', v)}
                            placeholder={t('routineedit.stop_message_placeholder')}
                        />
                        <div className="dim font-sm">{t('routineedit.stop_with_error_hint')}</div>
                    </div>
                );
            case STEP.COMMAND:
            case STEP.WRITE_ATTRIBUTE:
                return renderActionPicker();

            case STEP.DELAY:
                return (
                    <div className="field">
                        <label className="dim">{t('routineedit.duration_seconds')}</label>
                        <input type="number" min="0" step="0.1" value={draft.delay_secs} onChange={e => updateDraft('delay_secs', e.target.value)} />
                    </div>
                );

            case STEP.RUN_ROUTINE: {
                const selectedRoutine = runnableRoutines.find(r => r.routine_cid === draft.target_routine_cid);
                return (
                    <>
                        <div className="field">
                            <label className="dim">{t('routineedit.routine')}</label>
                            <button className="sheet-trigger" onClick={() => setRoutineSheetOpen(true)}>
                                {selectedRoutine
                                    ? <span>{routineDisplayName(selectedRoutine.name, !!selectedRoutine.is_parameterized,
                                                                paramValueLabel(draft.run_answer, t, settings, selectedRoutine.param_type, selectedRoutine.param_options))}</span>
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
                                value={draft.run_answer}
                                onChange={v => updateDraft('run_answer', v ?? undefined)}
                            />
                        )}
                        <p className={styles.formNote}>{t('routineedit.recursion_note')}</p>
                    </>
                );
            }

            case STEP.NOTIFY: {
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
                // is a promise the server will not keep.
                const channels = draft.channels || [];
                const toggleChannel = (c) => updateDraft('channels',
                    channels.includes(c) ? channels.filter(x => x !== c) : [...channels, c]);
                const audience = normalizeAudience(draft.audience);

                return (
                    <>
                        <div className="field">
                            <label className="dim">{t('routineedit.how')}</label>
                            <div className="row-inline gap-sm">
                                {NOTIFY_CHANNELS.map(c => {
                                    const picked = channels.includes(c);
                                    // ★ RED ONLY WHEN PICKED. An unticked channel
                                    // that would not work is not a problem with
                                    // THIS step — the note below still names it,
                                    // so the information is not lost, but a form
                                    // that arrives already shouting about choices
                                    // nobody made is a form people stop reading.
                                    const broken = picked && !!deadChannels[c];
                                    return (
                                        <button key={c}
                                            className={`btn ${broken ? 'btn-danger' : picked ? 'btn-primary' : 'btn-secondary'}`}
                                            // The reason, verbatim from the server, on
                                            // the button it is about — so the note
                                            // below says WHICH and the control says WHY.
                                            title={deadChannels[c] || undefined}
                                            onClick={() => toggleChannel(c)}>
                                            {t(`routineedit.channel_${c}`)}
                                        </button>
                                    );
                                })}
                            </div>
                            {/* ★ SAID BEFORE THE STEP IS BUILT, not after it has
                                run and said nothing. A channel this server cannot
                                deliver on is skipped at fire time with a row in
                                the delivery log — correct, and invisible to
                                somebody standing in a quiet house. This is the
                                one screen that can prevent it.

                                ★★ IT IS ALSO THE NON-COLOUR CUE FOR THE RED
                                BUTTONS ABOVE, and that is not decoration: the
                                owner is red/green impaired, so no state in this
                                app may rest on hue alone. The fill draws the
                                eye, this line NAMES the channels, and each
                                button's title carries the reason. Removing this
                                line would leave the warning encoded in colour
                                only.

                                ⚠ A NOTE, NOT A DISABLED BUTTON. The channel may
                                be minutes away from working (setup-tts.sh, an
                                SMTP password), and a control that refuses the
                                thing you are about to enable is worse than one
                                that warns. notifyProblem still decides Save. */}
                            {NOTIFY_CHANNELS.some(c => deadChannels[c]) && (
                                <div className="dim font-sm">
                                    {t('routineedit.channels_not_working', {
                                        channels: NOTIFY_CHANNELS
                                            .filter(c => deadChannels[c])
                                            .map(c => t(`routineedit.channel_${c}`))
                                            .join(', '),
                                    })}
                                </div>
                            )}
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
                            announcement on the server unsaveable. */}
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
                                clash={markClash({ action_type: STEP.NOTIFY, message: PARAM_MARK })}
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

            case STEP.SET_MODE: {
                const selectedMode = modes.find(m => m.mode_cid === draft.mode_cid);
                const label = draft.mode_cid === CLEAR_MODE ? t('routineedit.clear_mode') : selectedMode?.name;
                // The mark is offered only where there is a genuine choice to be
                // asked about — the same rule askableClusters applies to a
                // cluster's askable commands. One mode is not a question.
                return (
                    <>
                        <AskMark
                            label={t('routineedit.mode')}
                            offered={modes.length > 1}
                            asking={!!draft.ask_mode}
                            clash={markClash({ action_type: STEP.SET_MODE, target_cid: PARAM_MARK })}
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

    // Is the open form complete — its ✓, and what the header Save asks
    // (utils/openForm.js).
    function actionFormReady() {
        if (!actionForm) return false;
        const { draft } = actionForm;
        let ready = !!draft.action_type;
        if (draft.action_type === STEP.COMMAND || draft.action_type === STEP.WRITE_ATTRIBUTE) {
            if (draft.kind === 'attribute') {
                ready = !!(draft.target_cid && draft.attribute_id !== '' && draft.attr_value !== '');
            } else {
                ready = !!(draft.target_cid && (draft.command || draft.ask_command));
                // Asking for the command: no arguments to wait for or demand.
                if (ready && argSchemaLoading && !draft.ask_command) ready = false;
                if (ready && !draft.ask_command && argSchema?.args?.length > 0) {
                    for (const arg of argSchema.args) {
                        // ★ ONLY AN ARGUMENT ON SCREEN MAY HOLD SAVE DOWN. A
                        // mandatory one the form does not render cannot be
                        // answered, so demanding it disables Save with nothing
                        // to act on. Both reasons for absence are asked at once
                        // (isArgShown): this tested only the conditional one,
                        // and the hidden one — a mandatory TransitionTime —
                        // made every color and brightness command in the
                        // catalogue unsaveable as a step. The value is not
                        // missing when it is stored: the save path writes
                        // TransitionTime = 0 for exactly these commands.
                        if (!arg.is_optional && isArgShown(arg, argValues)) {
                            const val = argValues[arg.name];
                            if (val === undefined) { ready = false; break; }
                            if (!arg.is_nullable && val === null) { ready = false; break; }
                        }
                    }
                }
            }
        }
        if (draft.action_type === STEP.RUN_ROUTINE) ready = !!draft.target_routine_cid;
        if (draft.action_type === STEP.NOTIFY) {
            // ★ ONE PREDICATE, BOTH ENDS. The executor refuses the same shapes
            // with the same rule, so a step the editor lets you save is a step
            // the server can actually perform — and a row written by a stale tab
            // is refused rather than half-performed.
            ready = notifyProblem({
                channels:        draft.channels,
                audience:        draft.audience,
                annunciator_cid: draft.annunciator_cid,
                message:         draft.message,
            }) === null;
        }
        if (draft.action_type === STEP.SET_MODE) ready = draft.ask_mode || !!draft.mode_cid;
        // An If with nothing to test would have to answer something — and every
        // answer it could give would be a guess.
        if (draft.action_type === BLOCK.IF) ready = (draft.conditions || []).length > 0;
        // The same rule the server refuses a save with (invalidBlocksReason).
        if (draft.action_type === STOP_WITH_ERROR) ready = !!(draft.message || '').trim();
        if (draft.action_type === BLOCK.REPEAT) ready = repeatProblem === null;
        return ready;
    }

    function renderActionForm() {
        if (!actionForm) return null;
        const { draft, mode } = actionForm;
        const isNewAction = mode === 'add';

        function cancelActionForm() {
            if (mode === 'add') {
                setActionForm(null);
            } else {
                setClosingActionIndex(actionForm.index);
            }
        }

        // A step between an If and its End may quote the If ({if_value}…).
        const inIfBlock = formInBlock === BLOCK.IF;

        return (
            <TokenScopeContext.Provider value={{ inIfBlock }}>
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
                            <HelpItem term={t('routineedit.action_type')}      desc={<>
                                <div>{t('help.action.type')}</div>
                                {offers.routine_conditions && <div className="mt-sm">{t('help.action.type_if')}</div>}
                                {offers.routine_repeat && <div className="mt-sm">{t('help.action.type_repeat')}</div>}
                            </>} />
                            <HelpItem term={t('common.device_or_group')}       desc={t('help.action.target')} />
                            <HelpItem term={t('routineedit.action_singular')}  desc={t('help.action.action')} />
                            <HelpItem term={t('help.action.settings_term')}    desc={t('help.action.settings')} />
                            {offers.routine_parameters && <HelpItem term={PARAM_MARK} desc={t('help.action.ask')} />}
                            <HelpItem term={t('help.action.red_term')}         desc={t('help.action.red')} />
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
                    (mayRunInParallel: never a delay, never a noisemaker). The
                    label describes the effect on the NEXT line, because that is
                    what the flag actually controls, and it stays true whether
                    one line is marked or five. */}
                {draft.action_type && mayRunInParallel(draft, noisemakerIn(devices)) && (
                    <>
                        {/* htmlFor names the switch: without it a tap on the row
                            goes to the ⓘ, the first control in the label
                            (see ToggleRow). */}
                        <label className="row between pointer" htmlFor={dontWaitId}>
                            <FieldInfo labelKey="routineedit.dont_wait" descKey="routineedit.dont_wait_hint" className="dim" />
                            <span className="toggle-switch">
                                <input id={dontWaitId} type="checkbox" checked={!!draft.is_parallel}
                                    onChange={e => updateDraft('is_parallel', e.target.checked ? 1 : 0)} />
                                <span className="toggle-slider" />
                            </span>
                        </label>
                        {/* A fade is what this step waits for — the engine holds
                            the next step until it ends (Routine._whenFaded) —
                            unless Don't wait is on. */}
                        {!draft.is_parallel && Number(argValues?.transition_ms) > 0 && (
                            <div className="dim font-sm pl-md">{t('routineedit.fade_waits_hint')}</div>
                        )}
                    </>
                )}

                {/* ⚠ HIDDEN ON A PARALLEL LINE, not just ignored. By the time one
                    fails the routine has moved on, so "stop the routine" has
                    nothing left to stop — the executor records it as a failure
                    instead. Offering a setting that quietly means something else
                    is how a debugging session gets spent a year from now. */}
                {draft.action_type && draft.action_type !== STEP.DELAY && draft.action_type !== STOP_WITH_ERROR
                    && draft.action_type !== BLOCK.REPEAT && !draft.is_parallel && (
                    <div className="field">
                        <label className="dim">{t(draft.action_type === BLOCK.IF ? 'routineedit.if_unknown' : 'routineedit.if_fails')}</label>
                        <button className="sheet-trigger" onClick={() => setOnErrorSheetOpen(true)}>
                            <span>{draft.on_error === 'abort'
                                ? t('routineedit.stop_routine')
                                : t(draft.action_type === BLOCK.IF ? 'routineedit.if_skip_block' : 'routineedit.continue_next')}</span>
                            <span className="sheet-trigger-arrow">▾</span>
                        </button>
                    </div>
                )}

                <div className="row-actions form-actions">
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={cancelActionForm}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.done')} onClick={saveActionForm} disabled={!actionFormReady()}><CheckIcon /></button>
                </div>
            </div>
            </TokenScopeContext.Provider>
        );
    }

    // ── Blocks ────────────────────────────────────────────────────────────────
    // Which steps are indented, where each If and Else jumps, and — when the
    // list cannot run — why, in the same words the server refuses a save with.
    const indented      = insideBlock(editActions);
    const blockJumps    = blockStructure(editActions).jumps;
    const slides        = blockSlides(editActions);
    // The block a step inserted at `at` lands in: the nearest opener above it,
    // unless its End comes first.
    function blockOpenBefore(at) {
        for (let i = at - 1; i >= 0; i--) {
            const a = editActions[i];
            if (opensBlock(a)) return a.action_type;
            if (a.action_type === BLOCK.END || a.action_type === BLOCK.END_REPEAT) return null;
        }
        return null;
    }
    // Which block the open form's step sits inside (BLOCK.IF, BLOCK.REPEAT or
    // null) — an existing step, or a new one added from a block row's +. Such a
    // step may not open a block itself (one level only), and only one inside an
    // If may quote it.
    const formInBlock   = !actionForm ? null
        : actionForm.mode === 'edit' ? indented[actionForm.index]
        : actionForm.insert_at != null ? blockOpenBefore(actionForm.insert_at)
        : null;
    // The server's limits, as every client receives them — see siteSettings.
    const repeatLimitsNow = settings?.repeat_limits ?? repeatLimits(null);
    const blocksProblem = invalidBlocksReason(editActions, repeatLimitsNow);
    const repeatProblem = actionForm?.draft?.action_type === BLOCK.REPEAT
        ? invalidRepeatReason(repeatFields(actionForm.draft), repeatLimitsNow)
        : null;

    // ── Dirty tracking + unsaved-changes guard ────────────────────────────────

    const isDirty = open && editAuto !== null && (
        `${nameValue.trim()}|${descValue.trim()}|${iconValue ?? ''}|`
        + `${allowSig(selectedScheduleAllows)}|${actionsSig(editActions)}` !== loadedSig.current
        || openFormChanged(openActionForm, actionFormReady())
    );


    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal, saved } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        showToast, closeOnSave: true,
        bodyKey: 'routineedit.discard_body',
    });

    // Run runs the SAVED routine, so it waits while there are changes on the
    // page — otherwise it would run something other than what is on screen.
    // Same hook as the card and the Home tiles: value prompt, toast, Stop.
    const { runRoutine, prompt: runPrompt } = useRoutineRun(send, routines, showToast);
    const runnable = !isNew && enabled && !isDirty;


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
                <SaveButton onSave={saveEditor} ready={isDirty && !blocksProblem} />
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
                    <ReasonLine reasonKey={reasonKey} reasonVars={reasonVars} reasonParts={reasonParts} />

                    {/* Running right now, and what it is doing. A run started by
                        a watch or a schedule that is skipped raises no toast, so
                        without this strip a stuck run could only be cleared by
                        restarting the server. Same Stop as the skip toast's. */}
                    {runningNow && (
                        <div className="disabled-banner">
                            <RunIcon />
                            <span className="grow">{t('routineedit.running', { doing: runningNow.doing })}</span>
                            <button className="btn btn-danger shrink-0" onClick={stopRunning}>
                                {t('routines.stop_run')}
                            </button>
                        </div>
                    )}

                    {/* Name + description, with the Auto toggle that hands each
                        field to the server or takes it back. Shared with the
                        watch editor — the two rendered identical copies of this
                        block, and any record that gains a deriver gets it free. */}
                    <AutoNameFields
                        name={nameValue}        onNameChange={onNameChange}
                        description={descValue} onDescriptionChange={onDescChange}
                        nameTrail={!isNew && canRun(user, COMMANDS.ROUTINE_RUN) && (
                            <RunButton disabled={!runnable}
                                       title={isDirty ? t('routineedit.run_save_first') : undefined}
                                       onRun={() => runRoutine(auto.routine_cid)} />
                        )}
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
                                        <button className="btn btn-icon btn-icon--small" onClick={() => openAddActionForm()} title={t('routineedit.add_action')}><AddIcon /></button>
                                    )}
                                </div>
                            </div>

                        <>

                                {editAuto?.routine_cid && editActions.length === 0 && !actionForm && (
                                    <p className="detail-empty">{t('routineedit.no_actions')}</p>
                                )}

                                {blocksProblem && <p className="detail-empty">{blocksProblem}</p>}

                                {editActions.map((action, index) => {
                                    const isEditing  = actionForm?.mode === 'edit' && actionForm.index === index;
                                    const isClosingA = closingActionIndex === index;
                                    const drawerOpen = isEditing && !isClosingA;
                                    const showForm   = isEditing || isClosingA;

                                    // An Else or End is structure, not a step:
                                    // no form. How every row slides — what it
                                    // acts on, whether it rests open, which
                                    // header it moves with — is blockSlides'.
                                    const isShape    = action.action_type === BLOCK.ELSE || action.action_type === BLOCK.END
                                                     || action.action_type === BLOCK.END_REPEAT;
                                    const Slide      = slides[index];
                                    const target     = editActions[Slide.target];

                                    return (
                                        <div key={action._key ?? index}>
                                            {actionForm?.mode === 'add' && actionForm.insert_at === index && (
                                                <div className="drawer--inline open pl-md">
                                                    <div className="drawer-body">{renderActionForm()}</div>
                                                </div>
                                            )}
                                            <div data-action-row={index} style={getActionRowStyle(index)}
                                                 className={indented[index] ? 'pl-md' : ''}>
                                                {/* --compact: the list's own gap already separates
                                                    steps, and the full row padding on top of it left
                                                    a lake between them. */}
                                                {/* The whole row opens the step, not just its
                                                    title — the summary beneath is what people
                                                    read and reach for. The controls in it stop
                                                    their own clicks. */}
                                                <SwipeRow className={`item-row item-row--compact${isShape ? '' : ' pointer'}${action.is_dangling ? ` ${styles.actionBroken}` : ''}`}
                                                    disabled={!!actionForm}
                                                    onClick={isShape ? undefined : () => {
                                                        if (isEditing) { setClosingActionIndex(index); }
                                                        else if (!actionForm) { setClosingActionIndex(null); openEditActionForm(index); }
                                                    }}
                                                    onDelete={Slide.canDelete ? () => deleteAction(target._key) : undefined}
                                                    onDisable={!Slide.open ? () => setActionEnabled(Slide.target, false) : undefined}
                                                    onEnable={Slide.open ? () => setActionEnabled(Slide.target, true) : undefined}
                                                    open={Slide.open}
                                                    onSlide={st => reportSlide(target._key, action._key, st)}
                                                    follow={blockFollow(editActions, slides, slideGroups, index)}>
                                                    <div className="item-header">
                                                        <span className="font-md flex-1">
                                                            {action.execution_order}: {(ACTION_TYPE_LABEL_KEYS[action.action_type] ? t(ACTION_TYPE_LABEL_KEYS[action.action_type]) : action.action_type).toUpperCase()}
                                                        </span>
                                                        <div className="row-actions">
                                                            {/* + adds a step at the end of this branch —
                                                                just above the Else or the End. */}
                                                            {!actionForm && (opensBlock(action) || action.action_type === BLOCK.ELSE) && (
                                                                <button className="btn btn-icon btn-icon--small" title={t('routineedit.add_in_block')}
                                                                        onClick={e => {
                                                                            e.stopPropagation();
                                                                            const Jump = blockJumps.get(index);
                                                                            openAddActionForm(action.action_type === BLOCK.IF ? (Jump?.else_at ?? Jump?.end_at) : Jump?.end_at);
                                                                        }}>
                                                                    <AddIcon />
                                                                </button>
                                                            )}
                                                            {editActions.length > 1 && !actionForm && <span className="btn btn-icon drag-handle" title={t('common.drag_reorder')} onClick={e => e.stopPropagation()} onPointerDown={e => onActionDragDown(e, index)} onPointerMove={onActionDragMove} onPointerUp={onActionDragUp} onPointerCancel={onActionDragCancel}><DragIcon /></span>}
                                                        </div>
                                                    </div>
                                                    <div className="pl-xs">
                                                        {action.is_dangling
                                                            ? <span className={styles.broken}>{brokenRefsText(action.dangling_cid ? [action.dangling_cid] : [], labeler, t)}</span>
                                                            : action.action_type !== BLOCK.END && action.action_type !== BLOCK.ELSE
                                                                && action.action_type !== BLOCK.END_REPEAT
                                                                && <span className="font-sm dim">{actionSummary(action, devices, routines, groups, modes, { labelFor: fromCid, audienceOptions, settings, soundNames }, t)}</span>
                                                        }
                                                        {action.on_error === 'abort' && !action.is_parallel && <span className={styles.onErrorBadge}>{t('routineedit.stops_on_error')}</span>}
                                                        {/* Structural, not color-coded — the badge says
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

                                {actionForm?.mode === 'add' && actionForm.insert_at == null && (
                                    <div className="drawer--inline open">
                                        <div className="drawer-body">{renderActionForm()}</div>
                                    </div>
                                )}
                        </>
                        </div>

                    {/* ── Only during ── The Allow schedule this routine is
                        gated on: WHEN it may run, where "Run by" below says
                        WHO asks. Its own section rather than a row among the
                        actions, because it is the arbiter OVER them — the same
                        placement rule that put the user-override card above a
                        service's controls rather than inside them.

                        ★ HIDDEN ON A SYSTEM ROUTINE, and the server refuses to
                        store one. A system routine may be neither deleted nor
                        switched off so the server cannot stop reporting itself,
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

                    {/* ── Run by ── EVERYTHING that starts this routine, which is
                        three different kinds of thing: a watch fires it, a MODE
                        runs it on select or deselect, and another ROUTINE calls
                        it as a step. The list used to hold only the first, so a
                        routine a mode ran every night — or one a hallway routine
                        called every time the door opened — read "None — runs
                        only when started directly", which is the opposite of
                        true.

                        ★★ NOTHING HERE IS AUTHORED HERE. Every link lives on the
                        OTHER record — a watch's Run list, a mode's select list,
                        a caller's step — so every row reads only and taps
                        through to where it IS edited. No Add, no swipe:
                        either would silently edit a record the user isn't
                        looking at, and removing a watch's only routine from here
                        left that watch doing nothing without its page ever
                        being opened.

                        ★ EVERY ROW SAYS WHAT KIND IT IS (KIND_LABEL_KEY). A
                        name can't: the same word may be both a mode and a
                        watch, a mode's glyph and a routine's are both chosen
                        from one icon set, and a routine that picked no icon
                        draws nothing at all. Same rule, same reason, as the
                        impact rows in editorFooter.jsx.

                        Hidden only when CREATED from a Watch/Mode picker:
                        nothing links it until it is saved and that picker takes
                        it, so it would read "None" until then. An existing
                        routine opened from a Run list shows it — the other
                        callers are what an edit from there also changes. */}
                    {!hideWatches && (
                        <div className="separator-line">
                            <div className="section-header">
                                <div className="name font-lg dim">{t('routineedit.run_by')}</div>
                            </div>
                            {watchInvokers.length + modeInvokers.length + routineInvokers.length === 0 && (
                                <p className="detail-empty">{t('routineedit.run_by_none')}</p>
                            )}
                            {watchInvokers.map(w => {
                                // The full record, for its icon, its kind (a Do
                                // schedule is a watch record) and because the watch
                                // editor is opened with the object.
                                const watch = watches.find(x => x.watch_cid === w.watch_cid);
                                return invokerRow(w.watch_cid, getWatchIcon(watch, groupImageByCid, serviceImageByEp),
                                    watch?.name ?? w.name, watchKindLabelKey(watch),
                                    watch ? () => onOpenWatchEdit?.({ watch }) : null);
                            })}
                            {modeInvokers.map(m => {
                                // The full record, for its glyph and because the
                                // mode editor is opened with the object. A mode
                                // the local list hasn't got yields a row with no
                                // tap rather than one that looks tappable and
                                // does nothing.
                                const mode = modes.find(x => x.mode_cid === m.mode_cid);
                                return invokerRow(m.mode_cid, <ModeGlyph mode={mode ?? m} />, m.name,
                                    KIND_LABEL_KEY.mode, mode ? () => onOpenModeEdit?.(mode) : null);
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
                                    r.name, KIND_LABEL_KEY.routine, () => onOpenRoutineEdit?.(r.routine_cid));
                            })}
                        </div>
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
            {runPrompt}

            <Sheet
                open={actionTypeSheetOpen}
                title={t('routineedit.action_type')}
                options={ACTION_TYPE_OPTIONS
                    .filter(v => !(formInBlock && opensBlock({ action_type: v })))
                    // A step already of this type keeps it on offer, or the
                    // sheet would open with no row for the step being edited.
                    .filter(v => !FEATURE_OF_TYPE[v] || offers[FEATURE_OF_TYPE[v]]
                        || v === actionForm?.draft?.action_type)
                    .map(v => ({ value: v, label: t(ACTION_TYPE_LABEL_KEYS[v]) }))}
                value={actionForm?.draft?.action_type || ''}
                onSelect={v => onTypeChange(v)}
                onClose={() => setActionTypeSheetOpen(false)}
            />
            <Sheet
                open={deviceSheetOpen}
                title={t('common.device_or_group')}
                options={routineSources.map(deviceOrGroupOption)}
                value={pickerGroupCid || pickerEpCid}
                onSelect={v => onPickerNodeChange(v)}
                onClose={() => setDeviceSheetOpen(false)}
            />
            <Sheet
                open={actionSheetOpen}
                title={t('routineedit.action_singular')}
                options={actionsList.map(action => {
                    const key = action.kind === 'command'
                        ? `cmd|${action.cluster_cid}|${commandIdentity(action.command_id, action.action_name)}`
                        : `attr|${action.cluster_cid}|${action.attribute_id}`;
                    const ambiguous = actionsList.filter(a => a.action_name === action.action_name).length > 1;
                    const shown = actionLabel(action);
                    return {
                        value: key,
                        label: ambiguous ? `${shown} (${actionQualifier(action)})` : shown,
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
                            ? actionsList.find(a => a.kind === 'command'   && commandIdentity(a.command_id, a.action_name) === commandIdentity(d.command_id, d.command))
                            : actionsList.find(a => a.kind === 'attribute' && String(a.attribute_id) === d.attribute_id);
                        if (!match) return '';
                        return d.kind === 'command'
                            ? `cmd|${match.cluster_cid}|${commandIdentity(match.command_id, match.action_name)}`
                            : `attr|${match.cluster_cid}|${match.attribute_id}`;
                    }
                    return d.kind === 'command'
                        ? `cmd|${d.target_cid}|${commandIdentity(d.command_id, d.command)}`
                        : `attr|${d.target_cid}|${d.attribute_id}`;
                })()}
                onSelect={v => {
                    const [kind, ...rest] = v.split('|');
                    if (kind === 'cmd') {
                        const [clusterCid, cmdIdStr] = rest;
                        const action = actionsList.find(a => a.kind === 'command' && a.cluster_cid === clusterCid && commandIdentity(a.command_id, a.action_name) === cmdIdStr);
                        if (action) onActionChange(action);
                    } else {
                        const [clusterCid, attrIdStr] = rest;
                        const action = actionsList.find(a => a.kind === 'attribute' && a.cluster_cid === clusterCid && String(a.attribute_id) === attrIdStr);
                        if (action) onActionChange(action);
                    }
                }}
                onClose={() => setActionSheetOpen(false)}
            />
            <Sheet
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
            <Sheet
                open={routineSheetOpen}
                title={t('routineedit.routine')}
                options={runnableRoutines
                    .map(r => ({ value: r.routine_cid, label: routineDisplayName(r.name, !!r.is_parameterized) }))}
                value={actionForm?.draft?.target_routine_cid || ''}
                onSelect={v => updateDraft('target_routine_cid', v)}
                onClose={() => setRoutineSheetOpen(false)}
            />
            <SheetSound open={!!newSoundFor} maxSeconds={soundMax} send={send} showToast={showToast}
                        onSaved={newSoundSaved} onClose={() => setNewSoundFor(null)} />
            <Sheet
                open={annunciatorSheetOpen}
                title={t('routineedit.annunciator')}
                options={[
                    // Pinned at the top and offered FIRST, because "the default
                    // speaker" is the answer most announcements want: set the
                    // server's default once in System Settings and every routine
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
            <Sheet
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
            <Sheet
                open={onErrorSheetOpen}
                title={t(actionForm?.draft?.action_type === BLOCK.IF ? 'routineedit.if_unknown_title' : 'routineedit.if_fails_title')}
                options={[
                    { value: 'continue', label: t(actionForm?.draft?.action_type === BLOCK.IF ? 'routineedit.if_skip_block' : 'routineedit.continue_next') },
                    { value: 'abort',    label: t('routineedit.stop_routine') },
                ]}
                value={actionForm?.draft?.on_error || 'continue'}
                onSelect={v => updateDraft('on_error', v)}
                onClose={() => setOnErrorSheetOpen(false)}
            />
            <Sheet
                open={repeatBySheetOpen}
                title={t('routineedit.repeat_by')}
                options={[
                    { value: 'times',   label: t('routineedit.repeat_by_times') },
                    { value: 'seconds', label: t('routineedit.repeat_by_seconds') },
                ]}
                value={actionForm?.draft?.repeat_by || 'times'}
                onSelect={v => updateDraft('repeat_by', v)}
                onClose={() => setRepeatBySheetOpen(false)}
            />
            {/* ── If: the test walks ─────────────────────────────────────
                Every sheet in a chain dismisses through onCancel — see
                sheetConditions.jsx for why onClose must not clear the walk. */}
            <Sheet
                open={matchSheetOpen}
                title={t('routineedit.if_match')}
                options={[
                    { value: 'all', label: t('routineedit.if_match_all') },
                    { value: 'any', label: t('routineedit.if_match_any') },
                ]}
                value={actionForm?.draft?.condition_match || 'all'}
                onSelect={v => updateDraft('condition_match', v)}
                onClose={() => setMatchSheetOpen(false)}
            />
            <Sheet
                open={testSheet === 'kind'}
                title={t('routineedit.if_test_kind')}
                options={[
                    { value: TEST_KIND.ATTRIBUTE, label: t('routineedit.test_attribute') },
                    { value: TEST_KIND.ONLINE,    label: t('routineedit.test_online') },
                    ...(offers.modes ? [{ value: TEST_KIND.MODE, label: t('routineedit.test_mode') }] : []),
                    ...(runByModeSwitch ? [
                        { value: TEST_KIND.MODE_FROM, label: t('routineedit.test_mode_from') },
                        { value: TEST_KIND.MODE_TO,   label: t('routineedit.test_mode_to') },
                    ] : []),
                    { value: TEST_KIND.SUBSYSTEM, label: t('routineedit.test_subsystem') },
                ]}
                onSelect={v => setTestSheet(v)}
                onClose={() => {}} onCancel={() => setTestSheet(null)}
            />
            <ConditionSheets
                open={testSheet === TEST_KIND.ATTRIBUTE}
                deviceOptions={ifReadOptions}
                send={send}
                allowMembers
                titles={{
                    device: t('routineedit.test_which_device'),
                    attr:   t('routineedit.test_which_reading'),
                    value:  t('routineedit.test_which_value'),
                }}
                initial={editingTest?.test.test_kind === TEST_KIND.ATTRIBUTE ? editingTest.test : null}
                pickedThrough={pickedThrough}
                onDone={c => addTest({ test_kind: TEST_KIND.ATTRIBUTE, ...c })}
                onCancel={() => setTestSheet(null)}
            />
            <Sheet
                open={testSheet === TEST_KIND.ONLINE}
                title={t('routineedit.test_which_device')}
                options={ifReachOptions} searchable
                value={wasTest.target_cid} scrollToActive
                onSelect={v => {
                    setTestDraft({ test_kind: TEST_KIND.ONLINE, target_cid: v,
                                   target_type: isGroupCid(v) ? 'group' : 'endpoint', comparison_operator: 'eq' });
                    setTestSheet('online_state');
                }}
                onClose={() => {}} onCancel={() => setTestSheet(null)}
            />
            <Sheet
                open={testSheet === 'online_state'}
                title={t('routineedit.test_online')}
                options={[
                    { value: 'online',  label: t('condition.is_online') },
                    { value: 'offline', label: t('condition.is_offline') },
                ]}
                value={wasTest.internal_value}
                onSelect={v => {
                    const test = { ...testDraft, internal_value: v };
                    if (test.target_type === 'group') { setTestDraft(test); setTestSheet('online_members'); }
                    else addTest(test);
                }}
                onClose={() => {}} onCancel={() => setTestSheet(null)}
            />
            <Sheet
                open={testSheet === 'online_members'}
                title={t('condition.members_title')}
                options={[
                    { value: 'every', label: t('condition.members_every') },
                    { value: 'any',   label: t('condition.members_any') },
                ]}
                value={wasTest.member_match}
                onSelect={v => addTest({ ...testDraft, member_match: v })}
                onClose={() => {}} onCancel={() => setTestSheet(null)}
            />
            {/* The current mode and both ends of a switch share one picker; only
                a switch can have "no mode" at an end. */}
            <Sheet
                open={[TEST_KIND.MODE, TEST_KIND.MODE_FROM, TEST_KIND.MODE_TO].includes(testSheet)}
                title={t(`routineedit.test_${testSheet}`)}
                options={[
                    ...modes.map(m => ({ value: m.mode_cid, label: m.name, icon: <ModeGlyph mode={m} /> })),
                    ...(testSheet === TEST_KIND.MODE ? [] : [{ value: NO_MODE, label: t('condition.no_mode') }]),
                ]}
                value={wasTest.test_kind === testSheet ? (wasTest.target_cid ?? NO_MODE) : undefined}
                onSelect={v => {
                    setTestDraft({ test_kind: testSheet, target_cid: v === NO_MODE ? null : v, target_type: 'mode' });
                    setTestSheet('mode_op');
                }}
                onClose={() => {}} onCancel={() => setTestSheet(null)}
            />
            <Sheet
                open={testSheet === 'mode_op'}
                title={t(`routineedit.test_${testDraft.test_kind ?? TEST_KIND.MODE}`)}
                options={testDraft.test_kind === TEST_KIND.MODE ? [
                    { value: 'eq', label: comparisonWords(t)('eq') },
                    { value: 'ne', label: comparisonWords(t)('ne') },
                ] : ['eq', 'ne'].map(op => ({
                    value: op,
                    label: modeSwitchSentence(testDraft.test_kind, op, testDraft.target_cid, modes, t),
                }))}
                value={wasTest.comparison_operator}
                onSelect={v => addTest({ ...testDraft, comparison_operator: v })}
                onClose={() => {}} onCancel={() => setTestSheet(null)}
            />
            <Sheet
                open={testSheet === TEST_KIND.SUBSYSTEM}
                title={t('routineedit.test_subsystem')}
                options={offeredSubsystems(settings?.remote_access_offered).map(({ key }) => ({ value: key, label: subsystemName(key, t) }))}
                value={wasTest.subsystem_key}
                onSelect={v => {
                    setTestDraft({ test_kind: TEST_KIND.SUBSYSTEM, subsystem_key: v });
                    setTestSheet('subsystem_op');
                }}
                onClose={() => {}} onCancel={() => setTestSheet(null)}
            />
            <Sheet
                open={testSheet === 'subsystem_op'}
                title={t('routineedit.test_subsystem')}
                options={[
                    { value: 'eq', label: comparisonWords(t)('eq') },
                    { value: 'ne', label: comparisonWords(t)('ne') },
                ]}
                value={wasTest.comparison_operator}
                onSelect={v => { setTestDraft(d => ({ ...d, comparison_operator: v })); setTestSheet('subsystem_state'); }}
                onClose={() => {}} onCancel={() => setTestSheet(null)}
            />
            <Sheet
                open={testSheet === 'subsystem_state'}
                title={t('routineedit.test_subsystem')}
                options={SUBSYSTEM_STATES.map(state => ({ value: state, label: t(`serverconfig.state_${state}`) }))}
                value={wasTest.internal_value}
                onSelect={v => addTest({ ...testDraft, internal_value: v })}
                onClose={() => {}} onCancel={() => setTestSheet(null)}
            />

            <Sheet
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
