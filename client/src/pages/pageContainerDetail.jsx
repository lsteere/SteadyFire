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
// Group and Kit share the member editor (member list + add/remove/reorder,
// buffered, written on Save). They differ in member identity (group =
// cluster_cid, kit = endpoint_cid) and in what they ARE:
//   • a GROUP fans one command out to like services — it has Behaviors, and
//     its members ride in `device.services` as copies;
//   • a KIT is ONE virtual service (design/Ranges_Design.md §5.5) — its single
//     service is the kit itself, its members are REFERENCES in
//     `device.members`, resolved live against the device list, and it has its
//     own settings (kitSections.jsx) and calculated readings.
// Real devices are handled entirely by the device page (pageDeviceDetail).

import { useState, useEffect, useRef } from 'react';
import { COMMANDS, canRun, userCan, CAP } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { containerStatus } from '../../../shared/Utils.js';
import { useDragReorder } from '../hooks/useDragReorder.js';
import { useT } from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';
import { useSubscribeClusterState } from '../context/ClusterStateContext.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { pickPrimaryAttr, pickToggleAttr, pickLevelAttr, telemetryChartLabel, calcChartAttrs } from '../utils/attributes.js';
import { hasPictureSlot } from '../controls/index.js';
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
import CollapseCard from '../parts/collapseCard.jsx';
import EditorFooter, { DeviceImpacts, DeviceDeleteQuestion, deviceDeleteTitleKey } from '../parts/editorFooter.jsx';
import ReadingsSheet, { GroupRanges } from '../parts/readingsSheet.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import { KitSummary, KitSettingsCard } from '../parts/kitSections.jsx';
import { withRanges } from '../parts/rangePicker.jsx';
import { useLocationPicker } from '../hooks/useLocationPicker.jsx';
import { useKitTypes } from '../hooks/useKitTypes.js';
import { memberProblem, kitProblem, roleOf, KIT_PROTOCOL } from '../../../shared/KitTypes.js';
import heroStyles from './pageDeviceDetail.module.css';
import { useUser } from '../context/UserContext.js';
import { AddIcon, DragIcon, SaveIcon, FavoriteButton, LocationIcon, DeveloperIcon, ForwardIcon, serviceImageKey } from '../utils/Icons.jsx';
import { ServiceOptionIcon, DeviceKindIcon } from '../parts/deviceComponents.jsx';

export default function ContainerDetailPage({
    open, active, device_cid, newGroup, newKind, connected, send, devices, locations = [],
    watches = [], routines = [], groups = [], modes = [], navGuardRef,
    onClose, onOpenService, onOpenGroup, onOpenGroupBehaviors, onOpenServiceBehaviors,
    favorites, onToggleFavorite,
    ranges = [], onOpenRangeEdit, showToast,
    onAddLocation, newLocationId, onConsumeNewLocation, onOpenDeviceCatalog,
}) {
    const { t } = useT();
    const { service: labelService } = useLabel();
    const { forDevice } = useSeverity();
    const { settings, user } = useUser();
    // The Readings sheet — where each reading shows, its Range, calculated
    // readings — opened from Kit Settings (readingsSheet.jsx).
    const [readingsOpen, setReadingsOpen] = useState(false);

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
    const origKitRef     = useRef('');    // kit settings at load (JSON)
    const deviceRef      = useRef(null);  // latest device for guard closures
    const keptRef        = useRef(false); // deferred-new container saved at least once
    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.

    const isKit = device?.is_kit === true;
    // Where this container keeps its members: a kit's are references in
    // `members`, a group's are the service copies in `services`.
    const listKey = isKit ? 'members' : 'services';
    const deleteCommand = isKit ? COMMANDS.KIT_DELETE : COMMANDS.GROUP_DELETE;

    // A kit's own settings, buffered like the rest (kitSections.jsx). Its type
    // is chosen once, while the kit is new.
    const [kitEdit, setKitEdit] = useState({ location_id: null, endpoint_type_id: null });
    const kitTypes = useKitTypes(send);
    const KitType_ = kitTypes.find(T_ => T_.endpoint_type_id === kitEdit.endpoint_type_id) ?? null;
    // A kit's location, picked from its location row exactly as a device's is
    // (useLocationPicker) — buffered with the rest. The empty choice follows
    // the first member.
    const Location_ = useLocationPicker({
        active, value: kitEdit.location_id, locations,
        onAssign: id => setKitEdit(prev => ({ ...prev, location_id: id ?? null })),
        onAddLocation, newLocationId, onConsumeNewLocation,
        nullLabel: t('kit.location_auto'),
    });
    const kitSnapshot = (_dev, edit) => JSON.stringify(edit);

    // ---- Load -------------------------------------------------------------
    useEffect(() => {
        if (!open || !connected) return;
        setError(null);

        // Deferred-new container: nothing exists on the server yet. Start from a
        // synthetic empty device and drop straight into name-edit mode — naming is
        // part of creation. Nothing is written until Save (no placeholder flash).
        if (newGroup && !device_cid) {
            const kit = newKind === 'kit';
            const fresh = {
                device_cid: null, name: '', is_group: !kit, is_kit: kit,
                services: [], members: [], status: containerStatus([]), node_cid: null, bridge_cid: null,
                location_id: null, protocol: null, cluster_system_name: null,
            };
            const edit = { location_id: null, endpoint_type_id: null };
            setDevice(fresh);
            setKitEdit(edit);
            origKitRef.current     = kitSnapshot(fresh, edit);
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
                origMembersRef.current = kit
                    ? (res.device?.members || []).map(m => m.endpoint_cid)
                    : (res.device?.services || []).map(s => s.member_cluster_cid).filter(Boolean);
                origNameRef.current = res.device?.name ?? '';
                if (kit) {
                    const svc  = res.device.services?.[0];
                    const edit = {
                        location_id:      res.device.kit_location_id ?? null,
                        endpoint_type_id: svc?.endpoint_type_id ?? null,
                    };
                    setKitEdit(edit);
                    origKitRef.current = kitSnapshot(res.device, edit);
                }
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
    const curMemberIds = (device?.[listKey] || [])
        .map(s => memberCidOf(device, s))
        .filter(Boolean);
    const isDirty = !!device && (
        curMemberIds.length !== origMembersRef.current.length
        || curMemberIds.some((id, i) => id !== origMembersRef.current[i])
        || (device.name ?? '') !== origNameRef.current
        || (isKit && kitSnapshot(device, kitEdit) !== origKitRef.current)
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

    // A kit member, resolved LIVE from the device list: its service and the
    // device it sits on. A kit holds references, never copies.
    function resolveMember(endpoint_cid) {
        for (const d of (devices || [])) {
            if (isContainer(d)) continue;
            const svc = (d.services || []).find(s => s.endpoint_cid === endpoint_cid);
            if (svc) return { svc, dev: d };
        }
        return null;
    }
    // The saved kit, from the App's live list (BAND_CHANGED and CALC_CHANGED
    // patch it; this page's copy hears neither).
    const liveKit = isKit ? (devices || []).find(d => d.device_cid === device?.device_cid) ?? null : null;
    // A group's live entry: BAND_CHANGED patches its group_reading there.
    const liveGroup = device?.is_group ? (devices || []).find(d => d.device_cid === device?.device_cid) ?? null : null;
    // A saved group member, read from that live entry: the server rebuilds it
    // whenever a member's device changes (App.jsx, containerHoldsDevice), so a
    // location set on the member's own page shows here on return. This page's
    // copy is the edit buffer — it decides WHICH members and in what order; a
    // member added since the load is not in the live entry yet and keeps its
    // buffered row.
    const liveMember = svc =>
        liveGroup?.services?.find(s => s.member_cluster_cid === svc.member_cluster_cid) ?? svc;

    // One row per member: a group's are its service copies; a kit's are its
    // references, each dressed with its live service and the device's chrome
    // (the same fields the server gives a group member).
    const services = (isKit
        ? (device?.members || []).map(m => {
            const found = resolveMember(m.endpoint_cid);
            if (!found) return null;
            const { svc, dev } = found;
            return {
                ...svc,
                location_id: dev.location_id ?? null, status: dev.status, protocol: dev.protocol ?? null,
                is_thread: dev.is_thread ?? null, repeater_role: dev.repeater_role ?? null,
                battery: dev.battery ?? null, wifi_rssi: dev.wifi_rssi ?? null, mesh_rssi: dev.mesh_rssi ?? null,
                offline_since: dev.offline_since ?? null, importance: dev.importance,
            };
        }).filter(Boolean)
        : (device?.services || []).map(liveMember))
        .filter(svc => svc.endpoint_type_name)
        .map(svc => ({
            svc,
            primaryAttr: pickPrimaryAttr(svc.primary_attrs),
            onOffAttr:   pickToggleAttr(svc.primary_attrs),
            levelAttr:   pickLevelAttr(svc.primary_attrs),
        }));

    // Read-only observability sections. Sensor history aggregates telemetry
    // across all member endpoints (a kit's: its one service, labelled by member,
    // plus its calculated readings); the event log tabs per member.
    const kitReadings = liveKit?.services?.[0]?.calc_readings ?? [];
    const kitSvc      = liveKit?.services?.[0] ?? null;
    const telemetryAttrs = withRanges([
        ...(isKit ? (liveKit?.services || []) : (device?.services || [])).flatMap(s =>
            (s.primary_attrs || [])
                .filter(a => a.is_telemetry && a.cluster_cid && a.attribute_id != null)
                .map(a => ({
                    target_cid: `${a.cluster_cid}.${a.attribute_id}`,
                    label:      [a.member_name, telemetryChartLabel(a, t('detail.sensor_fallback'))].filter(Boolean).join(' · '),
                    type:       a.type ?? null,
                }))),
        ...calcChartAttrs(kitReadings, t, settings),
    ], [...(kitSvc?.primary_attrs || []), ...kitReadings], ranges);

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
    const memberIdOf = (row) => memberCidOf(device, row);

    // `role` (a kit): only services that fill that role of its type.
    async function openMemberPicker(dev = device, role = null) {
        setPendingMembers([]);
        setMemberSheet(true);
        setMemberError('');
        if (isKit || dev?.is_kit) {
            // Kit candidates = every real-device service not already a member,
            // not already in ANOTHER kit (one kit per service), and that its
            // TYPE takes: a role for its headline, not already filled
            // (shared/KitTypes.js). The type comes first. Built client-side from
            // the already-loaded device list (no server round-trip needed).
            if (!KitType_) {
                setMemberSheet(false);
                setMemberError(t('kit.type_first'));
                return;
            }
            const existing = new Set((dev?.members || []).map(m => m.endpoint_cid));
            const cands = [];
            for (const d of (devices || [])) {
                if (isContainer(d)) continue;
                for (const s of (d.services || [])) {
                    if (!s.endpoint_type_name || s.icon_name === 'Aggregator') continue;
                    if (existing.has(s.endpoint_cid)) continue;
                    if (s.kit_cid && s.kit_cid !== dev?.device_cid) continue;
                    if (memberProblem(KitType_, kitClusters(dev?.members), s.headline_cluster_id)) continue;
                    if (role && roleOf(KitType_, s.headline_cluster_id)?.role !== role) continue;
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
    // Each kit member's headline cluster — what the kit type's roles are
    // filled by (shared/KitTypes.js).
    const kitClusters = (members) => (members || [])
        .map(m => resolveMember(m.endpoint_cid)?.svc?.headline_cluster_id)
        .filter(c => c != null);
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
        // A kit member is a reference; the row resolves it live.
        if (isKit) return { endpoint_cid: c.endpoint_cid };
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
    const withStatus = (dev, rows) => isKit
        ? { ...dev, members: rows }
        : { ...dev, services: rows, status: containerStatus(rows) };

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
        let members = ids.map(buildMember).filter(Boolean);
        let error   = members.length === ids.length ? '' : t('detail.add_members_failed');
        // A kit takes each pick only while its type still has room for it — two
        // temperatures picked together are one too many.
        if (isKit && KitType_) {
            const have = kitClusters(device?.members);
            members = members.filter(m => {
                const c = resolveMember(m.endpoint_cid)?.svc?.headline_cluster_id;
                const problem = memberProblem(KitType_, have, c);
                if (problem) { error = t(problem.key, { role: problem.role ? t(`kit.role_${problem.role}`) : '' }); return false; }
                have.push(c);
                return true;
            });
        }
        setMemberError(error);
        setDevice(prev => {
            if (!prev) return prev;
            const existing = new Set((prev[listKey] || []).map(memberIdOf));
            const fresh    = members.filter(m => !existing.has(memberIdOf(m)));
            return withStatus(prev, [...(prev[listKey] || []), ...fresh]);
        });
    }
    // Buffered remove — drop the member locally; persisted on Save.
    function handleRemoveMember(member_id) {
        setDevice(prev => prev && withStatus(prev, (prev[listKey] || []).filter(s => memberIdOf(s) !== member_id)));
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
        const curIds  = (device[listKey] || []).map(memberIdOf).filter(Boolean);
        const origIds = origMembersRef.current;

        if (!dcid) {
            // Create-on-save. A name is required — fall back to the type label.
            const createName = name || (isKit ? t('detail.type_kit') : t('detail.type_group'));
            if (isKit) {
                const r = await send(COMMANDS.KIT_CREATE, { name: createName, endpoint_type_id: kitEdit.endpoint_type_id });
                dcid = r.kit.kit_cid;
            }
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
        const renamed = device.device_cid && name && name !== origNameRef.current;
        if (isKit) {
            // The kit's own settings, in one write.
            const changed = kitSnapshot(device, kitEdit) !== origKitRef.current;
            if (renamed || changed) {
                await send(COMMANDS.KIT_UPDATE, {
                    kit_cid: dcid,
                    ...(renamed ? { name } : {}),
                    // The type is the create's; only the location changes after.
                    ...(changed ? { location_id: kitEdit.location_id } : {}),
                });
            }
        } else if (renamed) {
            await send(COMMANDS.GROUP_UPDATE, { cluster_group_cid: dcid, name });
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
            if (isKit) origKitRef.current = kitSnapshot(device, kitEdit);
            keptRef.current = true;
        } catch (e) {
            // The kit-type rule refuses in its own words (an i18n key).
            const msg = e?.message ?? '';
            setMemberError(msg.startsWith('kit.') ? t(msg, { role: '' }) : (msg || t('detail.add_members_failed')));
        } finally {
            setSaving(false);
        }
    }


    // Drag-to-reorder members — buffered: reorder the member list locally; the
    // final order is persisted on Save.
    function reorderMembers(from, to) {
        setDevice(prev => {
            if (!prev) return prev;
            const rows = [...(prev[listKey] || [])];
            if (from < 0 || to < 0 || from >= rows.length || to >= rows.length) return prev;
            const [moved] = rows.splice(from, 1);
            rows.splice(to, 0, moved);
            return { ...prev, [listKey]: rows };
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

    // ★ ONLY A WHOLE KIT IS SAVED (Kit_Types_Design Q2): a type chosen, and
    // every role filled. Kit Settings says what is missing.
    const kitIncomplete = isKit && (!KitType_ || kitProblem(KitType_, kitClusters(device?.members)));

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
                        onClick={saveNow} disabled={saving || !isDirty || !!kitIncomplete}>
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

                {/* Where it is — the device page's location row, in the same
                    place under the name: the chosen location, else the first
                    member's. */}
                {isKit && (() => {
                    const firstDev = resolveMember(device.members?.[0]?.endpoint_cid)?.dev;
                    const path = locationPathFull(kitEdit.location_id ?? firstDev?.location_id ?? null, locations);
                    return (
                        <div className={heroStyles.locationRow} onClick={Location_.open}>
                            <LocationIcon className="btn btn-icon" tone="muted" />
                            <div className="row grow gap-lg">
                                <span className="font-lg dim">{path || t('detail.not_assigned')}</span>
                            </div>
                        </div>
                    );
                })()}

                {/* The kit as one service — its picture and its chips, as a
                    one-service device page's hero (above the cards, on none).
                    The SAVED kit: a buffered edit shows here after Save. */}
                {isKit && liveKit && <KitSummary kit={liveKit} send={send} />}

                <main className="card-grid">

                    {/* A kit's own settings — its type first, above the members
                        it decides — and its calculated readings. The readings
                        read the SAVED members (the server checks inputs against
                        them), so they wait for a saved kit. */}
                    {isKit && (
                        <KitSettingsCard
                            kit={liveKit}
                            members={device.members}
                            resolve={resolveMember}
                            value={kitEdit}
                            types={kitTypes}
                            isNew={!device.device_cid}
                            locations={locations}
                            onAddMember={role => openMemberPicker(device, role)}
                            onRemoveMember={handleRemoveMember}
                            onOpenMember={onOpenService ? svc => onOpenService(svc) : undefined}
                            onChange={patch => {
                                // A new type starts the members over: they were picked for the old one.
                                if (patch.endpoint_type_id !== undefined && patch.endpoint_type_id !== kitEdit.endpoint_type_id) {
                                    setDevice(prev => prev && withStatus(prev, []));
                                }
                                setKitEdit(prev => ({ ...prev, ...patch }));
                            }}
                            onOpenReadings={() => setReadingsOpen(true)}
                            send={send} showToast={showToast}
                        />
                    )}

                    {/* Member list — add/remove/reorder. Collapsible, open by
                        default; the count rides beside the title while closed.
                        A GROUP's only: a kit's members are its roles, edited on
                        Kit Settings above (2026-10-20). */}
                    {!isKit && <CollapseCard
                        title={t('detail.members')}
                        summary={<span className="count-badge">{services.length}</span>}
                        defaultExpanded={true}
                        persistKey={isKit ? 'kit-members' : 'group-members'}
                        headerRight={(
                            <button className="btn btn-icon btn-icon--small ml-auto" title={t('detail.add_member')}
                                    onClick={e => { e.stopPropagation(); openMemberPicker(); }}>
                                <AddIcon />
                            </button>
                        )}
                    >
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
                    </CollapseCard>}

                    {/* A group's settings: the Ranges it wears for its members,
                        on the card itself (readingsSheet.jsx GroupRanges).
                        Applied at once, like everywhere else. */}
                    {isGroup && liveGroup?.group_reading && (
                        <CollapseCard title={t('group.settings_title')} defaultExpanded={false} persistKey="group-settings"
                            help={
                                <HelpButton title={t('group.settings_title')}>
                                    <HelpBody lead={t('readings.group_hint')} />
                                </HelpButton>
                            }>
                            <GroupRanges group={liveGroup} ranges={ranges} send={send} showToast={showToast}
                                onOpenRangeEdit={onOpenRangeEdit} />
                        </CollapseCard>
                    )}

                    {/* A group's behaviors live here — it has no per-service page
                        to delegate to. A kit is a service everywhere a service is
                        (design/Ranges_Design.md §5.5), so it has its own: watches
                        on its members and on its calculated attributes, which no
                        member's page can list. */}
                    <BehaviorsSection
                        device={device}
                        isGroup={isGroup}
                        watches={watches}
                        routines={routines}
                        groups={groups}
                        modes={modes}
                        onOpenGroupBehaviors={onOpenGroupBehaviors}
                        onOpenServiceBehaviors={onOpenServiceBehaviors}
                    />

                    {/* Read-only observability — sensor history + event log. Both
                        self-gate (TelemetrySection hides when there are no telemetry
                        members). A kit's events are its members' and its
                        calculated readings' — it logs nothing of its own. */}
                    <TelemetrySection attrs={telemetryAttrs} send={send} />
                    <EventLogSection send={send} resetKey={device_cid ?? null}
                        cids={isKit
                            ? [...(device?.members || []).map(m => m.endpoint_cid), ...kitReadings.map(c => c.calc_cid)]
                            : (device?.services || []).map(s => s.endpoint_cid).filter(Boolean)} />

                    {/* Developer — a kit's type is a type like any device's, so it
                        has the same jump to it in the Device Catalog (the Kit
                        tab). Same gate as a device page's: the dev-tools
                        capability AND the personal Developer Mode toggle. A kit
                        has no node, so there is no Properties or Control page. */}
                    {isKit && kitEdit.endpoint_type_id != null
                        && userCan(user, CAP.DEV_TOOLS) && settings?.developer_mode === 1 && (
                        <CollapseCard title={t('detail.developer')} titleIcon={<DeveloperIcon />}
                                      defaultExpanded={false} persistKey="kit-developer">
                            <div className="drawer-item drawer-item--spread pointer"
                                 onClick={() => onOpenDeviceCatalog?.({
                                     protocol:         KIT_PROTOCOL,
                                     endpoint_type_id: kitEdit.endpoint_type_id,
                                 })}>
                                <span>{t('detail.developer_catalog')}</span>
                                <ForwardIcon />
                            </div>
                        </CollapseCard>
                    )}

                    {memberError && <p className="status-error">{memberError}</p>}

                    {/* Delete — the same footer, probe and confirm as a device
                        page's. Only once the container EXISTS: a new one not yet
                        saved has nothing on the server, and leaving discards it
                        (onLeave above). No Disable: neither a group nor a kit
                        has an enabled flag of its own (disableTarget). */}
                    {device?.device_cid && canRun(user, deleteCommand) && (
                        <EditorFooter
                            send={send}
                            command={deleteCommand}
                            idParams={isKit ? { kit_cid: device.device_cid }
                                            : { cluster_group_cid: device.device_cid }}
                            title={t(deviceDeleteTitleKey(device))}
                            question={<DeviceDeleteQuestion device={device} />}
                            renderImpacts={r => <DeviceImpacts impacts={r} />}
                            navGuardRef={navGuardRef}
                            onError={showToast}
                            onDeleted={() => {
                                showToast?.(t('devices.removed', { name: deviceLabel(device) }));
                                onClose?.();
                            }}
                        />
                    )}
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

            {isKit && liveKit?.services?.[0] && (
                <ReadingsSheet
                    open={readingsOpen} onClose={() => setReadingsOpen(false)}
                    svc={liveKit.services[0]} pictureSlot={hasPictureSlot(liveKit.services[0])}
                    ranges={ranges} send={send} showToast={showToast} onOpenRangeEdit={onOpenRangeEdit}
                    onOpenGroup={onOpenGroup}
                    calc={{
                        host_cid: liveKit.device_cid,
                        // The members as a plain device-shaped set: the kit's
                        // own flag would make every service picklist
                        // (serviceRows) skip it as a container.
                        device: { device_cid: liveKit.device_cid, location_id: liveKit.location_id,
                                  services: (liveKit.members || [])
                                      .map(m => resolveMember(m.endpoint_cid)?.svc).filter(Boolean) },
                        readings: kitReadings,
                        byType: true,
                    }} />
            )}
            {Location_.sheet}

            {/* Discard unsaved changes — owned by useDirtyNavGuard */}
            {dirtyModal}
        </div>
    );
}
