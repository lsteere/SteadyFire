// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageServiceBehaviors.jsx
// ============================================================================
// The behavior lenses for ONE subject — a service (endpoint) or a group —
// opened by tapping it on the device page. A service is the atomic subject of
// all behaviors; this page is a filtered, READ-FIRST lens onto the shared Watch
// / Routine / Mode objects (they still live in their own managers too). Rows are
// just NAMES that link to the object's own edit page — no inline cards — because
// this is a reverse index, not the home of the object.
//
// The subject is named ONCE, in the page header ("Name (Location)"), so the two
// cards below are titled plainly:
//
//   • "Watches" — the subject as a SOURCE (outbound edges): the watches reading
//     one of its attributes, with the routine(s) they run nested
//     beneath them (service changes → watch fires → routine runs). Watches that
//     run the same things stack, so what they run is named once — the same
//     grouping rule as Controls below.
//
//   • "Controls" — the subject as a TARGET (inbound edges): everything
//     that drives it, grouped by INVOKER SET (invoker(s) → routine(s) → this
//     service). Invokers and routines are many-to-many, so rooting the tree on
//     either side alone repeats the other: rooted on the routine, a schedule
//     running three routines named itself three times; rooted on the invoker,
//     three modes running one routine listed that routine three times. A block
//     is therefore one distinct SET of invokers — every invoker in it runs
//     exactly the same routines over this subject, so the invokers stack and
//     the routines they share nest ONCE beneath them. Both shapes collapse to
//     the one they should: three modes over a routine are three stacked rows
//     with one routine under them, and a schedule over three routines is one
//     row with three routines under it. A small kind glyph marks each invoker
//     (schedule/device watch or mode). Routines nothing here invokes are run by
//     hand, so they gather under a "Manual only" heading — by-hand is an
//     execution method like the rest, and it appears only when nothing else
//     executes them.
//
//     ★ THE CHAIN IS FOLLOWED. A routine may run another through a `run_routine`
//     action, and an invoker names only the first: a door sensor's watch runs
//     "Intruder Detected", which runs "Blink Lights", which runs "Blink
//     Red/Blue". Walking the direct links alone answered "what runs this light?"
//     with nothing and filed both leaf routines under "Manual only" — run by a
//     ROUTINE is not run by hand. So each invoker's runs are expanded through
//     every hop (behavior.js owns the walk) and each hop is indented under the
//     routine that runs it. A branch that never reaches this subject is dropped
//     entirely; a routine kept only because something it runs acts on the subject
//     is the PATH, and it stays MUTED — it explains how the invoker gets here,
//     it does not control this service. That is also why these rows are ordered
//     depth-first rather than alphabetically: a chain read out of order is not a
//     chain.
//
//     Controls also leads with the subject's brightness time-curve, if it has
//     one. A curve drives the service on a clock with no watch and no routine in
//     the loop, so while it lived on the service settings card this lens claimed
//     to show everything that drives the service and did not: a curve could be
//     ramping a light with nothing here to show for it. It is a LINK row like
//     all the others — a curve is a shared App.Curve entity with its own editor,
//     so its name opens it. The reference (level_curve_cid) is held by the
//     service rather than by the curve, so the ASSIGNING half can't live in that
//     editor: it sits in the ＋ picklist with everything else that controls this
//     service, reading "add" while unassigned and "change or remove" once a
//     curve is set. The row is therefore present exactly when a curve is.
//
//     ★ AND IT LEADS WITH WHATEVER ELSE IS USING THIS SERVICE. Both lenses ask
//     the server what currently points AT this service (DEVICE_GET_USED_BY,
//     which reads the cid reference registry backwards) and render the
//     relationships that have no renderer of their own. That list used to be
//     maintained by hand, one relationship at a time, and the newest one was
//     always the one nobody had got to: an override indicator switched a plug
//     whose page showed nothing at all, and a contact sensor stood between a
//     door and a thrown bolt while its page said nothing either. The registry
//     is the only complete list of what CAN point at a service, so it is what
//     answers "what is using this one" — and a column added later has to
//     declare where it shows or the boot audit says so.
//
//     ⚠ THE ROWS SPLIT BY DIRECTION, and the server decides which. Something
//     that DRIVES this service is a Controls row; something that READS it is a
//     Watches row. An interlock reads its sensor, so on the sensor's page it
//     belongs with the watches — calling it a control of the sensor would state
//     the reverse of what the rule does.
//
//     ⚠ A USED-BY ROW ALSO FORCES ITS LENS OPEN. The lenses are otherwise gated
//     on capability probes, and hiding a live relationship behind one would just
//     rebuild the invisibility this fixes, one layer up.
//
// ★ USER OVERRIDE LEADS THE PAGE. It suppresses the very watches, routines and
// modes the Controls lens lists, and it is a setting of THIS service — and
// every row below the device page's service tabs must be about that one
// service. So it is the one card here that edits rather than links. It moved to
// the device page's settings card once (cb05966, "this page homes nothing") and
// came back by decision. Safety Interlocks followed it (2026-10-01), as the
// card directly below. Settings only: the live hold stays on the device page's
// Active Timers card.
//
// A lens is shown only when the subject is CAPABLE of it (decision #12): the
// Watches lens needs watchable attributes; the Controls lens needs
// commands/writable attributes. An incapable lens collapses away entirely; a
// capable-but-empty lens shows just its ＋ and an empty hint.
//
// Editing/adding routes through the same shared editors (pageWatchEdit /
// pageRoutineEdit / pageModeEdit) as every other surface — the lens fixes the
// authoring intent ('condition' vs 'do') so the editor never shows a type
// toggle (infer-from-context).
// ============================================================================

import { useState, useEffect, Fragment } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { routineDisplayName } from '../../../shared/RoutineParam.js';
import { watchFireMode, sourceGroupCid, watchWatchesEndpoint, watchWatchesGroup, serviceReadCids, subjectBehaviorCounts, watchRoutineRuns, linkedRoutineRuns, routineControlsEndpoint, routineControlsGroup, routineChecksSubject, groupBySharedParents, expandRuns, pruneRunsToActing, reachableRoutineCids, watchRunsFiredBy, runActsOnSubject } from '../utils/behavior.js';
import { paramValueLabel } from '../utils/args.js';
import { pickLevelAttr } from '../utils/attributes.js';
import { deviceFromCid, compareLabels } from '../utils/labels.js';
import Page          from '../parts/page.jsx';
import CollapseCard  from '../parts/collapseCard.jsx';
import BottomSheet, { newItemOption } from '../parts/bottomSheet.jsx';
import CurvePicker   from '../parts/curvePicker.jsx';
import OverrideSection from '../parts/overrideSection.jsx';
import InterlockSection from '../parts/interlockSection.jsx';
import { AddIcon, EyeIcon, ScheduleDoIcon, ModeIcon, ActionIcon, RunIcon, PauseIcon, CurveIcon, CornerDownRightIcon, usedByIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useT }      from '../context/I18nContext.jsx';
import { useLabel }  from '../context/LabelContext.jsx';
import { kitMembers, kitMemberLabel } from '../utils/kitTypes.js';
import { useUser }   from '../context/UserContext.js';
import { useFeature } from '../hooks/useFeature.js';
import { isEnabled } from '../../../shared/Utils.js';

// Sentinel for the "＋ New schedule…" row in the add-to-schedule picker.
const ADD_SCHEDULE = '__add_schedule__';

export default function ServiceBehaviorsPage({
    open, send, service, group = null, node_cid, devices, onClose,
    onOpenWatchEdit, onOpenRoutineEdit, onOpenModeEdit, onOpenServiceBehaviors,
    watches = [], routines = [], groups = [], modes = [],
    onWatchesChange, onGroupsChange, onRoutinesChange,
    // Brightness time-curve row (Controls lens). `active` is the pane-active flag
    // from renderPage — it drives the curve-list reload and the "＋ New curve…"
    // return detection, so it must be wired for that round-trip to close.
    active,
    onAddCurve, onEditCurve, newCurveId, onConsumeNewCurve,
}) {
    const { t } = useT();
    // Time-curves off on the Features card: existing curves stay pickable,
    // no new one is offered (see FEATURES).
    const curvesOffered = useFeature('curves');
    const { user, settings } = useUser();
    const { service: labelService, device: labelDevice, fromCid } = useLabel();

    // The behavior SUBJECT is either a service (endpoint) or a group. Both share
    // the same lenses and editors; only the matching / preset / capability source
    // differs. Endpoint-only fan-out (joining/promoting groups, attach-to-Do-schedule)
    // is gated to services — a group is already the shared subject.
    const isGroup      = !!group;
    const groupCid     = isGroup ? group.device_cid : null;
    const endpoint_cid = isGroup ? null : (service?.endpoint_cid ?? null);
    // What its watches can read: the service and its calculated attributes —
    // or, for a KIT, its members and its own (behavior.js serviceReadCids).
    const epCids       = isGroup ? [] : serviceReadCids(service, devices);
    // A kit owns no settings and joins no group (its members do, on their own
    // pages), so the curve row and "add to group" are not offered for it.
    const kitDevice    = isGroup ? null : (devices || []).find(d => d.is_kit && d.device_cid === endpoint_cid) ?? null;
    const isKitSubject = !!kitDevice;
    // Page subject identity, shown once at the top. The cards below are then just
    // "Watches" / "Controls" — naming the subject in every card title only
    // repeated what the header already says.
    const { qualified: subjectQualified } = isGroup
        ? labelDevice(group)
        : labelService(service, deviceFromCid(endpoint_cid ?? node_cid, devices));
    const presetSource = isGroup ? { cluster_group_cid: groupCid } : { node_cid, endpoint_cid };
    const controlTarget = isGroup ? groupCid : endpoint_cid;

    // Behavior data (watches/routines/groups/modes) is App's live state via
    // props, so anything created in the editor appears here immediately. Only the
    // per-subject capability flags are loaded locally.
    const [canWatch,   setCanWatch]   = useState(false);
    const [canControl, setCanControl] = useState(false);
    // What currently points AT this service, from the cid reference registry read
    // backwards — the relationships with no renderer of their own.
    const [usedBy,     setUsedBy]     = useState([]);
    const [addExistingOpen, setAddExistingOpen] = useState(false);
    // When the chosen add-to-existing watch references a group this service could
    // join, hold it here so the user can pick: add individually vs add to the
    // group (affects every behavior using it) — decision #16.
    const [groupChoice, setGroupChoice] = useState(null); // the chosen watch
    const [controlAddOpen, setControlAddOpen] = useState(false);
    // The "which existing Do schedule?" sheet, opened when "On a schedule" is picked
    // and Do schedules already exist — pick one to add this service to, or
    // "＋ New schedule…" to author a fresh one (mirrors the Watches card's
    // "add to existing").
    const [scheduleAddOpen, setScheduleAddOpen] = useState(false);
    // The curve selection sheet, opened from the ＋ picklist (assign / change /
    // clear all live there — the row itself only links, like every other row).
    const [curveSheetOpen, setCurveSheetOpen] = useState(false);

    // Capability: does this subject have watchable attrs / controllable
    // actions? Per-subject, so not derivable from the global behavior lists.
    useEffect(() => {
        if (!open || (!endpoint_cid && !groupCid)) return;
        let cancelled = false;
        (async () => {
            const [attrs, acts] = isGroup
                ? await Promise.all([
                    send(COMMANDS.WATCH_GET_GROUP_ATTRS,   { cluster_group_cid: groupCid }).catch(() => ({ attrs: [] })),
                    send(COMMANDS.ROUTINE_GET_GROUP_ACTIONS,  { cluster_group_cid: groupCid }).catch(() => ({ actions: [] })),
                ])
                : await Promise.all([
                    send(COMMANDS.WATCH_GET_ENDPOINT_ATTRS, { endpoint_cid }).catch(() => ({ attrs: [] })),
                    send(COMMANDS.ROUTINE_GET_ENDPOINT_ACTIONS, { endpoint_cid }).catch(() => ({ actions: [] })),
                ]);
            if (cancelled) return;
            setCanWatch((attrs.attrs || []).length > 0);
            setCanControl((acts.actions || []).length > 0);
        })();
        return () => { cancelled = true; };
    }, [open, endpoint_cid, groupCid]); // eslint-disable-line react-hooks/exhaustive-deps

    // Groups this service belongs to (for inherited source watches and If
    // checks). N/A for a group.
    const memberGroups = isGroup ? [] : (groups || []).filter(g =>
        (g.members || []).some(m => epCids.some(ep => m.startsWith(ep + '.'))));

    // Fetched on every activation rather than once on open: assigning an
    // override indicator or a safety interlock happens on the OTHER service's
    // page, so coming back here after doing that must show the new row.
    //
    // ★ A GROUP IS ASKED ABOUT TOO. A routine's If can test a group, which is
    // the group's own page's business — and every member's, since it reads each
    // of them. A service asks about its groups in the same call, and each row's
    // target_cid says which one it matched (usedByRow names the group).
    const usedByKey = (isGroup ? [groupCid] : [endpoint_cid, ...memberGroups.map(g => g.cluster_group_cid)])
        .filter(Boolean).join('\u0000');
    useEffect(() => {
        if (!open || active === false || !usedByKey) return;
        let cancelled = false;
        send(COMMANDS.DEVICE_GET_USED_BY, { endpoint_cid: usedByKey.split('\u0000') })
            .then(res => { if (!cancelled) setUsedBy(res.used_by || []); })
            .catch(() => { if (!cancelled) setUsedBy([]); });
        return () => { cancelled = true; };
    }, [open, active, usedByKey]); // eslint-disable-line react-hooks/exhaustive-deps

    const routineMap = new Map((routines || []).map(r => [r.routine_cid, r]));
    const routineHitsSubject = (r) => isGroup
        ? routineControlsGroup(r, groupCid)
        : routineControlsEndpoint(r, epCids, groups);
    // A routine as ONE invoker runs it — the routine, plus the value that link
    // supplies to its "?" folded into the name ("Cool To ?=67"). Two invokers
    // running one parameterized routine at different values are two behaviors,
    // not one listed twice, so this and not the routine is what the lenses list,
    // key and group on. Unparameterized routines carry no value and come through
    // as themselves.
    // `fired`: the chain's head is a Run this subject's own source starts, so an
    // action on '@watch' acts on it too (runActsOnSubject).
    const runViewOf = (run, fired) => {
        const routine = routineMap.get(run.routine_cid);
        return routine && {
            ...routine,
            key:   run.key,
            // How far down the run_routine chain this row sits, and whether it
            // is the row that actually TOUCHES the subject — the renderer
            // indents by the first and tints by the second.
            depth: run.depth ?? 0,
            acts:  runActsOnSubject(routine, routineHitsSubject, fired),
            name: routineDisplayName(routine.name, !!routine.is_parameterized,
                                     paramValueLabel(run.value, t, settings, routine.param_type, routine.param_options)),
        };
    };
    // Everything an owner's links REACH, each run_routine hop one level below its
    // caller. behavior.js owns the walk (and its cycle guard); the page only
    // turns the runs into rows.
    const reachOf = (runs, fired) => expandRuns(runs, routineMap).map(r => runViewOf(r, fired)).filter(Boolean);
    // The Controls lens keeps only the branches that END at this subject: the
    // routines acting on it, plus the routines that run those — the PATH, which
    // is how a watch three hops up reaches this service and is what the block
    // would otherwise be unable to explain. A path routine touches nothing here,
    // so it stays muted (see routineChildren).
    const subjectRunsOf = (runs, fired) => pruneRunsToActing(reachOf(runs, fired), r => r.acts);
    // An owner's links as CHAINS — each routine it names directly, followed by
    // everything that routine runs. The chain, not each routine in it, is what
    // the lenses group on: grouping the rows one by one cut a chain wherever two
    // owners' paths joined (Away → "Mode - Away" → "Button up the house" and
    // Sleep → "Mode - Sleep" → the same routine listed the shared tail as a block
    // of its own, under neither caller). Each chain is walked on its own, so a
    // routine two of one owner's chains both run is listed under each, and a
    // row's key carries its chain's head so those two rows stay two React keys.
    // `pruned` keeps only the branches that end at this subject (Controls).
    // `firedKeys`: the heads this subject's own sources start (firedKeysOf).
    const chainsOf = (runs, pruned, firedKeys) => (runs || []).map(root => {
        const fired = !!firedKeys?.has(root.key);
        const rows = pruned ? subjectRunsOf([root], fired) : reachOf([root], fired);
        return { key: root.key, rows: rows.map(r => ({ ...r, key: `${root.key}>${r.key}` })) };
    }).filter(c => c.rows.length > 0);

    // The Runs a watch starts when THIS service fires it — under those, "turn IT
    // off" ('@watch') drives this service. A group is never '@watch' itself (it
    // resolves to the member that fired), so a group page has none.
    const memberGroupCids = memberGroups.map(g => g.cluster_group_cid);
    const firedKeysOf = (tg) => isGroup ? null
        : new Set(watchRunsFiredBy(tg, epCids, memberGroupCids).map(r => r.key));

    // The cluster ids this service offers — used to decide which groups it can join.
    const svcClusterIds = new Set((service?.primary_attrs || [])
        .map(a => (a.cluster_cid ? parseId(a.cluster_cid).cluster_id : null)).filter(x => x != null));

    // ── "When this changes" — this subject as a SOURCE ──────────────────────
    // The watches reading this subject: direct sources first, then (service
    // only) group-inherited. They are then cut into blocks by the SET of things
    // they run — groupBySharedParents, the same rule the Controls lens uses — so
    // two watches that fire the same routine stack together and that routine is
    // named ONCE beneath them instead of repeating under each. A block reads
    // "when any of these change → these run"; a watch that runs nothing is a
    // block of its own, which is what makes it visible as doing nothing.
    const whenSources = [];
    const seenWhen = new Set();
    for (const tg of watches) {
        const isSource = isGroup ? watchWatchesGroup(tg, groupCid) : watchWatchesEndpoint(tg, epCids);
        if (isSource) {
            whenSources.push({ watch: tg });
            seenWhen.add(tg.watch_cid);
        }
    }
    for (const g of memberGroups) {
        for (const tg of watches) {
            if (seenWhen.has(tg.watch_cid)) continue;
            if (watchWatchesGroup(tg, g.cluster_group_cid)) {
                whenSources.push({ watch: tg, viaGroup: g.name, groupCid: g.cluster_group_cid });
                seenWhen.add(tg.watch_cid);
            }
        }
    }
    // Child keys stay prefixed 'r-' — the prefix separated two id spaces when a
    // watch could run alerts as well as routines, and is now just the key shape
    // groupBySharedParents already sorts by.
    // Everything the watch sets off, the whole cascade — not just the routine it
    // names. Nothing is pruned here: this lens shows what firing does, whether or
    // not each step touches the subject that fired it.
    const chainByKey = new Map();   // child key → the chain's rows
    const srcByCid   = new Map(whenSources.map(s => [s.watch.watch_cid, s]));
    const whenEntries = whenSources.map(({ watch: tg }) => {
        const keys = [];
        for (const c of chainsOf(watchRoutineRuns(tg), false, firedKeysOf(tg))) {
            const k = `r-${c.key}`;         chainByKey.set(k, c.rows); keys.push(k);
        }
        return [tg.watch_cid, keys];
    });
    // Blocks keep the source order above (direct before group-inherited) by
    // their EARLIEST watch, which is their first parent — groupBySharedParents
    // hands parents back in the order they were passed.
    const whenOrder  = new Map(whenSources.map((s, i) => [s.watch.watch_cid, i]));
    const whenBlocks = groupBySharedParents(whenEntries).map(b => ({
        key:      b.key,
        sources:  b.parents.map(c => srcByCid.get(c)),
        routines: b.children.flatMap(k => chainByKey.get(k)),
    })).sort((a, b) => whenOrder.get(a.sources[0].watch.watch_cid)
                     - whenOrder.get(b.sources[0].watch.watch_cid));
    // Fan-out tier 2 (decision #6): existing condition watches this service is
    // NOT already part of — "add to existing" grows their inline source set.
    const addExistingCandidates = watches.filter(tg =>
        watchFireMode(tg) !== 'schedule_do' && !seenWhen.has(tg.watch_cid));

    // The control-side twin of addExistingCandidates: existing Do SCHEDULES
    // (schedule-fired watches) that don't already control this service, offered
    // when "On a schedule" is picked so a new light can join "Evening Lights"
    // instead of forcing a brand-new Do schedule every time. A Do schedule already
    // driving this service runs a routine that hits it (subjectRunsOf non-empty),
    // so those are excluded — you'd edit it from the Controls list.
    const scheduleAddCandidates = watches.filter(tg =>
        watchFireMode(tg) === 'schedule_do' && subjectRunsOf(watchRoutineRuns(tg)).length === 0);

    // ── "Control this" — blocks of one INVOKER SET (invoker(s) → routine(s)) ─
    // groupBySharedParents owns the rule (see helpers.js); this only says what an
    // invoker is here and how the result is ordered. An invoker that runs nothing
    // over THIS subject is not controlling it, so it never becomes an entry.
    // Routines nothing invokes are run BY HAND (or by another routine), which is
    // itself an execution method — they take a 'manual' invoker so they gather
    // under the one heading rather than standing as bare tagged rows, and it is
    // listed only when it applies. Names are compared WITHOUT the auto marker —
    // the leading marker would sort every auto-named object ahead of the rest.
    const byName = (a, b) => compareLabels(a.name, b.name);
    const invokerByKey = new Map();   // invoker key → { kind, record?, schedule? }
    const chainByKeyCtl = new Map();  // chain head's run key → the chain's rows
    const controlEntries = [];
    // A chain is a function of its head alone (routine + value), so the first
    // writer and any later one hold the same rows.
    const addChains = (key, chains) => {
        for (const c of chains) if (!chainByKeyCtl.has(c.key)) chainByKeyCtl.set(c.key, c.rows);
        controlEntries.push([key, chains.map(c => c.key)]);
    };
    const addInvoker = (key, inv, runs, firedKeys) => {
        const chains = chainsOf(runs, true, firedKeys);
        if (chains.length === 0) return;
        invokerByKey.set(key, inv);
        addChains(key, chains);
    };
    for (const tg of watches)
        addInvoker(`w-${tg.watch_cid}`,
            { kind: 'watch', record: tg, schedule: watchFireMode(tg) === 'schedule_do' },
            watchRoutineRuns(tg), firedKeysOf(tg));
    for (const m of (modes || []))
        addInvoker(`m-${m.mode_cid ?? m.name}`, { kind: 'mode', record: m }, linkedRoutineRuns(m));
    // Run by hand: no link, so nothing has answered a "?" — the routine keeps it,
    // which is the row saying the value is asked for at the moment you tap Run.
    // Matched against the routines any invoker reaches (identity, not value): a
    // routine one schedule runs at 67 is not ALSO a by-hand routine.
    const invokedCids = new Set([...chainByKeyCtl.values()].flat().map(r => r.routine_cid));
    const byHand = (routines || [])
        .filter(r => routineHitsSubject(r) && !invokedCids.has(r.routine_cid));
    // ...and of those, one that ANOTHER by-hand routine runs is not itself run by
    // hand — it belongs one level in under that routine, like every other link in
    // a chain. Only the roots head the block; the walk supplies the rest.
    const runByHand = new Set(byHand.flatMap(r =>
        reachableRoutineCids([r.routine_cid], routineMap).filter(c => c !== r.routine_cid)));
    const manualChains = chainsOf(linkedRoutineRuns({
        routine_cids: byHand.filter(r => !runByHand.has(r.routine_cid)).map(r => r.routine_cid),
    }), true);
    if (manualChains.length > 0) {
        invokerByKey.set('manual', { kind: 'manual' });
        addChains('manual', manualChains);
    }

    const controlBlocks = groupBySharedParents(controlEntries).map(b => ({
        key:      b.key,
        // Manual's routines are the ones nothing else reaches, so its block is
        // always the single 'manual' invoker — never sorted against a record.
        invokers: b.parents.map(k => invokerByKey.get(k))
            .sort((x, y) => byName(x.record, y.record)),
        // NOT sorted by name: each chain's rows are in the depth-first order they
        // were expanded in, which is what keeps each routine directly above the
        // ones it runs, and the chains follow in first-seen order.
        routines: b.children.flatMap(k => chainByKeyCtl.get(k)),
    }));
    // Invoked blocks first (alphabetical by their leading invoker), manual last.
    const isManual = (b) => b.invokers[0].kind === 'manual';
    controlBlocks.sort((a, b) => (isManual(a) - isManual(b))
        || (isManual(a) ? 0 : byName(a.invokers[0].record, b.invokers[0].record)));
    const controlCount = controlBlocks.length;

    // ── Brightness time-curve — the subject's standing controller ────────────
    // Read live out of `devices` rather than from the `service` prop: that prop
    // is a snapshot taken when this page was pushed onto the nav stack, so it
    // would still show the old curve the moment one is assigned here. App patches
    // services[].level_curve_cid on the DEVICE_UPDATED broadcast, so `devices` is
    // the value that actually tracks.
    const ownerDevice   = isGroup ? null : deviceFromCid(endpoint_cid ?? node_cid, devices);
    const liveService   = ownerDevice?.services?.find(s => s.endpoint_cid === endpoint_cid) ?? service;
    // Curves scale a level, so a curve is offered only to a service that HAS a
    // level. A group is never dimmable here — level_curve_cid is per-endpoint.
    // Assigning one is a DEVICE_UPDATE, the same admin gate the settings card
    // this row came from sat behind — don't offer an affordance the server will
    // refuse.
    const levelCurveCid = liveService?.level_curve_cid ?? null;
    const curveCapable  = !isGroup && !isKitSubject
        && !!pickLevelAttr(liveService?.primary_attrs)
        && canRun(user, COMMANDS.DEVICE_UPDATE);

    // Assign a curve to this service (null clears it). Deliberately NOT
    // optimistic: the broadcast is what moves `devices`, so there is one source
    // of truth and a rejected save simply leaves the row reading as it was.
    function assignLevelCurve(curve_cid) {
        if (!ownerDevice || !endpoint_cid) return;
        send(COMMANDS.DEVICE_UPDATE, {
            device_cid:      ownerDevice.device_cid,
            endpoint_cid,
            level_curve_cid: curve_cid,
        }).catch(() => { /* broadcast never lands; row keeps its current value */ });
    }

    // Groups referenced by `tg` that THIS service could join (same cluster type,
    // not already a member) — drives the "…or add to group X" alternative.
    function compatibleGroupsFor(tg) {
        const out = [];
        if (isKitSubject) return out;
        for (const s of (tg.sources || [])) {
            const group_cid = sourceGroupCid(s);
            if (!group_cid) continue;
            if (out.some(o => o.group.cluster_group_cid === group_cid)) continue;
            const group = (groups || []).find(g => g.cluster_group_cid === group_cid);
            if (!group) continue;
            const groupClusterId = group.members?.[0] ? parseId(group.members[0]).cluster_id : undefined;
            if (!groupClusterId || !svcClusterIds.has(groupClusterId)) continue;
            const cluster_cid = `${endpoint_cid}.${groupClusterId}`;
            if ((group.members || []).includes(cluster_cid)) continue;  // already in
            const count = watches.filter(t => watchWatchesGroup(t, group_cid)).length;
            out.push({ group, cluster_cid, count });
        }
        return out;
    }

    // Pick from the add-to-existing sheet: if the watch references a joinable
    // group, offer the local-vs-group choice; otherwise add an individual source.
    function pickAddExisting(cid) {
        setAddExistingOpen(false);
        const tg = watches.find(t => t.watch_cid === cid);
        if (!tg) return;
        if (!isGroup && compatibleGroupsFor(tg).length > 0) setGroupChoice(tg);
        else onOpenWatchEdit({ watch: tg, presetSource, intent: 'condition', addSource: true });
    }

    function chooseGroupOption(value) {
        const tg = groupChoice;
        setGroupChoice(null);
        if (!tg) return;
        if (value === '__individual__') {
            onOpenWatchEdit({ watch: tg, presetSource, intent: 'condition', addSource: true });
            return;
        }
        const compat = compatibleGroupsFor(tg).find(c => c.group.cluster_group_cid === value);
        if (compat) addToGroup(value, compat.cluster_cid);
    }

    async function addToGroup(cluster_group_cid, cluster_cid) {
        try {
            await send(COMMANDS.GROUP_ADD_MEMBER, { cluster_group_cid, cluster_cid });
            const [tg, gr] = await Promise.all([
                // watch.getAll needs watch.author, but this page opens on
                // routine.author — so an author without the watch capability
                // would ask and have the refusal swallowed.
                canRun(user, COMMANDS.WATCH_GET_ALL)
                    ? send(COMMANDS.WATCH_GET_ALL).catch(() => null)
                    : null,
                send(COMMANDS.GROUP_GET_ALL).catch(() => null),
            ]);
            if (tg) onWatchesChange?.(tg.watches || []);
            if (gr) onGroupsChange?.(gr.groups || []);
        } catch { /* server validates cluster compatibility; ignore on failure */ }
    }

    // ── Render helpers — names that link to the object's own edit page ───────
    // A tappable name row; `icon` is a leading kind glyph, `prefix` the ↳
    // connector that marks a child row. Pass a null `onClick` for a row with
    // nothing to open (the Manual invoker heading): it renders the identical row,
    // minus the tap, so an execution method without an editor still reads as the
    // same kind of heading as the ones that have one.
    //
    // `counted` is the row's ONLY color control: it picks the row's tint and the
    // glyphs inherit it (see .behaviors-lens in index.css). Nothing in here names
    // a color of its own — a per-glyph .dim used to, which quietly beat the tint
    // and left every counted row bright-text/dim-icon.
    //
    // `disabled` marks a row whose object is switched off. This is a reverse
    // index of live wiring, so a disabled watch/routine sitting here
    // silently reading as working is the whole problem — it gets the pause glyph
    // the rest of the app already uses for "switched off" (the swipe gutter, the
    // editor banner and its Disable control), with the word on the tooltip. It
    // deliberately does not touch the row's color: that is `counted`'s single
    // decision, and a second opinion here muted the name of a row the lens had
    // just called bright. Every row kind on this page funnels through here, so
    // watches, their nested routines, and mode invokers all show it.
    function linkRow(key, label, onClick, { icon = null, prefix = null, counted = false, disabled = false, depth = 0 } = {}) {
        const Row = onClick ? 'button' : 'div';
        return (
            <Row key={key} className={`drawer-item${counted ? ' drawer-item--counted' : ''}`}
                 style={depth > 0 ? { '--indent': depth } : undefined}
                 onClick={onClick ?? undefined}>
                {prefix && <span className="row-inline shrink-0">{prefix}</span>}
                {icon   && <span className="row-inline shrink-0">{icon}</span>}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
                {disabled && (
                    <span className="row-inline shrink-0 ml-xs" title={t('editcard.disabled')}>
                        <PauseIcon size={ICON_SIZE_SM} />
                    </span>
                )}
            </Row>
        );
    }
    const emptyHint = (msg) => (
        <div className="drawer-item font-md dim">{msg}</div>
    );
    const actionRow = (label, onClick) => (
        <button className="drawer-item font-md text-accent" onClick={onClick}>
            {label}
        </button>
    );

    // Nested routine rows under an invoker. `intent`/`controlTarget` only matter
    // when the routine is opened via its watch row (kept for parity); routines
    // edit through the routine editor directly.
    //
    // `counted` (bright) marks the row that ACTS on the subject, so it depends on
    // the lens: in Watches the watch reads the subject and its routines are the
    // downstream consequence (muted), while in Controls the routine is the thing
    // touching the subject and its invoker is the context (muted).
    // Keyed on the RUN, not the routine: one schedule listing "Cool To ?=67" and
    // "Cool To ?=72" is two rows of one routine, and a routine_cid key would make
    // them one React key for two rows.
    // A routine deeper in the chain is indented under the one that runs it, and
    // only the rows that ACT on the subject take the tint: a routine kept purely
    // because something it runs acts is the PATH, not a control of this service,
    // and reading it as bright would name it as one.
    const routineChildren = (rs, keyPrefix, counted = false) => rs.map(r => linkRow(
        `${keyPrefix}-${r.key ?? r.routine_cid}`, r.name,
        () => onOpenRoutineEdit?.(r.routine_cid),
        { prefix: <CornerDownRightIcon size={ICON_SIZE_SM} />, icon: <ActionIcon size={ICON_SIZE_SM} />,
          counted: counted && r.acts !== false, depth: r.depth ?? 0, disabled: !isEnabled(r.enabled) },
    ));

    // A heading row of a Controls block: one EXECUTION METHOD that runs the
    // routines nested under it. A block may stack several (everything in it runs
    // the same routines), and every kind resolves here — schedule, device watch,
    // mode, and by-hand — so they are one row rendered one way, differing only in
    // glyph, name and what the name opens. Manual has no object behind it (a null
    // onClick), which is the only thing that sets it apart.
    const invokerRow = (inv, key) => {
        const props = inv.kind === 'watch'
            // A control invoker can be a Do schedule OR a device-change
            // (condition) watch — match the editor intent to the watch's own type,
            // not a fixed 'do', so a condition watch (e.g. one whose sources
            // were removed) opens Edit Watch, not Edit Schedule.
            ? { label: inv.record.name,
                icon:  inv.schedule ? <ScheduleDoIcon size={ICON_SIZE_SM} /> : <EyeIcon size={ICON_SIZE_SM} />,
                onClick: () => onOpenWatchEdit({ watch: inv.record, presetSource, intent: inv.schedule ? 'do' : 'condition', controlTarget }),
                disabled: !isEnabled(inv.record.enabled) }
            : inv.kind === 'mode'
            ? { label: inv.record.name,
                icon:  <ModeIcon size={ICON_SIZE_SM} />,
                onClick: () => onOpenModeEdit?.(inv.record) }
            : { label: t('behaviors.manual'), icon: <RunIcon size={ICON_SIZE_SM} />, onClick: null };
        return linkRow(`inv-${key}`, props.label, props.onClick,
            { icon: props.icon, disabled: !!props.disabled });
    };

    // ── What else is using this service ─────────────────────────────────────
    // Split by the direction the server declared: 'controls' rows DRIVE this
    // service, 'watches' rows READ it. Nothing here decides that — the registry
    // entry does, next to the column it describes, which is the only place that
    // can still be right when the relationship changes.
    //
    // One row per (kind, owner), the direct row winning over one via a group:
    // a routine checking both this service and a group it is in is one thing
    // using it, which is how subjectBehaviorCounts counts it on the card.
    const usedOnce = new Map();
    for (const u of usedBy) {
        const k = `${u.kind}\u0000${u.owner_cid}`;
        if (!usedOnce.has(k) || u.target_cid === endpoint_cid) usedOnce.set(k, u);
    }
    const drivenBy = [...usedOnce.values()].filter(u => u.lens === 'controls');
    const readBy   = [...usedOnce.values()].filter(u => u.lens === 'watches');

    // The service on the other end, resolved from the live device list. That page
    // is where the relationship is AUTHORED — the override card holds the
    // indicator picker, the interlock card holds the rule — so the row links
    // there rather than offering a second editor for a setting that has one.
    //
    // Resolved BEFORE the row is built, not inside its onClick: a cid that names
    // nothing in the list yields a row with no tap at all, rather than one that
    // looks tappable and does nothing. linkRow already renders that case (it is
    // how the "Manual only" heading works).
    function ownerService(owner_cid) {
        const dev = deviceFromCid(owner_cid, devices);
        const ep  = parseId(owner_cid).endpoint_cid;
        const svc = dev?.services?.find(s => s.endpoint_cid === ep);
        return dev && svc ? { dev, svc } : null;
    }

    // One used-by row. The label leads with what the other service DOES with this
    // one and then names it, so a column of them reads as a list of relationships
    // rather than a list of names. `counted` (bright) throughout: every one is a
    // live relationship acting on the subject, which is what the tint means on
    // the rows around it.
    const usedByRow = (u) => {
        const Icon  = usedByIcon(u.kind);
        const key   = `used-${u.kind}-${u.owner_cid}`;
        // Most owners are another SERVICE; a routine's If step is owned by the
        // routine, which is named from the routine list and opens its editor.
        const Routine_ = routines.find(r => r.routine_cid === u.owner_cid);
        const Owner    = Routine_ ? null : ownerService(u.owner_cid);
        const name     = Routine_ ? Routine_.name : fromCid(u.owner_cid).qualified;
        const onTap    = Routine_
            ? () => onOpenRoutineEdit?.(Routine_.routine_cid)
            : Owner ? () => onOpenServiceBehaviors?.(Owner.dev.node_cid ?? node_cid, Owner.svc) : null;
        // Reached through a group this service belongs to — named, the way an
        // inherited watch is.
        const viaGroup = !isGroup && u.target_cid !== endpoint_cid
            ? memberGroups.find(g => g.cluster_group_cid === u.target_cid)?.name : null;
        const label    = t(`behaviors.used_${u.kind}`, { name });
        // The registry can only see a row's own table, and an If's on/off lives
        // on its routine and its step — so the routine answers that here.
        const live     = u.kind === 'routine_condition' && Routine_
            ? routineChecksSubject(Routine_, u.target_cid) : isEnabled(u.enabled);
        return (
            <div key={key} className="behavior-set">
                {linkRow(key,
                    viaGroup ? `${label} ${t('behaviors.via_group', { name: viaGroup })}` : label,
                    onTap,
                    { icon: <Icon size={ICON_SIZE_SM} />, counted: true, disabled: !live })}
            </div>
        );
    };

    // (An alertChildren renderer stood here — a watch runs only routines now.)

    return (
        <Page open={open} title={t('behaviors.edit_title')} onClose={onClose}>
            <main className="card-grid behaviors-lens">
                {/* Who this page is about — named once, spanning the grid, so the
                    cards below don't have to repeat it in their titles. */}
                <div className="grid-section-header">
                    <span className="font-lg">{subjectQualified}</span>
                </div>

                {/* User Override — first, above the controls it suppresses. Read
                    from liveService so a saved change shows without a reopen;
                    the card decides for itself whether it applies (an on/off,
                    overridable service, the feature, DEVICE_UPDATE, something
                    driving it). No group: an override belongs to one service.
                    `driven` is the Controls lens below minus its used-by rows —
                    an override indicator is never suppressed by a hold. */}
                {!isGroup && !isKitSubject && ownerDevice && liveService && (
                    <OverrideSection
                        service={liveService}
                        driven={controlCount > 0 || !!levelCurveCid}
                        device_cid={ownerDevice.device_cid}
                        devices={devices}
                        send={send}
                    />
                )}

                {/* Safety Interlocks — the other arbiter, so it sits with
                    Override above the lenses. It decides for itself what to show
                    (rules exist, or INTERLOCK_SET and the feature to add one). */}
                {!isGroup && !isKitSubject && liveService && (
                    <InterlockSection
                        service={liveService}
                        devices={devices}
                        send={send}
                        active={active}
                    />
                )}

                {/* ★ A KIT THAT CAN BE OPERATED guards its own Open / Closed —
                    keyed on the kit cid, checked wherever the opener is pressed
                    (DeviceService._kitPressOutcomes), deleted with the kit. */}
                {isKitSubject && liveService?.kit_operable && (
                    <InterlockSection
                        service={liveService}
                        devices={devices}
                        send={send}
                        active={active}
                    />
                )}

                {/* ★ A KIT: both arbiters per MEMBER, each named — a member has
                    no page of its own (design/Kit_Types_Design.md §11), and an
                    override or interlock belongs to one service. The opener's
                    press is the kit's card above, not its own. `driven` is the
                    member's own controls, counted as its card counts them. */}
                {isKitSubject && kitMembers(kitDevice, devices).map(({ svc, dev }) => {
                    const counts = subjectBehaviorCounts(
                        { endpoint_cids: [svc.endpoint_cid], level_curve_cid: svc.level_curve_cid },
                        { watches, routines, groups, modes });
                    const member = kitMemberLabel(svc);
                    return (
                        <Fragment key={svc.endpoint_cid}>
                            <OverrideSection
                                service={svc}
                                driven={counts.routines + counts.schedules + counts.curves > 0}
                                device_cid={dev.device_cid}
                                devices={devices}
                                send={send}
                                member={member}
                            />
                            <InterlockSection
                                service={svc}
                                devices={devices}
                                send={send}
                                active={active}
                                member={member}
                            />
                        </Fragment>
                    );
                })}

                {/* "Control this" — invoker-rooted hierarchy, grouped by kind.
                    Each row links to the shared object's editor (affects all
                    participants), same stance as group/shared-routine. */}
                {(canControl || drivenBy.length > 0) && (
                    <CollapseCard
                        title={t('behaviors.controls')}
                        defaultExpanded={true}
                        persistKey="svc-control"
                        headerRight={(
                            <button className="btn btn-icon btn-icon--small ml-auto" title={t('behaviors.add_control')}
                                    onClick={e => { e.stopPropagation(); setControlAddOpen(true); }}>
                                <AddIcon />
                            </button>
                        )}
                    >
                        {/* The standing controller, first: a curve is always in
                            effect while the blocks below are episodic. It is a
                            plain linkRow like every other row here — the name
                            opens the curve's own editor — so the assigning half
                            lives in the ＋ picklist instead, which is where the
                            other things that control this service are added. */}
                        {curveCapable && (
                            <CurvePicker
                                value={levelCurveCid}
                                onChange={assignLevelCurve}
                                send={send}
                                active={active}
                                open={curveSheetOpen}
                                onClose={() => setCurveSheetOpen(false)}
                                onCreateCurve={curvesOffered ? onAddCurve : undefined}
                                newCurveId={newCurveId}
                                onConsumeNewCurve={onConsumeNewCurve}
                                renderRow={curve => (
                                    <div className="behavior-set">
                                        {linkRow(`curve-${curve.curve_cid}`, curve.name,
                                            () => onEditCurve?.(curve),
                                            { icon: <CurveIcon size={ICON_SIZE_SM} />, counted: true })}
                                    </div>
                                )}
                            />
                        )}

                        {/* Then the other standing drivers with no card of their
                            own — an override indicator, and whatever the registry
                            declares next. Above the blocks for the same reason
                            the curve is: they act continuously, the blocks are
                            episodic. */}
                        {drivenBy.map(usedByRow)}

                        {/* "Nothing controls this" must not sit under an assigned
                            curve or a used-by row — each of those IS something
                            controlling it. */}
                        {controlCount === 0 && !levelCurveCid && drivenBy.length === 0
                            && emptyHint(t('behaviors.control_none'))}

                        {/* Each block = the execution methods that run the SAME
                            routines over this subject, stacked, with those
                            routines nested once beneath them — "Manual only"
                            included, since being run by hand is how those
                            routines execute. `.behavior-set` pulls the rows of
                            one block tight and rules off the next, so the
                            routines read as tied to the methods above them, not
                            as a flat list. */}
                        {controlBlocks.map(({ key, invokers, routines: rs }) => (
                            <div key={`blk-${key}`} className="behavior-set">
                                {invokers.map(inv => invokerRow(inv, `${key}-${inv.key}`))}
                                {routineChildren(rs, `blk-${key}`, true)}
                            </div>
                        ))}
                    </CollapseCard>
                )}

                {/* "When this changes" — service changes → watch fires → routines. */}
                {(canWatch || readBy.length > 0) && (
                    <CollapseCard
                        title={t('behaviors.watches')}
                        defaultExpanded={true}
                        persistKey="svc-when"
                        headerRight={(
                            <button className="btn btn-icon btn-icon--small ml-auto" title={t('behaviors.add_watch')}
                                    onClick={e => { e.stopPropagation(); onOpenWatchEdit({ watch: null, presetSource, intent: 'condition' }); }}>
                                <AddIcon />
                            </button>
                        )}
                    >
                        {/* The standing readers first — a safety interlock reads
                            this service on every command to what it guards, while
                            the watches below fire on change. */}
                        {readBy.map(usedByRow)}

                        {whenBlocks.length === 0 && readBy.length === 0
                            && emptyHint(t('behaviors.when_none'))}
                        {/* Each block = the watches that fire the SAME things,
                            stacked, with those things named once beneath them. */}
                        {whenBlocks.map(({ key, sources, routines: rs }) => (
                            <div key={`blk-${key}`} className="behavior-set">
                                {sources.map(({ watch, viaGroup, groupCid: gc }) => linkRow(
                                    `w-${watch.watch_cid}`,
                                    viaGroup ? `${watch.name} ${t('behaviors.via_group', { name: viaGroup })}` : watch.name,
                                    () => onOpenWatchEdit({
                                        watch,
                                        presetSource: gc ? { cluster_group_cid: gc } : presetSource,
                                        intent: 'condition',
                                    }),
                                    { icon: watchFireMode(watch) === 'schedule_do' ? <ScheduleDoIcon size={ICON_SIZE_SM} /> : <EyeIcon size={ICON_SIZE_SM} />, counted: true, disabled: !isEnabled(watch.enabled) },
                                ))}
                                {routineChildren(rs, `blk-${key}`)}
                            </div>
                        ))}
                        {addExistingCandidates.length > 0 && actionRow(t('behaviors.add_to_existing'), () => setAddExistingOpen(true))}
                    </CollapseCard>
                )}

                {!canWatch && !canControl && usedBy.length === 0
                    && emptyHint(t('behaviors.none_capable'))}
            </main>

            {/* Add-to-existing: pick a watch → open it with the add-source form
                pre-seeded to this service (grows its inline source set). */}
            <BottomSheet
                open={addExistingOpen}
                title={t('behaviors.add_to_existing')}
                options={addExistingCandidates.map(tg => ({ value: tg.watch_cid, label: tg.name }))}
                onSelect={pickAddExisting}
                onClose={() => setAddExistingOpen(false)}
            />

            {/* Local-vs-group choice when the chosen watch references a group this
                service can join (decision #16). */}
            <BottomSheet
                open={!!groupChoice}
                title={t('behaviors.add_how')}
                options={[
                    { value: '__individual__', label: t('behaviors.add_individual') },
                    ...(groupChoice ? compatibleGroupsFor(groupChoice).map(c => ({
                        value: c.group.cluster_group_cid,
                        label: t('behaviors.add_to_group', { name: c.group.name, count: c.count }),
                    })) : []),
                ]}
                onSelect={chooseGroupOption}
                onClose={() => setGroupChoice(null)}
            />

            {/* Control ＋ — pick what drives this control: a standing curve, a
                clock (Do schedule) or another device changing. The curve
                entry leads (it is the standing controller) and is the ONLY way
                in: unassigned it offers a curve, assigned it opens the same
                sheet to swap it or pick "None" to drop it. */}
            <BottomSheet
                open={controlAddOpen}
                title={t('behaviors.add_control')}
                options={[
                    ...(curveCapable ? [{ value: 'curve', label: (
                        <span className="col gap-xs text-left">
                            <span>{levelCurveCid ? t('behaviors.control_curve_change') : t('behaviors.control_curve')}</span>
                            <span className="font-sm dim">{t('behaviors.control_curve_desc')}</span>
                        </span>
                    ) }] : []),
                    { value: 'device', label: (
                        <span className="col gap-xs text-left">
                            <span>{t('behaviors.control_device')}</span>
                            <span className="font-sm dim">{t('behaviors.control_device_desc')}</span>
                        </span>
                    ) },
                    { value: 'schedule_do', label: (
                        <span className="col gap-xs text-left">
                            <span>{t('behaviors.control_schedule')}</span>
                            <span className="font-sm dim">{t('behaviors.control_schedule_desc')}</span>
                        </span>
                    ) },
                    { value: 'routine', label: (
                        <span className="col gap-xs text-left">
                            <span>{t('behaviors.control_routine')}</span>
                            <span className="font-sm dim">{t('behaviors.control_routine_desc')}</span>
                        </span>
                    ) },
                ]}
                onSelect={kind => {
                    setControlAddOpen(false);
                    if      (kind === 'curve')    setCurveSheetOpen(true);
                    // Offer existing Do schedules to add this service to (list + New),
                    // unless there are none — then go straight to a new one.
                    else if (kind === 'schedule_do') {
                        if (scheduleAddCandidates.length > 0) setScheduleAddOpen(true);
                        else onOpenWatchEdit({ watch: null, presetSource, intent: 'do', controlTarget });
                    }
                    else if (kind === 'routine')  onOpenRoutineEdit?.(null, { presetTarget: controlTarget });
                    else                          onOpenWatchEdit({ watch: null, intent: 'condition', controlTarget });
                }}
                onClose={() => setControlAddOpen(false)}
            />

            {/* Add-to-existing Do schedule: pick a schedule this service isn't on yet
                (or ＋ New schedule…) → open that Do schedule seeded to this service,
                its Run picklist already scoped to routines that control it, so the
                user decides what happens when it fires. Mirrors the Watches card's
                "add to existing". */}
            <BottomSheet
                open={scheduleAddOpen}
                title={t('behaviors.add_to_schedule')}
                options={[
                    ...scheduleAddCandidates.map(tg => ({ value: tg.watch_cid, label: tg.name })),
                    ...newItemOption(ADD_SCHEDULE, t('noun.schedule')),
                ]}
                onSelect={cid => {
                    setScheduleAddOpen(false);
                    const watch = cid === ADD_SCHEDULE ? null : (watches.find(w => w.watch_cid === cid) ?? null);
                    onOpenWatchEdit({ watch, presetSource, intent: 'do', controlTarget });
                }}
                onClose={() => setScheduleAddOpen(false)}
            />
        </Page>
    );
}
