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
//   • "When [service] changes" — the subject as a SOURCE (outbound edges): each
//     watch reading one of its attributes, with the routine(s) that watch runs
//     nested beneath it (service changes → watch fires → routine runs).
//
//   • "Control [service]" — the subject as a TARGET (inbound edges): everything
//     that drives it, ROUTINE-ROOTED (invoker(s) → routine → this service). The
//     routine is what actually touches the service; watches and modes are just
//     invokers of it, so we pivot on the routine: every invoker that runs the
//     same routine stacks above it and the routine shows ONCE (a small kind
//     glyph marks each invoker — schedule/device watch or mode). A routine with
//     no invoker is run manually or by another routine ("(manual)").
//
// A lens is shown only when the subject is CAPABLE of it (decision #12): the
// "When changes" lens needs triggerable attributes; the "Control" lens needs
// commands/writable attributes. An incapable lens collapses away entirely; a
// capable-but-empty lens shows just its ＋ and an empty hint.
//
// Editing/adding routes through the same shared editors (pageWatchEdit /
// pageRoutineEdit / pageModeEdit) as every other surface — the lens fixes the
// authoring intent ('condition' vs 'program') so the editor never shows a type
// toggle (infer-from-context).
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import {
    serviceLabel,
    deviceLabel,
    watchFireMode,
    watchWatchesEndpoint,
    watchWatchesGroup,
    watchRoutineCids,
    watchAlertIds,
    routineControlsEndpoint,
    routineControlsGroup,
} from '../utils/helpers.js';
import Page          from './_page.jsx';
import ModalConfirm  from './_modalConfirm.jsx';
import CollapseCard  from './_collapseCard.jsx';
import BottomSheet   from './_bottomSheet.jsx';
import { AddIcon, EyeIcon, ScheduleIcon, ModeIcon, ActionIcon, AlertIcon, RunIcon, CornerDownRightIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useT }      from '../context/I18nContext.jsx';

export default function ServiceBehaviorsPage({
    open, send, service, group = null, node_cid, devices, onClose,
    onOpenWatchEdit, onOpenRoutineEdit, onOpenModeEdit, onOpenAlertEdit,
    triggers = [], routines = [], groups = [], modes = [], alerts = [],
    onTriggersChange, onGroupsChange, onRoutinesChange,
}) {
    const { t } = useT();

    // The behavior SUBJECT is either a service (endpoint) or a group. Both share
    // the same lenses and editors; only the matching / preset / capability source
    // differs. Endpoint-only fan-out (joining/promoting groups, attach-to-program)
    // is gated to services — a group is already the shared subject.
    const isGroup      = !!group;
    const groupCid     = isGroup ? group.device_cid : null;
    const endpoint_cid = isGroup ? null : (service?.endpoint_cid ?? null);
    const epCids       = endpoint_cid ? [endpoint_cid] : [];
    const subjectLabel = isGroup ? (group.name || deviceLabel(group)) : (service ? serviceLabel(service) : '');
    const presetSource = isGroup ? { cluster_group_cid: groupCid } : { node_cid, endpoint_cid };
    const controlTarget = isGroup ? groupCid : endpoint_cid;

    // Behavior data (triggers/routines/groups/modes) is App's live state via
    // props, so anything created in the editor appears here immediately. Only the
    // per-subject capability flags are loaded locally.
    const [canWatch,   setCanWatch]   = useState(false);
    const [canControl, setCanControl] = useState(false);
    const [addExistingOpen, setAddExistingOpen] = useState(false);
    // When the chosen add-to-existing watch references a group this service could
    // join, hold it here so the user can pick: add individually vs add to the
    // group (affects every behavior using it) — decision #16.
    const [groupChoice, setGroupChoice] = useState(null); // the chosen trigger
    const [controlAddOpen, setControlAddOpen] = useState(false);
    // Ask #4 — add THIS service to an existing program (fan-out on the program's
    // target set). programAddOpen = the picker; attachConfirm = the shared-routine
    // warning before a repoint that also touches other behaviors (Option A).
    const [programAddOpen, setProgramAddOpen] = useState(false);
    const [attachConfirm,  setAttachConfirm]  = useState(null); // { plan, shared }

    // Capability: does this subject have triggerable attrs / controllable
    // actions? Per-subject, so not derivable from the global behavior lists.
    useEffect(() => {
        if (!open || (!endpoint_cid && !groupCid)) return;
        let cancelled = false;
        (async () => {
            const [attrs, acts] = isGroup
                ? await Promise.all([
                    send(COMMANDS.TRIGGER_GET_GROUP_ATTRS,   { cluster_group_cid: groupCid }).catch(() => ({ attrs: [] })),
                    send(COMMANDS.ROUTINE_GET_GROUP_ACTIONS,  { cluster_group_cid: groupCid }).catch(() => ({ actions: [] })),
                ])
                : await Promise.all([
                    send(COMMANDS.TRIGGER_GET_ENDPOINT_ATTRS, { endpoint_cid }).catch(() => ({ attrs: [] })),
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
    // [{ trigger, viaGroup, groupCid, routines }] — direct sources first, then
    // (service only) group-inherited. `routines` = everything the watch runs, so
    // each row reads "when this changes → watch fires → these routines run".
    const whenRows = [];
    const seenWhen = new Set();
    for (const tg of triggers) {
        const isSource = isGroup ? watchWatchesGroup(tg, groupCid) : watchWatchesEndpoint(tg, epCids);
        if (isSource) {
            whenRows.push({ trigger: tg, routines: subjectRoutinesAll(tg), alerts: subjectAlertsAll(tg) });
            seenWhen.add(tg.trigger_cid);
        }
    }
    for (const g of memberGroups) {
        for (const tg of triggers) {
            if (seenWhen.has(tg.trigger_cid)) continue;
            if (watchWatchesGroup(tg, g.cluster_group_cid)) {
                whenRows.push({ trigger: tg, viaGroup: g.name, groupCid: g.cluster_group_cid, routines: subjectRoutinesAll(tg), alerts: subjectAlertsAll(tg) });
                seenWhen.add(tg.trigger_cid);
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
    const addExistingCandidates = triggers.filter(tg =>
        watchFireMode(tg) !== 'schedule' && !seenWhen.has(tg.trigger_cid));

    // ── "Control this" — routine-rooted hierarchy (invoker(s) → routine) ────
    // Pivot on the ROUTINE (it's what actually touches the service) so several
    // invokers that run the SAME routine stack together and the routine shows
    // once. Each block: { routine, invokers:[{kind, record, schedule?}] }; a
    // block with zero invokers is a DIRECT routine (manual run / Run-Routine).
    const controlByRoutine = new Map();
    const blockFor = (r) => {
        if (!controlByRoutine.has(r.routine_cid)) controlByRoutine.set(r.routine_cid, { routine: r, invokers: [] });
        return controlByRoutine.get(r.routine_cid);
    };
    for (const tg of triggers)
        for (const r of subjectRoutinesOf(watchRoutineCids(tg)))
            blockFor(r).invokers.push({ kind: 'watch', record: tg, schedule: watchFireMode(tg) === 'schedule' });
    for (const m of (modes || []))
        for (const r of subjectRoutinesOf(m.routine_cids))
            blockFor(r).invokers.push({ kind: 'mode', record: m });
    for (const r of (routines || []))
        if (routineHitsSubject(r) && !controlByRoutine.has(r.routine_cid)) blockFor(r);
    // Invoked blocks first, then direct; alphabetical by routine within each.
    const controlBlocks = [...controlByRoutine.values()].sort((a, b) =>
        ((b.invokers.length > 0) - (a.invokers.length > 0)) || a.routine.name.localeCompare(b.routine.name));
    const controlCount = controlBlocks.length;

    // ── Ask #4: attach THIS service to an existing program ──────────────────
    // A program controls a device because its routine targets that device's
    // cluster. To also drive this service, work out how to make the program's
    // routines act on it: join a joinable group the routine already targets, OR
    // promote a single-cluster target to a new group (carrying the existing
    // target + this service) and repoint the routine's matching actions.
    function computeAttachPlan(tg) {
        const joinGroups = new Map();  // group_cid → this service's cluster_cid to add
        const byCluster  = new Map();  // cluster_id → { existing:Set(cluster_cid), repoints:[{routine_cid, actionIndex}] }
        for (const rcid of watchRoutineCids(tg)) {
            const routine = routineMap.get(rcid);
            if (!routine) continue;
            (routine.actions || []).forEach((a, idx) => {
                const tgt = a.target_cid;
                if (!tgt || tgt === '@trigger') return;
                const grp = (groups || []).find(g => g.cluster_group_cid === tgt);
                if (grp) {
                    const gClusterId = grp.members?.[0] ? parseId(grp.members[0]).cluster_id : undefined;
                    const cc = `${endpoint_cid}.${gClusterId}`;
                    if (gClusterId && svcClusterIds.has(gClusterId) && !(grp.members || []).includes(cc))
                        joinGroups.set(grp.cluster_group_cid, cc);
                    return;
                }
                const cid = parseId(tgt).cluster_id;
                if (!svcClusterIds.has(cid)) return;
                if (`${endpoint_cid}.${cid}` === tgt) return; // already this very service
                if (!byCluster.has(cid)) byCluster.set(cid, { existing: new Set(), repoints: [] });
                const e = byCluster.get(cid);
                e.existing.add(tgt);
                e.repoints.push({ routine_cid: rcid, actionIndex: idx });
            });
        }
        if (joinGroups.size === 0 && byCluster.size === 0) return null;
        return { trigger_cid: tg.trigger_cid, name: tg.name, joinGroups, byCluster };
    }

    // Programs not already controlling this service that it CAN be attached to.
    const controlCids = new Set();
    for (const blk of controlBlocks)
        for (const inv of blk.invokers) if (inv.kind === 'watch') controlCids.add(inv.record.trigger_cid);
    const attachablePrograms = isGroup ? [] : triggers
        .filter(tg => watchFireMode(tg) === 'schedule' && !controlCids.has(tg.trigger_cid))
        .map(tg => ({ tg, plan: computeAttachPlan(tg) }))
        .filter(x => x.plan);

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
            const count = triggers.filter(t => (t.sources || []).some(x =>
                x.target_type === 'group' && (x.target_cid || '').startsWith(group_cid + ':'))).length;
            out.push({ group, cluster_cid, count });
        }
        return out;
    }

    // Pick from the add-to-existing sheet: if the watch references a joinable
    // group, offer the local-vs-group choice; otherwise add an individual source.
    function pickAddExisting(cid) {
        setAddExistingOpen(false);
        const tg = triggers.find(t => t.trigger_cid === cid);
        if (!tg) return;
        if (!isGroup && compatibleGroupsFor(tg).length > 0) setGroupChoice(tg);
        else onOpenWatchEdit({ trigger: tg, presetSource, intent: 'condition', addSource: true });
    }

    function chooseGroupOption(value) {
        const tg = groupChoice;
        setGroupChoice(null);
        if (!tg) return;
        if (value === '__individual__') {
            onOpenWatchEdit({ trigger: tg, presetSource, intent: 'condition', addSource: true });
            return;
        }
        const compat = compatibleGroupsFor(tg).find(c => c.group.cluster_group_cid === value);
        if (compat) addToGroup(value, compat.cluster_cid);
    }

    async function addToGroup(cluster_group_cid, cluster_cid) {
        try {
            await send(COMMANDS.GROUP_ADD_MEMBER, { cluster_group_cid, cluster_cid });
            const [tg, gr] = await Promise.all([
                send(COMMANDS.TRIGGER_GET_ALL).catch(() => null),
                send(COMMANDS.GROUP_GET_ALL).catch(() => null),
            ]);
            if (tg) onTriggersChange?.(tg.triggers || []);
            if (gr) onGroupsChange?.(gr.groups || []);
        } catch { /* server validates cluster compatibility; ignore on failure */ }
    }

    // How many OTHER behaviors run this routine (so we can warn before a repoint
    // changes its target for them too — Option A's shared-routine guard).
    function otherOwnerCount(routine_cid, exclude_trigger_cid) {
        let n = 0;
        for (const tg of triggers) {
            if (tg.trigger_cid === exclude_trigger_cid) continue;
            if (watchRoutineCids(tg).includes(routine_cid)) n++;
        }
        for (const m of (modes || []))   if ((m.routine_cids || []).includes(routine_cid)) n++;
        for (const r of (routines || [])) if ((r.actions || []).some(a => a.target_routine_cid === routine_cid)) n++;
        return n;
    }

    // Pick a program from the sheet → run the plan, warning first if it repoints
    // a routine shared by other behaviors.
    function pickProgram(cid) {
        setProgramAddOpen(false);
        const found = attachablePrograms.find(x => x.tg.trigger_cid === cid);
        if (!found) return;
        const { plan } = found;
        const repointCids = [...new Set([...plan.byCluster.values()]
            .flatMap(e => e.repoints.map(r => r.routine_cid)))];
        const shared = repointCids.reduce((sum, rc) => sum + otherOwnerCount(rc, plan.trigger_cid), 0);
        if (shared > 0) setAttachConfirm({ plan, shared });
        else            executeAttachPlan(plan);
    }

    function confirmAttach() {
        const plan = attachConfirm?.plan;
        setAttachConfirm(null);
        if (plan) executeAttachPlan(plan);
    }

    // Execute an attach plan: join existing joinable groups, promote single-
    // cluster targets to new groups (existing target + this service), repoint the
    // routines' matching actions, then refresh App's live state.
    async function executeAttachPlan(plan) {
        try {
            for (const [group_cid, cluster_cid] of plan.joinGroups)
                await send(COMMANDS.GROUP_ADD_MEMBER, { cluster_group_cid: group_cid, cluster_cid });

            const repointByRoutine = new Map(); // routine_cid → Map(actionIndex → group_cid)
            for (const [cluster_id, e] of plan.byCluster) {
                const label = plan.byCluster.size > 1 ? `${plan.name} (${cluster_id})` : plan.name;
                const { group } = await send(COMMANDS.GROUP_CREATE, { name: label });
                const gcid = group.cluster_group_cid;
                for (const ec of e.existing)
                    await send(COMMANDS.GROUP_ADD_MEMBER, { cluster_group_cid: gcid, cluster_cid: ec });
                await send(COMMANDS.GROUP_ADD_MEMBER, { cluster_group_cid: gcid, cluster_cid: `${endpoint_cid}.${cluster_id}` });
                for (const rp of e.repoints) {
                    if (!repointByRoutine.has(rp.routine_cid)) repointByRoutine.set(rp.routine_cid, new Map());
                    repointByRoutine.get(rp.routine_cid).set(rp.actionIndex, gcid);
                }
            }

            for (const [routine_cid, idxMap] of repointByRoutine) {
                const routine = routineMap.get(routine_cid);
                if (!routine) continue;
                const actions = (routine.actions || []).map((a, idx) => ({
                    action_type:        a.action_type,
                    target_cid:         idxMap.has(idx) ? idxMap.get(idx) : a.target_cid,
                    command:            a.command,
                    params:             a.params,
                    delay_ms:           a.delay_ms,
                    target_routine_cid: a.target_routine_cid,
                    on_error:           a.on_error,
                }));
                await send(COMMANDS.ROUTINE_UPDATE, {
                    routine_cid,
                    name:        routine.name,
                    description: routine.description ?? null,
                    enabled:     routine.enabled ?? 1,
                    actions,
                });
            }

            const [tg, gr, ro] = await Promise.all([
                send(COMMANDS.TRIGGER_GET_ALL).catch(() => null),
                send(COMMANDS.GROUP_GET_ALL).catch(() => null),
                send(COMMANDS.ROUTINE_GET_ALL).catch(() => null),
            ]);
            if (tg) onTriggersChange?.(tg.triggers || []);
            if (gr) onGroupsChange?.(gr.groups || []);
            if (ro) onRoutinesChange?.(ro.routines || []);
        } catch { /* best-effort; server validates membership/targets */ }
    }

    // ── Render helpers — names that link to the object's own edit page ───────
    // A tappable name row; `depth` indents nested rows, `icon` is a leading kind
    // glyph, `prefix` the → connector, `suffix` a muted trailing tag.
    function linkRow(key, label, onClick, { depth = 0, icon = null, prefix = null, suffix = null, counted = false } = {}) {
        return (
            <button key={key} className={`drawer-item${counted ? ' drawer-item--counted' : ''}`} onClick={onClick}
                    style={{ paddingLeft: 14 + depth * 18 }}>
                {prefix && <span className="dim" style={{ flexShrink: 0, display: 'inline-flex' }}>{prefix}</span>}
                {icon   && <span className="dim" style={{ flexShrink: 0, display: 'inline-flex' }}>{icon}</span>}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
                {suffix && <span className="dim" style={{ flexShrink: 0, marginLeft: 4 }}>{suffix}</span>}
            </button>
        );
    }
    const emptyHint = (msg) => (
        <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>{msg}</div>
    );
    const actionRow = (label, onClick) => (
        <button className="drawer-item" style={{ color: 'var(--accent)', fontSize: '0.875rem' }} onClick={onClick}>
            {label}
        </button>
    );

    // Nested routine rows under an invoker. `intent`/`controlTarget` only matter
    // when the routine is opened via its watch row (kept for parity); routines
    // edit through the routine editor directly.
    const routineChildren = (rs, keyPrefix) => rs.map(r => linkRow(
        `${keyPrefix}-${r.routine_cid}`, r.name,
        () => onOpenRoutineEdit?.(r.routine_cid, { hideTriggers: true }),
        { depth: 1, prefix: <CornerDownRightIcon size={ICON_SIZE_SM} />, icon: <ActionIcon size={ICON_SIZE_SM} /> },
    ));

    // Alerts a watch fires — rendered exactly like routine children, but with the
    // alert glyph and routed to the alert editor.
    const alertChildren = (as, keyPrefix) => as.map(a => linkRow(
        `${keyPrefix}-alert-${a.alert_id}`, a.name,
        () => onOpenAlertEdit?.(a),
        { depth: 1, prefix: <CornerDownRightIcon size={ICON_SIZE_SM} />, icon: <AlertIcon size={ICON_SIZE_SM} /> },
    ));

    return (
        <Page open={open} title={t('behaviors.edit_title')} onClose={onClose}>
            <main className="card-grid behaviors-lens">
                {/* "When this changes" — service changes → watch fires → routines. */}
                {canWatch && (
                    <CollapseCard
                        title={t(isGroup ? 'behaviors.when_changes_group' : 'behaviors.when_changes', { service: subjectLabel })}
                        defaultExpanded={true}
                        persistKey="svc-when"
                        headerRight={(
                            <button className="btn btn-icon btn-icon--small" title={t('behaviors.add_watch')}
                                    style={{ marginLeft: 'auto' }}
                                    onClick={e => { e.stopPropagation(); onOpenWatchEdit({ trigger: null, presetSource, intent: 'condition' }); }}>
                                <AddIcon />
                            </button>
                        )}
                    >
                        {whenRows.length === 0 && emptyHint(t('behaviors.when_none'))}
                        {whenRows.map(({ trigger, viaGroup, groupCid: gc, routines: rs, alerts: as }) => (
                            <div key={trigger.trigger_cid} style={{ marginBottom: 6 }}>
                                {linkRow(
                                    `w-${trigger.trigger_cid}`,
                                    viaGroup ? `${trigger.name} ${t('behaviors.via_group', { name: viaGroup })}` : trigger.name,
                                    () => onOpenWatchEdit({
                                        trigger,
                                        presetSource: gc ? { cluster_group_cid: gc } : presetSource,
                                        intent: 'condition',
                                    }),
                                    { icon: watchFireMode(trigger) === 'schedule' ? <ScheduleIcon size={ICON_SIZE_SM} /> : <EyeIcon size={ICON_SIZE_SM} />, counted: true },
                                )}
                                {routineChildren(rs, `w-${trigger.trigger_cid}`)}
                                {alertChildren(as, `w-${trigger.trigger_cid}`)}
                            </div>
                        ))}
                        {addExistingCandidates.length > 0 && actionRow(t('behaviors.add_to_existing'), () => setAddExistingOpen(true))}
                    </CollapseCard>
                )}

                {/* "Control this" — invoker-rooted hierarchy, grouped by kind.
                    Each row links to the shared object's editor (affects all
                    participants), same stance as group/shared-routine. */}
                {canControl && (
                    <CollapseCard
                        title={t('behaviors.control', { service: subjectLabel })}
                        defaultExpanded={true}
                        persistKey="svc-control"
                        headerRight={(
                            <button className="btn btn-icon btn-icon--small" title={t('behaviors.add_control')}
                                    style={{ marginLeft: 'auto' }}
                                    onClick={e => { e.stopPropagation(); setControlAddOpen(true); }}>
                                <AddIcon />
                            </button>
                        )}
                    >
                        {controlCount === 0 && emptyHint(t('behaviors.control_none'))}

                        {/* Each block = one routine, with the invoker(s) that run
                            it stacked above and the routine shown once below. A
                            block with no invokers is a routine run manually / by
                            another routine. */}
                        {controlBlocks.map(({ routine, invokers }) => (
                            <div key={`blk-${routine.routine_cid}`} style={{ marginBottom: 6 }}>
                                {invokers.map((inv, i) => inv.kind === 'watch'
                                    ? linkRow(`inv-${routine.routine_cid}-w-${inv.record.trigger_cid}-${i}`, inv.record.name,
                                        // A control invoker can be a schedule (program) OR a device-change
                                        // (condition) watch — match the editor intent to the watch's own
                                        // type, not a fixed 'program', so a condition watch (e.g. one whose
                                        // sources were removed) opens Edit Watch, not Edit Schedule.
                                        () => onOpenWatchEdit({ trigger: inv.record, presetSource, intent: inv.schedule ? 'program' : 'condition', controlTarget }),
                                        { icon: inv.schedule ? <ScheduleIcon size={ICON_SIZE_SM} /> : <EyeIcon size={ICON_SIZE_SM} /> })
                                    : linkRow(`inv-${routine.routine_cid}-m-${inv.record.mode_cid ?? inv.record.name}-${i}`, inv.record.name,
                                        () => onOpenModeEdit?.(inv.record),
                                        { icon: <ModeIcon size={ICON_SIZE_SM} /> }))}
                                {invokers.length > 0
                                    ? linkRow(`rt-${routine.routine_cid}`, routine.name,
                                        () => onOpenRoutineEdit?.(routine.routine_cid, { hideTriggers: true }),
                                        { depth: 1, prefix: <CornerDownRightIcon size={ICON_SIZE_SM} />, icon: <ActionIcon size={ICON_SIZE_SM} />, counted: true })
                                    : linkRow(`rt-${routine.routine_cid}`, routine.name,
                                        () => onOpenRoutineEdit?.(routine.routine_cid, { hideTriggers: true }),
                                        { icon: <RunIcon size={ICON_SIZE_SM} />, suffix: t('behaviors.manual'), counted: true })}
                            </div>
                        ))}
                        {attachablePrograms.length > 0 && actionRow(t('behaviors.add_to_program'), () => setProgramAddOpen(true))}
                    </CollapseCard>
                )}

                {!canWatch && !canControl && emptyHint(t('behaviors.none_capable'))}
            </main>

            {/* Add-to-existing: pick a watch → open it with the add-source form
                pre-seeded to this service (grows its inline source set). */}
            <BottomSheet
                open={addExistingOpen}
                title={t('behaviors.add_to_existing')}
                options={addExistingCandidates.map(tg => ({ value: tg.trigger_cid, label: tg.name }))}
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

            {/* Control ＋ — pick what drives this control: a clock (schedule
                program) or another device changing. */}
            <BottomSheet
                open={controlAddOpen}
                title={t('behaviors.add_control')}
                options={[
                    { value: 'device', label: (
                        <span style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left' }}>
                            <span>{t('behaviors.control_device')}</span>
                            <span className="font-sm dim">{t('behaviors.control_device_desc')}</span>
                        </span>
                    ) },
                    { value: 'schedule', label: (
                        <span style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left' }}>
                            <span>{t('behaviors.control_schedule')}</span>
                            <span className="font-sm dim">{t('behaviors.control_schedule_desc')}</span>
                        </span>
                    ) },
                    { value: 'routine', label: (
                        <span style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left' }}>
                            <span>{t('behaviors.control_routine')}</span>
                            <span className="font-sm dim">{t('behaviors.control_routine_desc')}</span>
                        </span>
                    ) },
                ]}
                onSelect={kind => {
                    setControlAddOpen(false);
                    if      (kind === 'schedule') onOpenWatchEdit({ trigger: null, presetSource, intent: 'program', controlTarget });
                    else if (kind === 'routine')  onOpenRoutineEdit?.(null, { hideTriggers: true, presetTarget: controlTarget });
                    else                          onOpenWatchEdit({ trigger: null, intent: 'condition', controlTarget });
                }}
                onClose={() => setControlAddOpen(false)}
            />

            {/* Ask #4: pick an existing program to add this service to. */}
            <BottomSheet
                open={programAddOpen}
                title={t('behaviors.add_to_program')}
                options={attachablePrograms.map(({ tg }) => ({ value: tg.trigger_cid, label: tg.name }))}
                onSelect={pickProgram}
                onClose={() => setProgramAddOpen(false)}
            />

            {/* Option A guard: the repoint also touches a routine other behaviors
                use — confirm before changing their target too. */}
            <ModalConfirm
                open={!!attachConfirm}
                title={t('behaviors.attach_shared_title')}
                body={attachConfirm ? t('behaviors.attach_shared_body', { count: attachConfirm.shared }) : ''}
                confirmLabel={t('common.continue')}
                onConfirm={confirmAttach}
                onCancel={() => setAttachConfirm(null)}
            />
        </Page>
    );
}
