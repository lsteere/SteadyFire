// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageContainerDetail.jsx
// ============================================================================
// Detail page for a synthetic member-container — a Group or a Kit. Neither has
// an underlying node, so their controls can't live on a service page the way a
// real device's do; this page is their home. Reached by tapping a group/kit
// header, or straight after New Group / New Kit (sheetNewContainer.jsx), which
// make the container before its page opens.
//
// ★★ IT SAVES AS YOU GO (design/Save_Rules_Design.md §4.1): a member added,
// slid away or dragged, a rename, a location — each is written the moment it
// is made. There is no header Save and no Discard. That is why the page keeps
// no copy of its own: the container is read from the App's live device list
// (built by the same server code as DEVICE_GET, patched live, refetched on
// every DEVICE_LIST_CHANGED), and a refused write simply leaves it as it was,
// with a toast saying why.
//
// Group and Kit differ in member identity (group = cluster_cid, kit =
// endpoint_cid) and in what they ARE:
//   • a GROUP fans one command out to like services — it has Behaviors, and
//     its members ride in `device.services` as copies;
//   • a KIT is ONE virtual service (design/Ranges_Design.md §5.5) — its single
//     service is the kit itself, its members are REFERENCES in
//     `device.members`, resolved live against the device list, and it has its
//     own settings (cardKitSettings.jsx) and calculated readings.
// Real devices are handled entirely by the device page (pageDeviceDetail).

import { useState, useEffect, useRef } from 'react';
import { COMMANDS, canRun, userCan, CAP } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { useDragReorder } from '../hooks/useDragReorder.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT } from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';
import { pickPrimaryAttr, pickToggleAttr, pickLevelAttr, telemetryChartLabel, calcChartAttrs } from '../utils/attributes.js';
import { hasPictureSlot } from '../controls/index.js';
import { deviceLabel, serviceLabel, locationPathFull, qualifyLabel, offlineWhy } from '../utils/labels.js';
import { resolveKitMember, kitProblemText, containerRefusal, kitUnits, kitBadges } from '../utils/kitTypes.js';
import Header from '../parts/header.jsx';
import PageHero from '../parts/pageHero.jsx';
import Sheet from '../parts/sheet.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import ServiceCard from '../cards/cardService.jsx';
import SwipeRow from '../parts/rowSwipe.jsx';
import BehaviorsSection from '../cards/cardBehaviors.jsx';
import { TelemetrySection } from '../parts/telemetryChart.jsx';
import EventLogSection from '../cards/cardEventLog.jsx';
import CollapseCard from '../parts/cardCollapse.jsx';
import EditorFooter, { DeviceImpacts, DeviceDeleteQuestion, deviceDeleteTitleKey } from '../parts/editorFooter.jsx';
import ReadingsSheet, { GroupRanges } from '../parts/sheetReadings.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import { KitSummary, KitAccessCodes, KitMemberSheet } from '../parts/sectionKit.jsx';
import KitSettingsCard from '../cards/cardKitSettings.jsx';
import KitMemberGroups from '../cards/cardKitGroups.jsx';
import { withRanges } from '../parts/pickerRange.jsx';
import { useLocationPicker } from '../hooks/useLocationPicker.jsx';
import { useKitTypes } from '../hooks/useKitTypes.js';
import { useRangesOffer } from '../hooks/useFeature.js';
import { KIT_PROTOCOL } from '../../../shared/KitTypes.js';
import heroStyles from './pageDeviceDetail.module.css';
import { useUser } from '../context/UserContext.js';
import { AddIcon, DragIcon, FavoriteButton, LocationIcon, DeveloperIcon, ForwardIcon, serviceImageKey } from '../utils/Icons.jsx';
import { ServiceOptionIcon, DeviceKindIcon, DeviceBadges } from '../parts/deviceComponents.jsx';
import { SignalSheet, BatterySheet, hasSignalHistory, hasBatteryHistory } from '../parts/sheetUnitHistory.jsx';
import { RangeViewProvider } from '../parts/sheetRange.jsx';

export default function ContainerDetailPage({
    open, active, device_cid, pickMembers = false, send, devices, locations = [],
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
    // readings — opened from Kit Settings (sheetReadings.jsx).
    const [readingsOpen, setReadingsOpen] = useState(false);
    const [signalOpen,   setSignalOpen]   = useState(false);
    const [batteryOpen,  setBatteryOpen]  = useState(false);
    const Ranges_ = useRangesOffer(ranges);

    // The container, live. Absent for a moment after New Group / New Kit,
    // until the list refetch that its creation broadcast brings arrives.
    const device = (devices || []).find(d => d.device_cid === device_cid) ?? null;
    const isKit   = device?.is_kit === true;
    const isGroup = device?.is_group === true;
    const deleteCommand = isKit ? COMMANDS.KIT_DELETE : COMMANDS.GROUP_DELETE;

    const [editingName, setEditingName] = useState(false);
    const [nameInput,   setNameInput]   = useState('');

    // Group member picker.
    const [memberSheet,    setMemberSheet]    = useState(false);
    const [candidates,     setCandidates]     = useState([]);
    const [pendingMembers, setPendingMembers] = useState([]);  // ids picked in the open sheet
    // Kit member picker: the role being filled, while open.
    const [kitPick, setKitPick] = useState(null);              // { role } | null
    // A member the kit's type needs, slid away and waiting on the confirm.
    const [removing, setRemoving] = useState(null);            // { endpoint_cid, lack } | null

    const kitTypes = useKitTypes(send);
    const kitSvc   = isKit ? device.services?.[0] ?? null : null;
    const KitType_ = kitTypes.find(T_ => T_.endpoint_type_id === kitSvc?.endpoint_type_id) ?? null;

    // Every write: kept at once; a refusal is said, and the live list — which
    // never changed — is already showing what is true.
    async function write(command, params) {
        try { await send(command, params); return true; }
        catch (e) { showToast?.(containerRefusal(e, t)); return false; }
    }
    const idParams = () => isKit ? { kit_cid: device.device_cid } : { cluster_group_cid: device.device_cid };

    // A kit's location, picked from its location row exactly as a device's is
    // (useLocationPicker). The empty choice follows the first member.
    const Location_ = useLocationPicker({
        active, value: device?.kit_location_id ?? null, locations,
        onAssign: id => write(COMMANDS.KIT_UPDATE, { ...idParams(), location_id: id ?? null }),
        onAddLocation, newLocationId, onConsumeNewLocation,
        nullLabel: t('kit.location_auto'),
    });

    // A dragged order, shown until the refetched list carries it — without it
    // the row would jump back for a moment between the drop and the refresh.
    const liveOrder = isGroup ? (device.services || []).map(s => s.member_cluster_cid).filter(Boolean) : [];
    const [dropped, setDropped] = useState(null);
    useEffect(() => { setDropped(null); }, [liveOrder.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
    const memberDrag = useDragReorder('group-member-row', reorderMembers);

    // A typed name is kept only by ✓ or Enter (rule 5); leaving with one not
    // yet kept asks first.
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, onClose,
        isDirty: editingName && nameInput.trim() !== (device?.name ?? ''),
        bodyKey: 'common.unconfirmed_body',
    });

    // A group just made opens with its member picker up — once.
    const pickedRef = useRef(false);
    useEffect(() => {
        if (!pickMembers || !isGroup || pickedRef.current) return;
        pickedRef.current = true;
        openMemberPicker();
    }, [pickMembers, isGroup]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!open) return null;

    const online = device?.status === 1;

    // One row per GROUP member: its service copy, in the dragged order while
    // one is in flight. A kit's members are its roles, on Kit Settings.
    const groupRows = !isGroup ? [] : (dropped
        ? dropped.map(id => device.services.find(s => s.member_cluster_cid === id)).filter(Boolean)
        : (device.services || []))
        .filter(svc => svc.endpoint_type_name)
        .map(svc => ({
            svc,
            primaryAttr: pickPrimaryAttr(svc.primary_attrs),
            onOffAttr:   pickToggleAttr(svc.primary_attrs),
            levelAttr:   pickLevelAttr(svc.primary_attrs),
        }));

    // Read-only observability sections. Sensor history aggregates telemetry
    // across all member endpoints (a kit's: its one service, plus its
    // calculated readings); the event log tabs per member.
    // A kit member's line under the title is its OWN service name — the
    // usual one goes through the kit ("Kit → Member"), and the kit is this
    // page. That line names the member, so the title carries no member_name.
    const kitReadings = kitSvc?.calc_readings ?? [];
    const telemetryAttrs = withRanges([
        ...(device?.services || []).flatMap(s =>
            (s.primary_attrs || [])
                // Not a member's signal or battery: those are its device's,
                // behind the kit's badges.
                .filter(a => a.is_telemetry && !a.is_utility && a.cluster_cid && a.attribute_id != null)
                .map(a => ({
                    target_cid:   `${a.cluster_cid}.${a.attribute_id}`,
                    label:        telemetryChartLabel(a, t('detail.sensor_fallback')),
                    type:         a.type ?? null,
                    service_name: isKit ? serviceLabel(s) : undefined,
                }))),
        ...calcChartAttrs(kitReadings, t, settings),
    ], [...(kitSvc?.primary_attrs || []), ...kitReadings], ranges);

    // ---- Rename -----------------------------------------------------------
    function startEditName() {
        setNameInput(device ? deviceLabel(device) : '');
        setEditingName(true);
    }
    function confirmEditName() {
        const trimmed = nameInput.trim();
        setEditingName(false);
        if (!device || !trimmed || trimmed === (device.name ?? '')) return;
        write(isKit ? COMMANDS.KIT_UPDATE : COMMANDS.GROUP_UPDATE, { ...idParams(), name: trimmed });
    }

    // ---- Group members ----------------------------------------------------
    async function openMemberPicker() {
        setPendingMembers([]);
        setMemberSheet(true);
        const existing = (device?.services || []).map(s => s.member_cluster_cid).filter(Boolean);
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
        } catch (e) { showToast?.(e.message || t('detail.load_candidates_failed')); }
    }
    // A group member is a cluster of a specific type (cluster_id = cid's last
    // segment). All members share one type.
    const clusterIdOf = (cid) => (cid ? parseId(cid).cluster_id : null) ?? null;

    function togglePendingMember(member_id) {
        setPendingMembers(prev => prev.includes(member_id) ? prev.filter(c => c !== member_id) : [...prev, member_id]);
    }
    // Done: every pick joins, in order; the first refusal stops the rest.
    async function commitMembers() {
        setMemberSheet(false);
        const ids = pendingMembers;
        setPendingMembers([]);
        for (const cluster_cid of ids) {
            if (!await write(COMMANDS.GROUP_ADD_MEMBER, { ...idParams(), cluster_cid })) return;
        }
    }
    function removeGroupMember(cluster_cid) {
        write(COMMANDS.GROUP_REMOVE_MEMBER, { ...idParams(), cluster_cid });
    }
    // Drag-to-reorder: written on the drop.
    async function reorderMembers(from, to) {
        const ids = [...(dropped ?? liveOrder)];
        if (from < 0 || to < 0 || from >= ids.length || to >= ids.length) return;
        const [moved] = ids.splice(from, 1);
        ids.splice(to, 0, moved);
        setDropped(ids);
        if (!await write(COMMANDS.GROUP_REORDER_MEMBERS, { ...idParams(), member_order: ids })) setDropped(null);
    }

    // ---- Kit members ------------------------------------------------------
    async function addKitMembers(ids, why) {
        setKitPick(null);
        if (why) showToast?.(why);
        for (const endpoint_cid of ids) {
            if (!await write(COMMANDS.KIT_ADD_MEMBER, { ...idParams(), endpoint_cid })) return;
        }
    }
    // A member the type needs asks first: without it the kit stops working.
    function removeKitMember(endpoint_cid, lack) {
        if (lack) { setRemoving({ endpoint_cid, lack }); return; }
        write(COMMANDS.KIT_REMOVE_MEMBER, { ...idParams(), endpoint_cid });
    }

    // ---- Render -----------------------------------------------------------
    const headerType = isKit ? t('detail.type_kit') : t('detail.type_group');

    // Candidate rows shown in the group member picker. A group is homogeneous:
    // once its cluster type is locked (by an existing member, or the first pick
    // still in the sheet) only same-type candidates remain selectable, so an
    // incompatible service can't be picked. While still untyped, collapse to
    // one row per service (primary groupable cluster, else the first) so
    // duplicate-looking rows don't repeat.
    let visibleCandidates = candidates;
    {
        const lockedClusterId = clusterIdOf(liveOrder[0]) ?? clusterIdOf(pendingMembers[0]);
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

    // A kit's badges are its weakest member's; behind each, every member
    // device's own history.
    const units = isKit ? kitUnits(device, devices) : [];

    return (
        // A kit's chips open their Range to look at (sheetRange.jsx). A
        // group's member cards stay cards: their chips are inert.
        <RangeViewProvider ranges={ranges} services={kitSvc ? [kitSvc] : []}>
        <div
            className="drawer-container--fullscreen"
            data-severity={sevLevel || undefined}
        >
            <Header
                title={headerType}
                onClose={onClose}
                actions={device && <FavoriteButton cid={device.device_cid} favorites={favorites} onToggle={onToggleFavorite} />}
            />

            {!device && <p className="status-loading">{t('common.loading')}</p>}

            {device && (
                <>
                <PageHero
                    label={deviceLabel(device)}
                    titleIcon={<DeviceKindIcon device={device} />}
                    actions={isKit && (
                        <DeviceBadges
                            {...kitBadges(device, devices, t)}
                            online={device.status === 1}
                            onWifiClick={units.some(u => hasSignalHistory(u, t)) ? () => setSignalOpen(true) : null}
                            onBatteryClick={units.some(u => hasBatteryHistory(u, t)) ? () => setBatteryOpen(true) : null}
                        />
                    )}
                    editable
                    editing={editingName}
                    value={nameInput}
                    onChange={setNameInput}
                    onStartEdit={startEditName}
                    onCommit={confirmEditName}
                    onCancel={() => setEditingName(false)}
                />

                {/* Where it is — the device page's location row, in the same
                    place under the name: the chosen location, else the first
                    member's. */}
                {isKit && (() => {
                    const firstDev = resolveKitMember(devices, device.members?.[0]?.endpoint_cid)?.dev;
                    const path = locationPathFull(device.kit_location_id ?? firstDev?.location_id ?? null, locations);
                    return (
                        <div className={heroStyles.locationRow} onClick={Location_.open}>
                            <LocationIcon className="btn btn-icon" tone="muted" />
                            <div className="row grow gap-lg">
                                <span className="font-lg dim">{path || t('detail.not_assigned')}</span>
                            </div>
                        </div>
                    );
                })()}

                {/* Developer — a kit's type is a type like any device's, so it
                    has the same jump to it in the Device Catalog (the Kit
                    tab). Same gate as a device page's: the dev-tools
                    capability AND the personal Developer Mode toggle. A kit
                    has no node, so there is no Properties or Control page. Where a
                    device page has it: above the service, outside the card grid. */}
                {isKit && kitSvc?.endpoint_type_id != null
                    && userCan(user, CAP.DEV_TOOLS) && settings?.developer_mode === 1 && (
                    <div className="p-md">
                        <CollapseCard title={t('detail.developer')} titleIcon={<DeveloperIcon />}
                                      defaultExpanded={false} persistKey="kit-developer">
                            <div className="drawer-item drawer-item--spread pointer"
                                 onClick={() => onOpenDeviceCatalog?.({
                                     protocol:         KIT_PROTOCOL,
                                     endpoint_type_id: kitSvc.endpoint_type_id,
                                 })}>
                                <span>{t('detail.developer_catalog')}</span>
                                <ForwardIcon />
                            </div>
                        </CollapseCard>
                    </div>
                )}

                {/* The kit as one service — its picture and its chips, as a
                    one-service device page's hero (above the cards, on none). */}
                {isKit && <KitSummary kit={device} send={send} />}

                {isKit && (
                    <>
                        <SignalSheet open={signalOpen} onClose={() => setSignalOpen(false)} units={units} send={send} />
                        <BatterySheet open={batteryOpen} onClose={() => setBatteryOpen(false)} units={units} send={send} />
                    </>
                )}

                <main className="card-grid">

                    {/* A lock member's access codes, first: a device page has
                        them right under the picture. */}
                    {isKit && <KitAccessCodes kit={device} devices={devices} send={send} />}

                    {/* A group's behaviors live here — it has no per-service page
                        to delegate to — the first card, as on a device page
                        (2026-11-12). A kit is a service everywhere a service is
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

                    {/* Member list — add/remove/reorder. Collapsible, open by
                        default; the count rides beside the title while closed.
                        A GROUP's only: a kit's members are its roles, edited on
                        Kit Settings (2026-10-20). */}
                    {isGroup && <CollapseCard
                        title={t('detail.members')}
                        summary={<span className="count-badge">{groupRows.length}</span>}
                        defaultExpanded={true}
                        persistKey="group-members"
                        headerRight={(
                            <button className="btn btn-icon btn-icon--small ml-auto" title={t('detail.add_member')}
                                    onClick={e => { e.stopPropagation(); openMemberPicker(); }}>
                                <AddIcon />
                            </button>
                        )}
                    >
                        {groupRows.length === 0 && <p className="detail-empty py-sm px-0">—</p>}
                        {groupRows.map(({ svc, primaryAttr, onOffAttr, levelAttr }, i) => {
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
                                        meshNetwork:  svc.mesh_network,
                                        wifiRssi:     svc.wifi_rssi,
                                        radio:        svc.signal_radio,
                                        meshRssi:     svc.mesh_rssi,
                                        battery:      svc.battery,
                                        offlineSince: svc.offline_since,
                                        offlineWhy:   offlineWhy(svc),
                                        tier:         svc.importance,
                                        // Member of this group → paints its own severity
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
                                <SwipeRow onDelete={() => removeGroupMember(svc.member_cluster_cid)} undoLabel="common.removing">
                                    {card}
                                </SwipeRow>
                            </div>
                            );
                        })}
                    </CollapseCard>}

                    {/* Read-only observability — sensor history + event log. Both
                        self-gate (TelemetrySection hides when there are no telemetry
                        members). A kit's events are its members' and its
                        calculated readings' — it logs nothing of its own. */}
                    <TelemetrySection attrs={telemetryAttrs} send={send} nameServices />
                    <EventLogSection send={send} resetKey={device_cid ?? null}
                        subjectCid={isKit ? device.device_cid : null}
                        cids={isKit
                            ? [...(device.members || []).map(m => m.endpoint_cid), ...kitReadings.map(c => c.calc_cid)]
                            : (device.services || []).map(s => s.endpoint_cid).filter(Boolean)} />

                    {/* A kit's own settings — its type first, above the members
                        it decides — and its calculated readings. */}
                    {isKit && (
                        <KitSettingsCard
                            kit={device}
                            devices={devices}
                            types={kitTypes}
                            locations={locations}
                            onAddMember={role => setKitPick({ role })}
                            onRemoveMember={removeKitMember}
                            onOpenMember={onOpenService ? svc => onOpenService(svc) : undefined}
                            onOpenReadings={() => setReadingsOpen(true)}
                            send={send} showToast={showToast}
                        />
                    )}

                    {/* A group's settings: the Ranges it wears for its members,
                        on the card itself (sheetReadings.jsx GroupRanges).
                        Ranges are all it holds, so it goes with them. */}
                    {isGroup && device.group_reading && Ranges_.shown && (
                        <CollapseCard title={t('group.settings_title')} defaultExpanded={false} persistKey="group-settings"
                            help={
                                <HelpButton title={t('group.settings_title')}>
                                    <HelpBody lead={t('readings.group_hint')} />
                                </HelpButton>
                            }>
                            <GroupRanges group={device} ranges={ranges} send={send} showToast={showToast}
                                onOpenRangeEdit={onOpenRangeEdit} />
                        </CollapseCard>
                    )}

                    {/* The groups a kit's members are in — a member has no page to
                        show them on now (Kit_Types_Design §11). */}
                    {isKit && <KitMemberGroups kit={device} devices={devices} groups={groups} onOpenGroup={onOpenGroup} />}

                    {/* Delete — the same footer, probe and confirm as a device
                        page's. No Disable: neither a group nor a kit has an
                        enabled flag of its own (disableTarget). */}
                    {canRun(user, deleteCommand) && (
                        <EditorFooter
                            send={send}
                            command={deleteCommand}
                            idParams={idParams()}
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

            {/* Group member picker */}
            <Sheet
                open={memberSheet}
                title={t('detail.add_member')}
                options={visibleCandidates.map(c => {
                    // Label each candidate with the centralized service resolver
                    // (service name) + the full location path. Match the
                    // candidate's endpoint to a loaded service; fall back to the
                    // server's names (never the cid).
                    const parent  = devices.find(d => (d.services || []).some(s => s.endpoint_cid === c.endpoint_cid));
                    const svc     = parent?.services.find(s => s.endpoint_cid === c.endpoint_cid);
                    const name    = svc ? labelService(svc, parent).label : c.service_name;
                    const fullLoc = locationPathFull(svc?.location_id ?? parent?.location_id ?? null, locations)
                                    || (svc ? '' : c.device_name);
                    const label   = qualifyLabel(name, fullLoc);
                    // Cold (state 0) device-type image to the left, same picklist
                    // icon the device cards use.
                    const icon    = <ServiceOptionIcon image_key={serviceImageKey(svc)} />;
                    return { value: c.cluster_cid, label, icon };
                })}
                multiSelect
                doneSaves
                values={pendingMembers}
                onSelect={togglePendingMember}
                onClose={commitMembers}
                onCancel={() => { setPendingMembers([]); setMemberSheet(false); }}
            />

            {isKit && (
                <KitMemberSheet open={!!kitPick} Type_={KitType_} role={kitPick?.role ?? null}
                    memberCids={(device.members || []).map(m => m.endpoint_cid)} kit_cid={device.device_cid}
                    devices={devices} locations={locations}
                    doneSaves onDone={addKitMembers} onCancel={() => setKitPick(null)} />
            )}

            <ModalConfirm
                open={!!removing}
                title={t('kit.remove_required_title')}
                body={removing ? t('kit.remove_required_body', { problem: kitProblemText(removing.lack, t) }) : undefined}
                confirmLabel={t('common.remove')}
                danger
                onConfirm={() => {
                    const { endpoint_cid } = removing;
                    setRemoving(null);
                    write(COMMANDS.KIT_REMOVE_MEMBER, { ...idParams(), endpoint_cid });
                }}
                onCancel={() => setRemoving(null)}
            />

            {kitSvc && (
                <ReadingsSheet
                    open={readingsOpen} onClose={() => setReadingsOpen(false)}
                    svc={kitSvc} pictureSlot={hasPictureSlot(kitSvc)}
                    ranges={ranges} send={send} showToast={showToast} onOpenRangeEdit={onOpenRangeEdit}
                    onOpenGroup={onOpenGroup} />
            )}
            {Location_.sheet}
            {dirtyModal}
        </div>
        </RangeViewProvider>
    );
}
