// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageContainerDetail.jsx
// ============================================================================
// Detail page for a synthetic member-container — a Group or a Kit. Neither has
// an underlying node, so their controls can't live on a service page the way a
// real device's do; this page is their home. Reached by tapping a group/kit
// header, or on creation (auto-opens the member picker).
//
// Group and Kit are both member-containers (member list + add/remove/reorder).
// They differ in member identity (group = cluster_cid, kit = endpoint_cid) and
// in that a group is an operational subject (fan-out command target, so it has
// Behaviors) while a kit is a "dumb" bundle. Real devices are handled entirely
// by the device page (pageDeviceDetail).

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { containerStatus } from '../../../shared/Utils.js';
import { useDragReorder } from '../hooks/useDragReorder.js';
import { useT } from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';
import { useSubscribeClusterState } from '../context/ClusterStateContext.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { pickPrimaryAttr, pickToggleAttr, pickLevelAttr, telemetryChartLabel } from '../utils/attributes.js';
import { deviceLabel, serviceLabel, locationPathFull } from '../utils/labels.js';
import { applyClusterStateToDevices } from '../utils/clusterState.js';
import { isContainer, memberCidOf } from '../utils/helpers.js';
import Header from '../parts/header.jsx';
import PageHero from '../parts/pageHero.jsx';
import BottomSheet from '../parts/bottomSheet.jsx';
import ServiceCard from '../parts/serviceCard.jsx';
import SwipeRow from '../parts/swipeRow.jsx';
import BehaviorsSection from '../parts/behaviorsSection.jsx';
import { TelemetrySection } from '../parts/telemetryChart.jsx';
import EventLogSection from '../parts/eventLogSection.jsx';
import { AddIcon, DragIcon, SaveIcon, FavoriteButton, serviceImageKey } from '../utils/Icons.jsx';
import { ServiceOptionIcon, DeviceKindIcon } from '../parts/deviceComponents.jsx';

export default function ContainerDetailPage({
    open, active, device_cid, newGroup, newKind, connected, send, devices, locations = [],
    watches = [], routines = [], groups = [], modes = [], navGuardRef,
    onClose, onOpenService, onOpenGroupBehaviors,
    favorites, onToggleFavorite,
}) {
    const { t } = useT();
    const { service: labelService } = useLabel();
    const { forDevice } = useSeverity();

    const [device,  setDevice]  = useState(null);
    const [loading, setLoading] = useState(false);
    const [error,   setError]   = useState(null);

    const [editingName, setEditingName] = useState(false);
    const [nameInput,   setNameInput]   = useState('');

    // Member picker.
    const [memberSheet,    setMemberSheet]    = useState(false);
    const [candidates,     setCandidates]     = useState([]);
    const [pendingMembers, setPendingMembers] = useState([]);  // ids picked in the open sheet
    const [memberError,    setMemberError]    = useState('');

    // Buffered-editor state. This page is a live editor: member adds/removes/
    // reorders and the rename are held in memory (in `device`) and written to
    // the server on the header Save icon. Leaving while dirty prompts the
    // standard Cancel (stay) / Discard (leave) dialog, same as every editor.
    // Baseline snapshots (member ids + name at load, rebaselined on save)
    // drive both the dirty check and the save diff.
    const [saving,      setSaving]      = useState(false);
    const origMembersRef = useRef([]);    // member ids at load (order-significant)
    const origNameRef    = useRef('');    // label at load
    const deviceRef      = useRef(null);  // latest device for guard closures
    const keptRef        = useRef(false); // deferred-new container saved at least once
    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.

    const isKit = device?.is_kit === true;

    // ---- Load -------------------------------------------------------------
    useEffect(() => {
        if (!open || !connected) return;
        setError(null);

        // Deferred-new container: nothing exists on the server yet. Start from a
        // synthetic empty device and drop straight into name-edit mode — naming is
        // part of creation. Nothing is written until Save (no placeholder flash).
        if (newGroup && !device_cid) {
            const kit = newKind === 'kit';
            setDevice({
                device_cid: null, name: '', is_group: !kit, is_kit: kit,
                services: [], status: containerStatus([]), node_cid: null, bridge_cid: null,
                location_id: null, protocol: null, cluster_system_name: null,
            });
            origMembersRef.current = [];
            origNameRef.current    = '';
            keptRef.current        = false;
            setNameInput('');
            setEditingName(true);
            setLoading(false);
            return;
        }

        setDevice(null);
        setLoading(true);
        setEditingName(false);
        send(COMMANDS.DEVICE_GET, { device_cid })
            .then(res => {
                setDevice(res.device);
                // Baseline for dirty-tracking + the save diff (raw name, not the
                // display label whose empty-name fallback would read as a change).
                const kit = res.device?.is_kit === true;
                origMembersRef.current = (res.device?.services || [])
                    .map(s => kit ? s.endpoint_cid : s.member_cluster_cid).filter(Boolean);
                origNameRef.current = res.device?.name ?? '';
            })
            .catch(e => setError(e.message))
            .finally(() => setLoading(false));
    }, [open, device_cid, newGroup, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // Live cluster-state patch (so member values stay live). A container has no
    // node, so member matching happens inside applyClusterStateToDevices (per
    // member).
    function patchClusterState(data, parsed) {
        setDevice(prev => {
            if (!prev) return prev;
            const [updated] = applyClusterStateToDevices([prev], data, parsed);
            return updated;
        });
    }
    useSubscribeClusterState(patchClusterState);

    // Dirty = member set/order differs from the load snapshot, or the name was
    // edited. Computed in render (drives the header Save icon) and mirrored
    // into refs every render so the nav-guard closure always sees current state.
    const curMemberIds = (device?.services || [])
        .map(s => memberCidOf(device, s))
        .filter(Boolean);
    const isDirty = !!device && (
        curMemberIds.length !== origMembersRef.current.length
        || curMemberIds.some((id, i) => id !== origMembersRef.current[i])
        || (device.name ?? '') !== origNameRef.current
    );
    useEffect(() => {
        deviceRef.current = device;
    });

    // Unsaved-changes guard. Gated on `active` so a pushed sub-page (e.g. a
    // member's service page) releases the shared guard.
    //
    // onLeave runs on EITHER exit path — clean or discarded — because a
    // never-saved container created this cycle must be deleted whichever way the
    // user leaves (a failed mid-flush create can leave a partial one too).
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'detail.discard_body',
        onLeave: () => { if (newGroup && !keptRef.current) fireDelete(); },
    });

    // A new container has no Save/Cancel affordance (naming is part of creation),
    // so its name is live-bound to the buffered device on every keystroke; an
    // existing container commits on the Save control.
    function onNameChange(v) {
        setNameInput(v);
        if (newGroup) setDevice(prev => prev && { ...prev, name: v });
    }

    function startEditName() {
        setNameInput(device ? deviceLabel(device) : '');
        setEditingName(true);
    }

    if (!open) return null;

    const online = device?.status === 1;

    const services = (device?.services || [])
        .filter(svc => svc.endpoint_type_name)
        .map(svc => ({
            svc,
            primaryAttr: pickPrimaryAttr(svc.primary_attrs),
            onOffAttr:   pickToggleAttr(svc.primary_attrs),
            levelAttr:   pickLevelAttr(svc.primary_attrs),
        }));

    // Read-only observability sections. Sensor history aggregates telemetry
    // across all member endpoints; the event log tabs per member.
    const telemetryAttrs = (device?.services || []).flatMap(s =>
        (s.primary_attrs || [])
            .filter(a => a.is_telemetry && a.cluster_cid && a.attribute_id != null)
            .map(a => ({
                target_cid: `${a.cluster_cid}.${a.attribute_id}`,
                label:      telemetryChartLabel(a, t('detail.sensor_fallback')),
                type:       a.type ?? null,
            })));

    // ---- Rename -----------------------------------------------------------
    // Buffered: the new name is held on the local device and only written on Save.
    function confirmEditName() {
        const trimmed = nameInput.trim();
        setEditingName(false);
        if (!device || (!trimmed && !newGroup) || trimmed === (device.name ?? '')) return;
        setDevice(prev => prev && { ...prev, name: trimmed });
    }

    // ---- Members ----------------------------------------------------------
    // Member identity differs by container kind: a group member is a cluster_cid,
    // a kit member is the whole endpoint (endpoint_cid).
    const memberIdOf = (svc) => isKit ? svc.endpoint_cid : svc.member_cluster_cid;

    async function openMemberPicker(dev = device) {
        setPendingMembers([]);
        setMemberSheet(true);
        setMemberError('');
        if (isKit || dev?.is_kit) {
            // Kit candidates = every real-device service not already a member.
            // Heterogeneous, so no cluster-type filter. Built client-side from the
            // already-loaded device list (no server round-trip needed).
            const existing = new Set((dev?.services || []).map(s => s.endpoint_cid));
            const cands = [];
            for (const d of (devices || [])) {
                if (isContainer(d)) continue;
                for (const s of (d.services || [])) {
                    if (!s.endpoint_type_name || s.icon_name === 'Aggregator') continue;
                    if (existing.has(s.endpoint_cid)) continue;
                    cands.push({ endpoint_cid: s.endpoint_cid, service_name: serviceLabel(s), device_name: deviceLabel(d) });
                }
            }
            setCandidates(cands);
            return;
        }
        const existing = (dev?.services || []).map(s => s.member_cluster_cid).filter(Boolean);
        const filter_cluster_id = existing.length ? parseId(existing[0]).cluster_id : undefined;
        try {
            const res = await send(COMMANDS.GROUP_GET_CANDIDATES, filter_cluster_id ? { cluster_id: filter_cluster_id } : {});
            const set = new Set(existing);
            // Store the RAW candidate rows (one per groupable cluster). A group is
            // homogeneous, so once a type is locked — by an existing member or the
            // first pick in the sheet — the visible list is type-filtered at render
            // (visibleCandidates below). Until then an untyped group collapses to one
            // row per service so identical-looking rows don't repeat.
            setCandidates((res.candidates || []).filter(c => !set.has(c.cluster_cid)));
        } catch (e) { setMemberError(e.message || t('detail.load_candidates_failed')); }
    }
    // A group member is a cluster of a specific type (cluster_id = cid's last
    // segment). All members share one type.
    const clusterIdOf = (cid) => (cid ? parseId(cid).cluster_id : null) ?? null;
    // Reconstruct a member's full service shape from the loaded device list so it
    // can render as a ServiceCard. A container is NOT the member's native device
    // card, so each member carries its parent device's status + badges as its own
    // per-member chrome — mirroring the server's buildGroupDevice/buildKitDevice
    // so a buffered member looks identical to a saved one (no false "offline").
    function buildMember(member_id) {
        const c = candidates.find(x => (isKit ? x.endpoint_cid : x.cluster_cid) === member_id);
        if (!c) return null;
        const parent = (devices || []).find(d => (d.services || []).some(s => s.endpoint_cid === c.endpoint_cid));
        const base   = parent?.services.find(s => s.endpoint_cid === c.endpoint_cid);
        if (!base) return null;
        const chrome = {
            device_name:   parent.name ?? null,
            location_id:   parent.location_id ?? base.location_id ?? null,
            status:        parent.status,
            protocol:      parent.protocol ?? null,
            is_thread:     parent.is_thread ?? null,
            repeater_role: parent.repeater_role ?? null,
            battery:       parent.battery ?? null,
            wifi_rssi:     parent.wifi_rssi ?? null,
            mesh_rssi:     parent.mesh_rssi ?? null,
            offline_since: parent.offline_since ?? null,
        };
        return isKit ? { ...base, ...chrome } : { ...base, ...chrome, member_cluster_cid: c.cluster_cid };
    }
    // A container is online when any member's parent device is online, and an
    // empty one is not offline — containerStatus() in shared/Utils.js is that
    // rule, and the server builds the saved projection with the same call. Keeps
    // the page + hero from reading offline while members are buffered.
    const withStatus = (dev, services) =>
        ({ ...dev, services, status: containerStatus(services) });

    function togglePendingMember(member_id) {
        setPendingMembers(prev => prev.includes(member_id) ? prev.filter(c => c !== member_id) : [...prev, member_id]);
    }
    // Done: append every picked member to the local buffer (persisted on Save).
    // Multi-select stays open while picking; this commits the batch and closes.
    function commitMembers() {
        setMemberSheet(false);
        const ids = pendingMembers;
        setPendingMembers([]);
        if (ids.length === 0) return;
        const members = ids.map(buildMember).filter(Boolean);
        setMemberError(members.length === ids.length ? '' : t('detail.add_members_failed'));
        setDevice(prev => {
            if (!prev) return prev;
            const existing = new Set((prev.services || []).map(memberIdOf));
            const fresh    = members.filter(m => !existing.has(memberIdOf(m)));
            return withStatus(prev, [...(prev.services || []), ...fresh]);
        });
    }
    // Buffered remove — drop the member locally; persisted on Save.
    function handleRemoveMember(member_id) {
        setDevice(prev => prev && withStatus(prev, (prev.services || []).filter(s => memberIdOf(s) !== member_id)));
    }

    // Silently delete a container that was created this cycle (discard / clean
    // back-out with nothing kept). Groups this new have no references, so a
    // force delete is safe.
    function fireDelete() {
        const dev = deviceRef.current;
        if (!dev?.device_cid) return;
        if (dev.is_kit) send(COMMANDS.KIT_DELETE,   { kit_cid: dev.device_cid }).catch(() => {});
        else            send(COMMANDS.GROUP_DELETE, { cluster_group_cid: dev.device_cid }).catch(() => {});
    }

    // Flush the buffered edits to the server. A brand-new container is CREATED
    // here (deferred creation) with its typed name, then members are added and
    // ordered. An existing container diffs current members against the load
    // snapshot (adds/removes), reorders, and renames.
    async function flush() {
        let dcid      = device.device_cid;
        const name    = (device.name ?? '').trim();
        const curIds  = (device.services || []).map(memberIdOf).filter(Boolean);
        const origIds = origMembersRef.current;

        if (!dcid) {
            // Create-on-save. A name is required — fall back to the type label.
            const createName = name || (isKit ? t('detail.type_kit') : t('detail.type_group'));
            if (isKit) { const r = await send(COMMANDS.KIT_CREATE,   { name: createName }); dcid = r.kit.kit_cid; }
            else       { const r = await send(COMMANDS.GROUP_CREATE, { name: createName }); dcid = r.group.cluster_group_cid; }
            // Record the new cid so a retry after a mid-flush error can't create a
            // second container, and origName matches the just-created name.
            origNameRef.current = createName;
            setDevice(prev => prev && { ...prev, device_cid: dcid, name: createName });
        }

        const origSet = new Set(origIds);
        const curSet  = new Set(curIds);
        const adds    = curIds.filter(id => !origSet.has(id));
        const removes = origIds.filter(id => !curSet.has(id));
        for (const id of adds) {
            if (isKit) await send(COMMANDS.KIT_ADD_MEMBER,   { kit_cid: dcid, endpoint_cid: id });
            else       await send(COMMANDS.GROUP_ADD_MEMBER, { cluster_group_cid: dcid, cluster_cid: id });
        }
        for (const id of removes) {
            if (isKit) await send(COMMANDS.KIT_REMOVE_MEMBER,   { kit_cid: dcid, endpoint_cid: id });
            else       await send(COMMANDS.GROUP_REMOVE_MEMBER, { cluster_group_cid: dcid, cluster_cid: id });
        }
        // Persist order whenever content or sequence changed.
        const orderChanged = curIds.length !== origIds.length || curIds.some((id, i) => id !== origIds[i]);
        if (orderChanged && curIds.length > 0) {
            if (isKit) await send(COMMANDS.KIT_REORDER_MEMBERS,   { kit_cid: dcid, member_order: curIds });
            else       await send(COMMANDS.GROUP_REORDER_MEMBERS, { cluster_group_cid: dcid, member_order: curIds });
        }
        // Rename only an EXISTING container — a new one was created with its name.
        if (device.device_cid && name && name !== origNameRef.current) {
            if (isKit) await send(COMMANDS.KIT_UPDATE,   { kit_cid: dcid, name });
            else       await send(COMMANDS.GROUP_UPDATE, { cluster_group_cid: dcid, name });
        }
    }

    // Header Save: flush the buffer and STAY on the page, rebaselining the
    // snapshots so the editor is clean again. A saved deferred-new container is
    // "kept" — the clean-exit / discard cleanup must no longer delete it.
    async function saveNow() {
        if (saving || !device) return;
        setSaving(true); setMemberError('');
        try {
            await flush();
            origMembersRef.current = curMemberIds;
            const name = (device.name ?? '').trim();
            if (name) origNameRef.current = name;
            keptRef.current = true;
        } catch (e) {
            setMemberError(e.message || t('detail.add_members_failed'));
        } finally {
            setSaving(false);
        }
    }


    // Drag-to-reorder members — buffered: reorder device.services locally; the
    // final order is persisted on Save.
    function reorderMembers(from, to) {
        setDevice(prev => {
            if (!prev) return prev;
            const svcs = [...(prev.services || [])];
            if (from < 0 || to < 0 || from >= svcs.length || to >= svcs.length) return prev;
            const [moved] = svcs.splice(from, 1);
            svcs.splice(to, 0, moved);
            return { ...prev, services: svcs };
        });
    }
    const memberDrag = useDragReorder('group-member-row', reorderMembers);

    // ---- Render -----------------------------------------------------------
    // The page is an editor for its container; the Header names the editor and
    // the container's own name lives in the body hero.
    const isGroup = device?.is_group === true;
    const headerType = isKit ? t('detail.editor_kit') : t('detail.editor_group');

    // Candidate rows shown in the member picker. Kits are heterogeneous — show
    // all. A group is homogeneous: once its cluster type is locked (by an
    // existing member, or the first pick still in the sheet) only same-type
    // candidates remain selectable, so an incompatible service can't be picked.
    // While still untyped, collapse to one row per service (primary groupable
    // cluster, else the first) so duplicate-looking rows don't repeat.
    let visibleCandidates = candidates;
    if (!isKit) {
        const lockedClusterId =
            clusterIdOf((device?.services || []).map(s => s.member_cluster_cid).filter(Boolean)[0]) ??
            clusterIdOf(pendingMembers[0]);
        if (lockedClusterId) {
            visibleCandidates = candidates.filter(c => clusterIdOf(c.cluster_cid) === lockedClusterId);
        } else {
            const byEndpoint = new Map();
            for (const c of candidates) {
                const cur = byEndpoint.get(c.endpoint_cid);
                if (!cur || (c.is_primary && !cur.is_primary)) byEndpoint.set(c.endpoint_cid, c);
            }
            visibleCandidates = [...byEndpoint.values()];
        }
    }

    // The page carries the same tint its card does, so opening a device doesn't
    // lose the signal that something is wrong with it.
    const { level: sevLevel } = forDevice(device);

    return (
        <div
            className="drawer-container--fullscreen"
            data-severity={sevLevel || undefined}
        >
            <Header
                title={headerType}
                onClose={onClose}
                actions={<>
                    {device?.device_cid && <FavoriteButton cid={device.device_cid} favorites={favorites} onToggle={onToggleFavorite} />}
                    <button className="btn btn-icon" title={t('common.save')}
                        onClick={saveNow} disabled={saving || !isDirty}>
                        {saving ? '…' : <SaveIcon />}
                    </button>
                </>}
            />

            {loading && <p className="status-loading">{t('common.loading')}</p>}
            {error   && <p className="status-error">{error}</p>}

            {device && !loading && (
                <>
                <PageHero
                    label={deviceLabel(device)}
                    titleIcon={<DeviceKindIcon device={device} />}
                    editable={!!device}
                    editing={editingName}
                    value={nameInput}
                    onChange={onNameChange}
                    onStartEdit={startEditName}
                    onCommit={confirmEditName}
                    onCancel={() => setEditingName(false)}
                    showEditControls={!newGroup}
                />

                <main className="card-grid">

                    {/* Member list — add/remove/reorder. */}
                    <div className="card">
                        <div className="drawer-item card-header--sticky" style={{ gap: 'var(--space-sm)' }}>
                            <span className="font-lg dim">{t('detail.members')}</span>
                            <button className="btn btn-icon btn-icon--small" onClick={() => openMemberPicker()} title={t('detail.add_member')}>
                                <AddIcon />
                            </button>
                        </div>
                        {services.length === 0 && <p className="detail-empty py-sm px-0">—</p>}
                        {services.map(({ svc, primaryAttr, onOffAttr, levelAttr }, i) => {
                            const card = (
                                <div className="py-sm px-0">
                                <ServiceCard
                                    svc={svc}
                                    primaryAttr={primaryAttr}
                                    onOffAttr={onOffAttr}
                                    levelAttr={levelAttr}
                                    online={svc.status != null ? svc.status === 1 : online}
                                    send={send}
                                    onOpen={onOpenService ? () => onOpenService(svc) : null}
                                    standalone={{
                                        label:        serviceLabel(svc),
                                        locationName: locationPathFull(svc.location_id, locations) || null,
                                        protocol:     svc.protocol,
                                        isThread:     svc.is_thread,
                                        repeaterRole: svc.repeater_role,
                                        wifiRssi:     svc.wifi_rssi,
                                        meshRssi:     svc.mesh_rssi,
                                        battery:      svc.battery,
                                        offlineSince: svc.offline_since,
                                        tier:         svc.importance,
                                        // Member of this group/kit → paints its own severity
                                        // edge; the page's edge is only the rollup.
                                        member:       true,
                                    }}
                                    dragHandle={(
                                        <span
                                            className="btn btn-icon drag-handle"
                                            title={t('common.drag_reorder')}
                                            onPointerDown={e => memberDrag.onPointerDown(e, i)}
                                            onPointerMove={memberDrag.onPointerMove}
                                            onPointerUp={memberDrag.onPointerUp}
                                            onPointerCancel={memberDrag.onPointerCancel}
                                            onClick={e => e.stopPropagation()}
                                        ><DragIcon /></span>
                                    )}
                                />
                                </div>
                            );
                            return (
                            <div
                                key={svc.endpoint_cid}
                                data-group-member-row={i}
                                style={memberDrag.getRowStyle(i)}
                            >
                                {i > 0 && <div className="drawer-divider" />}
                                <SwipeRow onDelete={() => handleRemoveMember(memberIdOf(svc))} undoLabel="common.removing">
                                    {card}
                                </SwipeRow>
                            </div>
                            );
                        })}
                    </div>

                    {/* Behaviors are group-only — a group is an operational subject
                        (fan-out command target); a kit is a "dumb" bundle and never
                        acts as one. A group has no per-service page to delegate to,
                        so its behaviors live here on the group's own page. */}
                    {isGroup && (
                        <BehaviorsSection
                            device={device}
                            isGroup
                            watches={watches}
                            routines={routines}
                            groups={groups}
                            modes={modes}
                            onOpenGroupBehaviors={onOpenGroupBehaviors}
                        />
                    )}

                    {/* Read-only observability — sensor history + event log. Both
                        self-gate (TelemetrySection hides when there are no telemetry
                        members), so they don't make a kit an operational subject. */}
                    <TelemetrySection attrs={telemetryAttrs} send={send} />
                    <EventLogSection send={send} resetKey={device_cid ?? null}
                        cids={(device?.services || []).map(s => s.endpoint_cid).filter(Boolean)} />

                    {memberError && <p className="status-error">{memberError}</p>}
                </main>
                </>
            )}

            {/* Member picker */}
            <BottomSheet
                open={memberSheet}
                title={t('detail.add_member')}
                options={visibleCandidates.map(c => {
                    // Label each candidate with the centralized service resolver
                    // (service name) + the FULL location path (explicit "where
                    // exactly", not the minimal disambiguating suffix). Match the
                    // candidate's endpoint to a loaded service; fall back to the
                    // server's names (never the cid).
                    const parent  = devices.find(d => (d.services || []).some(s => s.endpoint_cid === c.endpoint_cid));
                    const svc     = parent?.services.find(s => s.endpoint_cid === c.endpoint_cid);
                    const name    = svc ? labelService(svc, parent).label : c.service_name;
                    const fullLoc = locationPathFull(svc?.location_id ?? parent?.location_id ?? null, locations)
                                    || (svc ? '' : c.device_name);
                    const label   = fullLoc ? `${name} · ${fullLoc}` : name;
                    // Cold (state 0) device-type image to the left, same picklist
                    // icon the device cards use.
                    const icon    = <ServiceOptionIcon image_key={serviceImageKey(svc)} />;
                    // Group members are keyed by cluster_cid; kit members by endpoint_cid.
                    return { value: isKit ? c.endpoint_cid : c.cluster_cid, label, icon };
                })}
                multiSelect
                values={pendingMembers}
                onSelect={togglePendingMember}
                onClose={commitMembers}
                onCancel={() => { setPendingMembers([]); setMemberSheet(false); }}
            />

            {/* Discard unsaved changes — owned by useDirtyNavGuard */}
            {dirtyModal}
        </div>
    );
}
