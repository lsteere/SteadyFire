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
//   • "Watches" — the subject as a SOURCE (outbound edges): each
//     watch reading one of its attributes, with the routine(s) that watch runs
//     nested beneath it (service changes → watch fires → routine runs).
//
//   • "Controls" — the subject as a TARGET (inbound edges): everything
//     that drives it, INVOKER-ROOTED (invoker → routine(s) → this service), the
//     same shape as the Watches lens above. A schedule (or mode, or device
//     watch) that runs three routines over this service is ONE thing the user
//     set up, so it names itself ONCE and every routine it runs nests beneath
//     it; a small kind glyph marks the invoker (schedule/device watch or mode).
//     Routines nothing here invokes are run by hand (or by another routine), so
//     they nest under a "Manual only" heading — by-hand is an execution method
//     like the rest, and it appears only when nothing else executes them.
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
// Above both lenses sits the User Override card (_overrideCard) — not a lens at
// all but the ARBITER over them: while a hold is engaged it suppresses every
// watch, routine and mode listed below, so the page would otherwise explain a
// service's behavior while omitting the one thing currently overruling it. It
// also surfaces the live hold and its release, which is the real answer to "why
// is this ignoring its schedule?".
//
// A lens is shown only when the subject is CAPABLE of it (decision #12): the
// Watches lens needs watchable attributes; the Controls lens needs
// commands/writable attributes. An incapable lens collapses away entirely; a
// capable-but-empty lens shows just its ＋ and an empty hint.
//
// Editing/adding routes through the same shared editors (pageWatchEdit /
// pageRoutineEdit / pageModeEdit) as every other surface — the lens fixes the
// authoring intent ('condition' vs 'program') so the editor never shows a type
// toggle (infer-from-context).
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { stripAutoName } from '../../../shared/Utils.js';
import {
    deviceFromCid,
    watchFireMode,
    watchWatchesEndpoint,
    watchWatchesGroup,
    watchRoutineCids,
    watchAlertIds,
    routineControlsEndpoint,
    routineControlsGroup,
    pickLevelAttr,
} from '../utils/helpers.js';
import Page          from './_page.jsx';
import CollapseCard  from './_collapseCard.jsx';
import BottomSheet, { newItemOption } from './_bottomSheet.jsx';
import CurvePicker   from './_curvePicker.jsx';
import OverrideCard  from './_overrideCard.jsx';
import { AddIcon, EyeIcon, ScheduleIcon, ModeIcon, ActionIcon, AlertIcon, RunIcon, PauseIcon, CurveIcon, CornerDownRightIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useT }      from '../context/I18nContext.jsx';
import { useLabel }  from '../context/LabelContext.jsx';
import { useUser }   from '../context/UserContext.js';

// Sentinel for the "＋ New schedule…" row in the add-to-schedule picker.
const ADD_SCHEDULE = '__add_schedule__';

export default function ServiceBehaviorsPage({
    open, send, service, group = null, node_cid, devices, onClose,
    onOpenWatchEdit, onOpenRoutineEdit, onOpenModeEdit, onOpenAlertEdit,
    watches = [], routines = [], groups = [], modes = [], alerts = [],
    onWatchesChange, onGroupsChange, onRoutinesChange,
    // Brightness time-curve row (Controls lens). `active` is the pane-active flag
    // from renderPage — it drives the curve-list reload and the "＋ New curve…"
    // return detection, so it must be wired for that round-trip to close.
    active,
    onAddCurve, onEditCurve, newCurveId, onConsumeNewCurve,
}) {
    const { t } = useT();
    const { user } = useUser();
    const { service: labelService, device: labelDevice } = useLabel();

    // The behavior SUBJECT is either a service (endpoint) or a group. Both share
    // the same lenses and editors; only the matching / preset / capability source
    // differs. Endpoint-only fan-out (joining/promoting groups, attach-to-program)
    // is gated to services — a group is already the shared subject.
    const isGroup      = !!group;
    const groupCid     = isGroup ? group.device_cid : null;
    const endpoint_cid = isGroup ? null : (service?.endpoint_cid ?? null);
    const epCids       = endpoint_cid ? [endpoint_cid] : [];
    // Page subject identity, shown once at the top. The cards below are then just
    // "Watches" / "Controls" — naming the subject in every card title only
    // repeated what the header already says. fullPath gives the explicit
    // "where exactly" location rather than the minimal disambiguating suffix,
    // which is what you want when the page is ABOUT this one subject.
    const { qualified: subjectQualified } = isGroup
        ? labelDevice(group, { fullPath: true })
        : labelService(service, deviceFromCid(endpoint_cid ?? node_cid, devices), { fullPath: true });
    const presetSource = isGroup ? { cluster_group_cid: groupCid } : { node_cid, endpoint_cid };
    const controlTarget = isGroup ? groupCid : endpoint_cid;

    // Behavior data (watches/routines/groups/modes) is App's live state via
    // props, so anything created in the editor appears here immediately. Only the
    // per-subject capability flags are loaded locally.
    const [canWatch,   setCanWatch]   = useState(false);
    const [canControl, setCanControl] = useState(false);
    const [addExistingOpen, setAddExistingOpen] = useState(false);
    // When the chosen add-to-existing watch references a group this service could
    // join, hold it here so the user can pick: add individually vs add to the
    // group (affects every behavior using it) — decision #16.
    const [groupChoice, setGroupChoice] = useState(null); // the chosen watch
    const [controlAddOpen, setControlAddOpen] = useState(false);
    // The "which existing program?" sheet, opened when "On a schedule" is picked
    // and programs already exist — pick one to add this service to, or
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

    const routineMap = new Map((routines || []).map(r => [r.routine_cid, r]));
    const alertMap   = new Map((alerts || []).map(a => [a.alert_id, a]));
    const routineHitsSubject = (r) => isGroup
        ? routineControlsGroup(r, groupCid)
        : routineControlsEndpoint(r, epCids, groups);
    // The routine objects a watch/mode runs that actually act on THIS subject.
    const subjectRoutinesOf = (cids) => (cids || [])
        .map(c => routineMap.get(c)).filter(r => r && routineHitsSubject(r));

    // The cluster ids this service offers — used to decide which groups it can join.
    const svcClusterIds = new Set((service?.primary_attrs || [])
        .map(a => (a.cluster_cid ? parseId(a.cluster_cid).cluster_id : null)).filter(x => x != null));

    // Groups this service belongs to (for inherited source watches). N/A for a group.
    const memberGroups = isGroup ? [] : (groups || []).filter(g =>
        (g.members || []).some(m => epCids.some(ep => m.startsWith(ep + '.'))));

    // ── "When this changes" — this subject as a SOURCE ──────────────────────
    // [{ watch, viaGroup, groupCid, routines }] — direct sources first, then
    // (service only) group-inherited. `routines` = everything the watch runs, so
    // each row reads "when this changes → watch fires → these routines run".
    const whenRows = [];
    const seenWhen = new Set();
    for (const tg of watches) {
        const isSource = isGroup ? watchWatchesGroup(tg, groupCid) : watchWatchesEndpoint(tg, epCids);
        if (isSource) {
            whenRows.push({ watch: tg, routines: subjectRoutinesAll(tg), alerts: subjectAlertsAll(tg) });
            seenWhen.add(tg.watch_cid);
        }
    }
    for (const g of memberGroups) {
        for (const tg of watches) {
            if (seenWhen.has(tg.watch_cid)) continue;
            if (watchWatchesGroup(tg, g.cluster_group_cid)) {
                whenRows.push({ watch: tg, viaGroup: g.name, groupCid: g.cluster_group_cid, routines: subjectRoutinesAll(tg), alerts: subjectAlertsAll(tg) });
                seenWhen.add(tg.watch_cid);
            }
        }
    }
    function subjectRoutinesAll(tg) {
        return watchRoutineCids(tg).map(c => routineMap.get(c)).filter(Boolean);
    }
    // The alerts a watch fires. Per-source run alerts always resolve (their name
    // rides along in s.run); watch-default alerts resolve via the alerts list.
    function subjectAlertsAll(tg) {
        return watchAlertIds(tg)
            .map(id => alertMap.get(id) ?? { alert_id: id, name: _alertName(tg, id) })
            .filter(a => a && a.name);
    }
    // Fallback name for a per-source alert not present in the alerts list.
    function _alertName(tg, id) {
        for (const s of (tg.sources || []))
            for (const r of (s.run || []))
                if (r.kind === 'alert' && r.action_cid === id) return r.name;
        return null;
    }

    // Fan-out tier 2 (decision #6): existing condition watches this service is
    // NOT already part of — "add to existing" grows their inline source set.
    const addExistingCandidates = watches.filter(tg =>
        watchFireMode(tg) !== 'schedule' && !seenWhen.has(tg.watch_cid));

    // The control-side twin of addExistingCandidates: existing PROGRAMS
    // (schedule-fired watches) that don't already control this service, offered
    // when "On a schedule" is picked so a new light can join "Evening Lights"
    // instead of forcing a brand-new program every time. A program already
    // driving this service runs a routine that hits it (subjectRoutinesOf
    // non-empty), so those are excluded — you'd edit it from the Controls list.
    const scheduleAddCandidates = watches.filter(tg =>
        watchFireMode(tg) === 'schedule' && subjectRoutinesOf(watchRoutineCids(tg)).length === 0);

    // ── "Control this" — invoker-rooted hierarchy (invoker → routine(s)) ────
    // Pivot on the INVOKER so every routine it runs over this subject sits under
    // the one heading. Pivoting on the routine instead re-listed the same
    // schedule once per routine it ran, which read as several unrelated things
    // driving the service when it is one. Each block:
    // { key, inv:{kind, record?, schedule?}, routines:[] }. Routines nothing here
    // invokes are run BY HAND (or by another routine), which is itself an
    // execution method — so they gather under one 'manual' invoker heading rather
    // than standing as bare tagged rows. Manual is listed only when it applies:
    // a routine reached by a schedule/watch/mode appears under that instead.
    // Names are compared WITHOUT the auto marker — a leading "*" would sort
    // every auto-named object ahead of the rest.
    const byName = (a, b) => stripAutoName(a.name).localeCompare(stripAutoName(b.name));
    const controlBlocks       = [];
    const invokedRoutineCids  = new Set();
    const addInvokerBlock = (inv, key, routine_cids) => {
        const rs = subjectRoutinesOf(routine_cids).sort(byName);
        if (rs.length === 0) return;
        for (const r of rs) invokedRoutineCids.add(r.routine_cid);
        controlBlocks.push({ key, inv, routines: rs });
    };
    for (const tg of watches)
        addInvokerBlock({ kind: 'watch', record: tg, schedule: watchFireMode(tg) === 'schedule' },
            `w-${tg.watch_cid}`, watchRoutineCids(tg));
    for (const m of (modes || []))
        addInvokerBlock({ kind: 'mode', record: m }, `m-${m.mode_cid ?? m.name}`, m.routine_cids);
    // Invoked blocks first (alphabetical by invoker), then the manual block last.
    controlBlocks.sort((a, b) => byName(a.inv.record, b.inv.record));
    const manualRoutines = (routines || [])
        .filter(r => routineHitsSubject(r) && !invokedRoutineCids.has(r.routine_cid)).sort(byName);
    if (manualRoutines.length > 0)
        controlBlocks.push({ key: 'manual', inv: { kind: 'manual' }, routines: manualRoutines });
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
    const curveCapable  = !isGroup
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
        for (const s of (tg.sources || [])) {
            if (s.target_type !== 'group' || !s.target_cid) continue;
            const colon     = s.target_cid.indexOf(':');
            const group_cid = colon >= 0 ? s.target_cid.slice(0, colon) : s.target_cid;
            if (out.some(o => o.group.cluster_group_cid === group_cid)) continue;
            const group = (groups || []).find(g => g.cluster_group_cid === group_cid);
            if (!group) continue;
            const groupClusterId = group.members?.[0] ? parseId(group.members[0]).cluster_id : undefined;
            if (!groupClusterId || !svcClusterIds.has(groupClusterId)) continue;
            const cluster_cid = `${endpoint_cid}.${groupClusterId}`;
            if ((group.members || []).includes(cluster_cid)) continue;  // already in
            const count = watches.filter(t => (t.sources || []).some(x =>
                x.target_type === 'group' && (x.target_cid || '').startsWith(group_cid + ':'))).length;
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
                send(COMMANDS.WATCH_GET_ALL).catch(() => null),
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
    // `counted` is the row's ONLY colour control: it picks the row's tint and the
    // glyphs inherit it (see .behaviors-lens in index.css). Nothing in here names
    // a colour of its own — a per-glyph .dim used to, which quietly beat the tint
    // and left every counted row bright-text/dim-icon.
    //
    // `disabled` marks a row whose object is switched off. This is a reverse
    // index of live wiring, so a disabled watch/routine/alert sitting here
    // silently reading as working is the whole problem — it gets the pause glyph
    // the rest of the app already uses for "switched off" (the swipe gutter, the
    // editor banner and its Disable control), with the word on the tooltip. It
    // deliberately does not touch the row's colour: that is `counted`'s single
    // decision, and a second opinion here muted the name of a row the lens had
    // just called bright. Every row kind on this page funnels through here, so
    // watches, their nested routines and alerts, and mode invokers all show it.
    function linkRow(key, label, onClick, { icon = null, prefix = null, counted = false, disabled = false } = {}) {
        const Row = onClick ? 'button' : 'div';
        return (
            <Row key={key} className={`drawer-item${counted ? ' drawer-item--counted' : ''}`} onClick={onClick ?? undefined}>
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
    const routineChildren = (rs, keyPrefix, counted = false) => rs.map(r => linkRow(
        `${keyPrefix}-${r.routine_cid}`, r.name,
        () => onOpenRoutineEdit?.(r.routine_cid),
        { prefix: <CornerDownRightIcon size={ICON_SIZE_SM} />, icon: <ActionIcon size={ICON_SIZE_SM} />, counted, disabled: r.enabled === 0 },
    ));

    // The heading row of one Controls block: the EXECUTION METHOD that runs the
    // routines nested under it. Every kind resolves here — schedule, device watch,
    // mode, and by-hand — so they are one row rendered one way, differing only in
    // glyph, name and what the name opens. Manual has no object behind it (a null
    // onClick), which is the only thing that sets it apart.
    const invokerRow = (inv, key) => {
        const props = inv.kind === 'watch'
            // A control invoker can be a schedule (program) OR a device-change
            // (condition) watch — match the editor intent to the watch's own type,
            // not a fixed 'program', so a condition watch (e.g. one whose sources
            // were removed) opens Edit Watch, not Edit Schedule.
            ? { label: inv.record.name,
                icon:  inv.schedule ? <ScheduleIcon size={ICON_SIZE_SM} /> : <EyeIcon size={ICON_SIZE_SM} />,
                onClick: () => onOpenWatchEdit({ watch: inv.record, presetSource, intent: inv.schedule ? 'program' : 'condition', controlTarget }),
                disabled: inv.record.enabled === 0 }
            : inv.kind === 'mode'
            ? { label: inv.record.name,
                icon:  <ModeIcon size={ICON_SIZE_SM} />,
                onClick: () => onOpenModeEdit?.(inv.record) }
            : { label: t('behaviors.manual'), icon: <RunIcon size={ICON_SIZE_SM} />, onClick: null };
        return linkRow(`inv-${key}`, props.label, props.onClick,
            { icon: props.icon, disabled: !!props.disabled });
    };

    // Alerts a watch fires — rendered exactly like routine children, but with the
    // alert glyph and routed to the alert editor.
    const alertChildren = (as, keyPrefix) => as.map(a => linkRow(
        `${keyPrefix}-alert-${a.alert_id}`, a.name,
        () => onOpenAlertEdit?.(a),
        // An alert's enabled flag is is_active; a per-source alert resolved by
        // name only (not in the alerts list) carries no flag, so it stays plain.
        { prefix: <CornerDownRightIcon size={ICON_SIZE_SM} />, icon: <AlertIcon size={ICON_SIZE_SM} />, disabled: a.is_active === 0 },
    ));

    return (
        <Page open={open} title={t('behaviors.edit_title')} onClose={onClose}>
            <main className="card-grid behaviors-lens">
                {/* Who this page is about — named once, spanning the grid, so the
                    cards below don't have to repeat it in their titles. */}
                <div className="grid-section-header">
                    <span className="font-lg">{subjectQualified}</span>
                </div>

                {/* User Override — the arbiter above the lenses: while a hold is
                    engaged it suppresses every watch, routine and mode below, so
                    it leads the page (and shows the live hold, with the release
                    that ends it). Endpoint-scoped like the curve, so never for a
                    group; the card decides for itself whether it applies. */}
                {!isGroup && (
                    <OverrideCard
                        service={liveService}
                        device_cid={ownerDevice?.device_cid}
                        devices={devices}
                        send={send}
                        active={active}
                    />
                )}

                {/* "Control this" — invoker-rooted hierarchy, grouped by kind.
                    Each row links to the shared object's editor (affects all
                    participants), same stance as group/shared-routine. */}
                {canControl && (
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
                                onCreateCurve={onAddCurve}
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

                        {/* "Nothing controls this" must not sit under an assigned
                            curve — that IS something controlling it. */}
                        {controlCount === 0 && !levelCurveCid && emptyHint(t('behaviors.control_none'))}

                        {/* Each block = one execution method, named once, with every
                            routine it runs over this subject nested beneath it —
                            "Manual only" included, since being run by hand is how
                            those routines execute. `.behavior-set` pulls the rows of
                            one block tight and rules off the next, so a schedule's
                            routines read as tied to it, not as a flat list. */}
                        {controlBlocks.map(({ key, inv, routines: rs }) => (
                            <div key={`blk-${key}`} className="behavior-set">
                                {invokerRow(inv, key)}
                                {routineChildren(rs, `blk-${key}`, true)}
                            </div>
                        ))}
                    </CollapseCard>
                )}

                {/* "When this changes" — service changes → watch fires → routines. */}
                {canWatch && (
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
                        {whenRows.length === 0 && emptyHint(t('behaviors.when_none'))}
                        {whenRows.map(({ watch, viaGroup, groupCid: gc, routines: rs, alerts: as }) => (
                            <div key={watch.watch_cid} className="behavior-set">
                                {linkRow(
                                    `w-${watch.watch_cid}`,
                                    viaGroup ? `${watch.name} ${t('behaviors.via_group', { name: viaGroup })}` : watch.name,
                                    () => onOpenWatchEdit({
                                        watch,
                                        presetSource: gc ? { cluster_group_cid: gc } : presetSource,
                                        intent: 'condition',
                                    }),
                                    { icon: watchFireMode(watch) === 'schedule' ? <ScheduleIcon size={ICON_SIZE_SM} /> : <EyeIcon size={ICON_SIZE_SM} />, counted: true, disabled: watch.enabled === 0 },
                                )}
                                {routineChildren(rs, `w-${watch.watch_cid}`)}
                                {alertChildren(as, `w-${watch.watch_cid}`)}
                            </div>
                        ))}
                        {addExistingCandidates.length > 0 && actionRow(t('behaviors.add_to_existing'), () => setAddExistingOpen(true))}
                    </CollapseCard>
                )}

                {!canWatch && !canControl && emptyHint(t('behaviors.none_capable'))}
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
                clock (schedule program) or another device changing. The curve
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
                    { value: 'schedule', label: (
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
                    // Offer existing programs to add this service to (list + New),
                    // unless there are none — then go straight to a new one.
                    else if (kind === 'schedule') {
                        if (scheduleAddCandidates.length > 0) setScheduleAddOpen(true);
                        else onOpenWatchEdit({ watch: null, presetSource, intent: 'program', controlTarget });
                    }
                    else if (kind === 'routine')  onOpenRoutineEdit?.(null, { presetTarget: controlTarget });
                    else                          onOpenWatchEdit({ watch: null, intent: 'condition', controlTarget });
                }}
                onClose={() => setControlAddOpen(false)}
            />

            {/* Add-to-existing program: pick a schedule this service isn't on yet
                (or ＋ New schedule…) → open that program seeded to this service,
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
                    onOpenWatchEdit({ watch, presetSource, intent: 'program', controlTarget });
                }}
                onClose={() => setScheduleAddOpen(false)}
            />
        </Page>
    );
}
