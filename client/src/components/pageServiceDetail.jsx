// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageServiceDetail.jsx
// ============================================================================
// Service / device detail page. Scoped to a single service when opened with an
// ep_filter (a tap on a service card); otherwise shows the whole device.

import { useState, useEffect, useRef } from 'react';
import { COMMANDS, formatDurationHMS, userCan, canRun, CAP } from '../../../shared/Shared.js';
import { useBodyScrollLock }           from '../hooks/useBodyScrollLock.js';
import { useUser }                     from '../context/UserContext.js';
import { useLabel }                    from '../context/LabelContext.jsx';
import { useSubscribeTimerEvents }     from '../context/TimerEventsContext.js';
import {
    formatAttributeValue,
    serviceTimestampLabel,
    applyClusterStateToDevices,
    deviceLabel,
    serviceLabel,
    pickPrimaryAttr,
    pickToggleAttr,
    pickLevelAttr,
    infoBadgeAttrs,
    primaryAttrText,
    supportsOnOffActions,
    OFFLINE_TIERS,
    deviceCardStatus,
    formatElapsedSince,
    telemetryChartLabel,
} from '../utils/helpers.js';
import { EndpointIcon, DeviceBadges, ServiceOptionIcon } from './_deviceComponents.jsx';
import Header                          from './_header.jsx';
import BottomSheet, { ADD_LOCATION, locationOptions }  from './_bottomSheet.jsx';
import Sheet                           from './_sheet.jsx';
import EventLogSection                 from './_eventLogSection.jsx';
import BehaviorsSection                 from './_behaviorsSection.jsx';
import GroupMembershipPicker             from './_groupMembershipPicker.jsx';
import CurvePicker                      from './_curvePicker.jsx';
import ServiceImagePicker               from './_serviceImagePicker.jsx';
import { percentToLevel } from '../utils/level.js';
import { TelemetrySection }            from './_telemetryChart.jsx';
import DurationPicker                  from './_durationPicker.jsx';
import styles                          from './pageServiceDetail.module.css';
import { LocationIcon, PowerIcon, TimerIcon, ForwardIcon, FavoriteButton } from '../utils/Icons.jsx';
import CollapseCard                 from './_collapseCard.jsx';
import HelpButton, { HelpBody, HelpItem } from './_helpBody.jsx';
import PageHero                     from './_pageHero.jsx';
import { CONTROL_REGISTRY }           from './controls/index.js';
import { useT }                      from '../context/I18nContext.jsx';
import ActiveTimerCard, { buildHoldCountdowns, formatCountdown } from './_activeTimerCard.jsx';

// User-override presets carried on user_override_seconds. null = use global
// default, 0 = off, -1 = toggle (indefinite latch), > 0 = timer window seconds.
const OVERRIDE_PRESETS = [
    { value: null, key: 'detail.override_use_default' },
    { value: 0,    key: 'detail.override_off' },
    { value: -1,   key: 'detail.override_toggle' },
    { value: 300,  key: 'detail.override_5min' },
    { value: 900,  key: 'detail.override_15min' },
    { value: 1800, key: 'detail.override_30min' },
    { value: 3600, key: 'detail.override_1hr' },
    { value: 7200, key: 'detail.override_2hr' },
];

// ---- Helpers ----------------------------------------------------------------

function locationPath(location_id, locations) {
    if (location_id == null || !locations?.length) return null;
    const parts = [];
    let current = locations.find(l => l.location_id === location_id);
    while (current) {
        parts.unshift(current.name);
        current = locations.find(l => l.location_id === current.parent_id);
    }
    return parts.length > 0 ? parts.join(' › ') : null;
}

// Location picker options come from the shared locationOptions() builder in
// _bottomSheet.jsx; this page adds the "＋ New location…" row (addNew: true).

// ---- LevelSlider ------------------------------------------------------------
// Vertical brightness slider for Level Control endpoints (cluster 8).
// Owns optimistic local state so the UI responds instantly on drag.
// Syncs back from live cluster-state events when not dragging.
// Sends CLUSTER_SET_STATE on pointer/touch release.

function LevelSlider({ levelAttr, online, send }) {
    // Derive percentage from the attribute value.
    // display_value ending in '%' means the server has already resolved to percent;
    // otherwise treat value as the raw 0–254 Matter wire value.
    function toPct(attr) {
        if (!attr || attr.value == null) return 0;
        return Math.max(0, Math.min(100, Math.round(Number(attr.value ?? 0))));
    }

    const [pct,      setPct]      = useState(() => toPct(levelAttr));
    const [dragging, setDragging] = useState(false);
    const pctRef                  = useRef(pct);
    // The fill-pill element (for pointer→percent geometry) and a synchronous
    // drag flag the pointer handlers read without waiting for a re-render.
    const pillRef                 = useRef(null);
    const draggingRef             = useRef(false);

    // holdRef stays true from the moment we fire a command until the server
    // echoes back a value that matches — prevents the slider snapping back to
    // the old value in the gap between release and server confirmation.
    const holdRef        = useRef(false);

    // sendTimerRef: debounce handle — send fires 250 ms after the last release.
    // holdTimerRef: stale-hold safety net — if the server hasn't confirmed
    //   within 3 s of sending, release the hold and sync to server state.
    const sendTimerRef   = useRef(null);
    const holdTimerRef   = useRef(null);

    // Always-current ref to levelAttr so setTimeout callbacks are never stale.
    const levelAttrRef   = useRef(levelAttr);
    useEffect(() => { levelAttrRef.current = levelAttr; });

    // Cancel both timers and release hold — used on unmount and on error.
    function _clearTimers() {
        clearTimeout(sendTimerRef.current);
        clearTimeout(holdTimerRef.current);
        holdRef.current = false;
    }

    // Clean up on unmount so timers don't fire against a dead component.
    useEffect(() => () => _clearTimers(), []); // eslint-disable-line react-hooks/exhaustive-deps

    // Stay in sync with server-pushed updates when the user is not dragging.
    useEffect(() => {
        if (dragging) return;
        const next = toPct(levelAttr);
        if (holdRef.current) {
            // Waiting for server confirmation — only release the hold once the
            // echoed value is within 1% of what we sent (rounding tolerance).
            if (Math.abs(next - pctRef.current) <= 1) {
                clearTimeout(holdTimerRef.current);
                holdRef.current = false;
                setPct(next);
                pctRef.current = next;
            }
            return;
        }
        setPct(next);
        pctRef.current = next;
    }, [levelAttr?.value, dragging]); // eslint-disable-line react-hooks/exhaustive-deps

    // Map a pointer's Y position within the pill to a 1–100% level (bottom = 1,
    // top = 100). Clamped to 1 so the slider never sends 0 — "off" is a separate
    // control; dragging to the floor means "dimmest", not "off".
    function _pctFromEvent(e) {
        const rect = pillRef.current?.getBoundingClientRect();
        if (!rect || !rect.height) return pctRef.current;
        const raw = ((rect.bottom - e.clientY) / rect.height) * 100;
        return Math.max(1, Math.min(100, Math.round(raw)));
    }

    function _setLevel(val) {
        setPct(val);
        pctRef.current = val;
    }

    function onPointerDown(e) {
        if (!online) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        draggingRef.current = true;
        setDragging(true);
        _setLevel(_pctFromEvent(e));
    }

    function onPointerMove(e) {
        if (!draggingRef.current) return;
        _setLevel(_pctFromEvent(e));
    }

    function onPointerUp(e) {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        try { e.currentTarget.releasePointerCapture?.(e.pointerId); } catch { /* not captured */ }
        handleRelease();
    }

    // Keyboard: arrows nudge ±1%, then commit on key release (role="slider").
    function onKeyDown(e) {
        if (!online) return;
        const step = e.key === 'ArrowUp' || e.key === 'ArrowRight' ?  1
                   : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        if (!draggingRef.current) { draggingRef.current = true; setDragging(true); }
        _setLevel(Math.max(1, Math.min(100, pctRef.current + step)));
    }

    function onKeyUp() {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        handleRelease();
    }

    function handleRelease() {
        // Set hold immediately — prevents server pushes from snapping the slider
        // back during the 250 ms debounce window before the command is sent.
        holdRef.current = true;
        setDragging(false);

        // Debounce: cancel any pending send and schedule a fresh one 250 ms out.
        // Rapid sequential drags collapse into a single command for the final position.
        clearTimeout(sendTimerRef.current);
        sendTimerRef.current = setTimeout(() => {
            // Stale-hold safety net: if the server hasn't confirmed within 3 s,
            // release the hold and snap to current server state.
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = setTimeout(() => {
                holdRef.current = false;
                const current = toPct(levelAttrRef.current);
                setPct(current);
                pctRef.current = current;
            }, 3000);

            const rawValue = percentToLevel(pctRef.current);
            send(COMMANDS.CLUSTER_TOGGLE, {
                cluster_cid: levelAttr.cluster_cid,
                command:     'MoveToLevel',
                value:       { level: rawValue, transition_time: null, options_mask: 0, options_override: 0 },
            }).catch(_clearTimers); // on error, unblock immediately
        }, 250);
    }

    // Fill pill: a tall rounded track that fills from the bottom with the
    // brightness (amber) accent. The whole pill is the touch target — press or
    // drag anywhere sets the level. Custom pointer handlers replace the native
    // range input, so there's no −90° rotation hack and full styling control.
    const PILL_W = 35, PILL_H = 100;
    return (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-6)' }}>
            <div
                ref={pillRef}
                role="slider"
                aria-valuemin={1}
                aria-valuemax={100}
                aria-valuenow={pct}
                aria-disabled={!online}
                tabIndex={online ? 0 : -1}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onKeyDown={onKeyDown}
                onKeyUp={onKeyUp}
                style={{
                    position:      'relative',
                    width:         PILL_W,
                    height:        PILL_H,
                    flexShrink:    0,
                    borderRadius:  'var(--radius-pill)',
                    overflow:      'hidden',
                    background:    'var(--surface2)',
                    border:        '1px solid var(--border)',
                    cursor:        online ? 'pointer' : 'default',
                    opacity:       online ? 1 : 0.4,
                    touchAction:   'none',
                }}
            >
                <div
                    style={{
                        position:   'absolute',
                        left:       0,
                        right:      0,
                        bottom:     0,
                        height:     `${pct}%`,
                        background: 'var(--primary-value)',
                        // Animate server-pushed changes smoothly, but track the
                        // finger instantly while dragging.
                        transition: dragging ? 'none' : 'height var(--t)',
                    }}
                />
            </div>
            <span className="font-md dim">
                {pct}%
            </span>
        </div>
    );
}


// ---- Component --------------------------------------------------------------

export default function ServiceDetailPage({
    open,
    node_cid,
    ep_filter,
    device_cid,
    newGroup,
    connected,
    send,
    devices,
    locations,
    watches,
    routines,
    groups,
    onGroupsChange,
    onWatchesChange,
    active,
    onAddLocation,
    newLocationId,
    onConsumeNewLocation,
    onAddCurve,
    onEditCurve,
    newCurveId,
    onConsumeNewCurve,
    onClose,
    onOpenDeviceControl,
    onOpenDeviceProperties,
    onOpenDeviceCatalog,
    onOpenWatchEdit,
    onOpenServiceBehaviors,
    onOpenGroup,
    onClusterStateChange,
    favorites,
    onToggleFavorite,
}) {
    useBodyScrollLock(open);
    const { user, settings } = useUser();
    const { t } = useT();
    const label = useLabel();

    const [device,        setDevice]        = useState(null);
    const [loading,       setLoading]       = useState(false);
    const [error,         setError]         = useState(null);

    // Which sibling service this page is scoped to. Seeded from the ep_filter the
    // page was opened with, but thereafter driven locally by the sibling tab strip
    // so hopping between services on the same device is an in-page state swap —
    // never a nav push/pop. (All siblings live on the one already-loaded device, so
    // no refetch is needed; the event log re-scopes itself on activeEp change.)
    const [activeEp, setActiveEp] = useState(ep_filter);
    useEffect(() => { setActiveEp(ep_filter); }, [ep_filter]);

    const [editingName,       setEditingName]       = useState(false);
    const [nameInput,         setNameInput]         = useState('');
    const [locationSheetOpen, setLocationSheetOpen] = useState(false);
    // Armed when the user taps "New location…" so we only auto-select a location
    // created during *this* round-trip to the editor (baseline = newest id at arm
    // time; a different id on return means something new was created).
    const [awaitingLoc, setAwaitingLoc] = useState(false);
    const locBaselineRef = useRef(null);

    // Identify (fired from the location icon)
    const [identifying,  setIdentifying]  = useState(false);
    const [identifySecs, setIdentifySecs] = useState(0);
    const identifyRef = useRef(null);

    // Timer state
    const [timerList,       setTimerList]       = useState([]);
    // Manual (toggle) holds — same list the home Active Timers card shows.
    const [manualHolds,     setManualHolds]     = useState([]);
    const [timerPanelOpen,  setTimerPanelOpen]  = useState(false);
    const [timerCustomSecs, setTimerCustomSecs] = useState(0);
    const [timerCustomTime, setTimerCustomTime] = useState('');
    // null → default to the opposite of the current state; 'on'/'off' once the
    // user explicitly picks, so they can force either regardless of state.
    const [timerActionOverride, setTimerActionOverride] = useState(null);
    const [timerActionSheetOpen, setTimerActionSheetOpen] = useState(false);
    const [timerSaving,     setTimerSaving]     = useState(false);
    const [timerError,      setTimerError]      = useState(null);
    const [, setTick]       = useState(0);
    const tickRef           = useRef(null);

    // Collapsible cards (collapsed by default, like Watches)
    const [deviceSettingsOpen, setDeviceSettingsOpen] = useState(false);
    const [developerOpen,      setDeveloperOpen]      = useState(false);
    // Picklist sheets inside the Device Settings card.
    const [offlineSheetOpen, setOfflineSheetOpen] = useState(false);
    // The on/off service whose User Override duration is being edited, or null.
    const [overrideSheetSvc, setOverrideSheetSvc] = useState(null);
    // The on/off service whose hold indicator is being chosen, or null.
    const [indicatorSheetSvc, setIndicatorSheetSvc] = useState(null);
    // Service image picker state
    const [imageSheetOpen, setImageSheetOpen] = useState(false);

    function startEditName() {
        setNameInput(targetService ? serviceLabel(targetService) : (device ? deviceLabel(device) : ''));
        setEditingName(true);
    }

    // Tick every second to keep timer countdowns live.
    useEffect(() => {
        tickRef.current = setInterval(() => setTick(t => t + 1), 1000);
        return () => clearInterval(tickRef.current);
    }, []);

    // Stop the identify countdown if the page unmounts mid-identify.
    useEffect(() => () => clearInterval(identifyRef.current), []);

    // Load device + timers whenever the page opens (or connection is restored).
    // Events are loaded on demand via the "Show events" button in the Events
    // section — no auto-fetch and no polling.
    useEffect(() => {
        if (!open || !connected || (!node_cid && !device_cid)) return;
        setDevice(null);
        setError(null);
        setLoading(true);
        setEditingName(false);
        setTimerPanelOpen(false);
        setTimerList([]);
        setManualHolds([]);

        // Groups load by their synthetic device_cid; real devices by node_cid.
        const getParams = device_cid
            ? { device_cid }
            : { node_cid, ...(ep_filter ? { ep_filter } : {}) };

        Promise.all([
            send(COMMANDS.DEVICE_GET, getParams),
            send(COMMANDS.TIMER_LIST, {}).catch(() => ({ timers: [] })),
        ])
            .then(([devResult, timerResult]) => {
                setTimerList(timerResult?.timers || []);
                setManualHolds(timerResult?.manual_holds || []);
                setDevice(devResult.device);
            })
            .catch(e => setError(e.message))
            .finally(() => setLoading(false));
    }, [open, node_cid, ep_filter, device_cid, newGroup, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // Live cluster state patch — exposed via ref so App.jsx can call it.
    // Only updates the live state on the page (icon, value); does not touch
    // the events list, which is on-demand via the "Show events" button.
    function patchClusterState(data, parsed) {
        setDevice(prev => {
            if (!prev) return prev;
            // Real devices short-circuit on node mismatch; groups match per-member
            // inside applyClusterStateToDevices (they have no node_cid).
            if (!prev.is_group && parsed.node_cid !== node_cid) return prev;
            const [updated] = applyClusterStateToDevices([prev], data, parsed);
            return updated;
        });
    }

    if (typeof onClusterStateChange === 'object' && onClusterStateChange !== null) {
        onClusterStateChange.current = patchClusterState;
    }

    // Reactively refresh on TIMER_UPDATED / TIMER_FIRED / TIMER_CANCELLED so
    // watch countdowns and adhoc timer state stay live without a manual reload.
    // (refreshTimers is hoisted further down — async function declaration.)
    useSubscribeTimerEvents(refreshTimers);

    if (!open) return null;

    const online = device?.status === 1;

    // ---- Name edit ----------------------------------------------------------

    function cancelEditName() {
        setEditingName(false);
    }

    async function confirmEditName() {
        if (!targetService) return;
        const trimmed = nameInput.trim();
        setEditingName(false);
        if (trimmed === serviceLabel(targetService)) return;
        // This page is scoped to one service, so a rename renames THAT endpoint
        // (empty clears the override → label reverts to the type). Optimistic
        // patch; the SERVICE_UPDATED broadcast reconciles other views.
        const name = trimmed || null;
        const endpoint_cid = targetService.endpoint_cid;
        setDevice(prev => prev && {
            ...prev,
            services: (prev.services || []).map(s =>
                s.endpoint_cid === endpoint_cid ? { ...s, name } : s
            ),
        });
        try {
            await send(COMMANDS.ENDPOINT_RENAME, { endpoint_cid, name });
        } catch {
            // SERVICE_UPDATED broadcast will reconcile
        }
    }

    // ---- Offline tier -------------------------------------------------------
    // How this device's offline (and recovery) events alert. Admin-only.

    async function setTier(tier) {
        if (!device || tier === (device.offline_tier ?? 'non_critical')) return;
        const prev = device.offline_tier ?? 'non_critical';
        setDevice(p => p && { ...p, offline_tier: tier });
        try {
            await send(COMMANDS.DEVICE_UPDATE, { device_cid: device.device_cid, offline_tier: tier });
        } catch {
            setDevice(p => p && { ...p, offline_tier: prev });
        }
    }

    // ---- User override (per on/off service) ---------------------------------
    // How long routine/watch/mode control of this service is suppressed after
    // the user sets it by hand. null = use global default, 0 = off, > 0 = window.

    async function setOverride(svc, seconds) {
        const prev = svc.user_override_seconds ?? null;
        if (seconds === prev) { setOverrideSheetSvc(null); return; }
        const patch = (s, v) => p => p && { ...p, services: p.services.map(x =>
            x.endpoint_cid === s.endpoint_cid ? { ...x, user_override_seconds: v } : x) };
        setDevice(patch(svc, seconds));
        try {
            await send(COMMANDS.DEVICE_UPDATE, {
                device_cid:   device.device_cid,
                endpoint_cid: svc.endpoint_cid,
                user_override_seconds: seconds,
            });
        } catch {
            setDevice(patch(svc, prev));
        }
        setOverrideSheetSvc(null);
    }

    // ---- Brightness by time of day (per dimmable service) -------------------
    // A service references a reusable curve from the App.Curve library by
    // curve_cid (or null to clear). The server resolves it to a percent and
    // scales to the device's level for any On (and after a physical switch-on).
    // Saved optimistically (mirrors setOverride).
    async function setLevelCurveCid(svc, curve_cid) {
        const prev = svc.level_curve_cid ?? null;
        const patch = v => p => p && { ...p, services: p.services.map(x =>
            x.endpoint_cid === svc.endpoint_cid ? { ...x, level_curve_cid: v } : x) };
        setDevice(patch(curve_cid));
        try {
            await send(COMMANDS.DEVICE_UPDATE, {
                device_cid:      device.device_cid,
                endpoint_cid:    svc.endpoint_cid,
                level_curve_cid: curve_cid,
            });
        } catch {
            setDevice(patch(prev));
        }
    }

    // ---- State verification (per controllable service) ----------------------
    // Opt-in "Layer 3": after a command is accepted, also wait for the device's
    // state-change echo confirming it actually reached the commanded value (a
    // lock, above all). Off by default. Saved optimistically (mirrors setOverride).
    async function setStateVerification(svc, on) {
        const prev = svc.state_verification ?? false;
        const patch = v => p => p && { ...p, services: p.services.map(x =>
            x.endpoint_cid === svc.endpoint_cid ? { ...x, state_verification: v } : x) };
        setDevice(patch(on));
        try {
            await send(COMMANDS.DEVICE_UPDATE, {
                device_cid:         device.device_cid,
                endpoint_cid:       svc.endpoint_cid,
                state_verification: on,
            });
        } catch {
            setDevice(patch(prev));
        }
    }

    // ---- Hold indicator (per on/off service) --------------------------------
    // An on/off service switched on while a toggle hold is active on this service
    // and off when it releases — a glance-able physical sign. '' clears it.

    async function setIndicator(svc, indicator_cid) {
        const prev = svc.override_indicator_cid ?? null;
        const next = indicator_cid || null;
        if (next === prev) { setIndicatorSheetSvc(null); return; }
        const patch = (v) => p => p && { ...p, services: p.services.map(x =>
            x.endpoint_cid === svc.endpoint_cid ? { ...x, override_indicator_cid: v } : x) };
        setDevice(patch(next));
        try {
            await send(COMMANDS.DEVICE_UPDATE, {
                device_cid:              device.device_cid,
                endpoint_cid:            svc.endpoint_cid,
                override_indicator_cid:  next,
                override_indicator_type: 'cluster',
            });
        } catch {
            setDevice(patch(prev));
        }
        setIndicatorSheetSvc(null);
    }

    // ---- Service image (per service) -------------------------------------------
    // Per-instance override of the service image. null = use device type default.

    async function setServiceImage(imageName) {
        if (!targetService) return;
        const prev = targetService.service_image ?? null;
        const next = imageName || null;
        if (next === prev) { setImageSheetOpen(false); return; }
        const patch = (v) => p => p && { ...p, services: p.services.map(x =>
            x.endpoint_cid === targetService.endpoint_cid ? { ...x, service_image: v } : x) };
        setDevice(patch(next));
        try {
            await send(COMMANDS.DEVICE_UPDATE, {
                device_cid:   device.device_cid,
                endpoint_cid: targetService.endpoint_cid,
                service_image: next,
            });
        } catch {
            setDevice(patch(prev));
        }
        setImageSheetOpen(false);
    }

    // ---- Identify -----------------------------------------------------------

    async function handleIdentify() {
        if (identifying || !device) return;
        setIdentifying(true);
        try {
            const result = await send(COMMANDS.DEVICE_IDENTIFY, { device_cid: device.device_cid });
            const dur = result.duration ?? 10;
            setIdentifySecs(dur);
            identifyRef.current = setInterval(() => {
                setIdentifySecs(prev => {
                    if (prev <= 1) { clearInterval(identifyRef.current); setIdentifying(false); return 0; }
                    return prev - 1;
                });
            }, 1000);
        } catch {
            setIdentifying(false);
        }
    }

    // ---- Location picker ----------------------------------------------------

    async function handleLocationSelect(location_id) {
        if (!device) return;
        // "New location…" row: open the location editor. The sheet must be closed
        // here — it portals to <body>, so it would otherwise float on top of the
        // editor instead of being covered with the rest of the pane. The return
        // effect reopens it (see below).
        if (location_id === ADD_LOCATION) {
            locBaselineRef.current = newLocationId ?? null;
            setAwaitingLoc(true);
            setLocationSheetOpen(false);
            onAddLocation?.();
            return;
        }
        setLocationSheetOpen(false);
        assignLocation(location_id);
    }

    async function assignLocation(location_id) {
        try {
            const result = await send(COMMANDS.DEVICE_UPDATE, {
                device_cid: device.device_cid,
                location_id,
            });
            setDevice(result.device);
        } catch {
            // leave as-is
        }
    }

    // Returning from the location editor (opened via the "New location…" row):
    // reopen the picker (it was closed when the editor opened) and, when a
    // location newer than the arm-time baseline was created, assign it to this
    // device so it lands highlighted. Backing out without creating anything just
    // reopens the picker with the previous selection untouched.
    useEffect(() => {
        if (!awaitingLoc || !active || !device) return;
        if (newLocationId != null && newLocationId !== locBaselineRef.current) {
            // Optimistically reflect the new location so the reopened picker shows
            // it highlighted (and scrolls to it) right away; assignLocation then
            // persists and reconciles with the server's copy.
            setDevice(prev => prev ? { ...prev, location_id: newLocationId } : prev);
            assignLocation(newLocationId);
            onConsumeNewLocation?.();
        }
        setLocationSheetOpen(true);
        setAwaitingLoc(false);
    }, [awaitingLoc, active, newLocationId, device]); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- Timer helpers ------------------------------------------------------

    async function refreshTimers() {
        try {
            const result = await send(COMMANDS.TIMER_LIST, {});
            setTimerList(result.timers || []);
            setManualHolds(result.manual_holds || []);
        } catch { }
    }

    function resetTimerPanel() {
        setTimerPanelOpen(false);
        setTimerCustomSecs(0);
        setTimerCustomTime('');
        setTimerActionOverride(null);
        setTimerActionSheetOpen(false);
        setTimerError(null);
    }

    async function handleSetTimer() {
        if (!targetClusterCid) return;
        let fire_at = null, duration_seconds = null;
        if (timerCustomTime) {
            const [hours, minutes] = timerCustomTime.split(':').map(Number);
            const target = new Date();
            target.setHours(hours, minutes, 0, 0);
            if (target <= new Date()) target.setDate(target.getDate() + 1);
            fire_at = target.toISOString();
        } else if (timerCustomSecs > 0) {
            duration_seconds = timerCustomSecs;
        } else {
            setTimerError(t('detail.timer_need_time'));
            return;
        }
        setTimerSaving(true);
        setTimerError(null);
        try {
            await send(COMMANDS.TIMER_SET, {
                timer_type:  'adhoc',
                target_cid:  targetClusterCid,
                target_type: 'cluster',
                action:      timerAction,
                ...(fire_at ? { fire_at } : { duration_seconds }),
            });
            await refreshTimers();
            resetTimerPanel();
        } catch (e) {
            setTimerError(e.message || t('detail.timer_set_failed'));
        } finally {
            setTimerSaving(false);
        }
    }

    async function handleCancelTimer(timer_cid) {
        try {
            await send(COMMANDS.TIMER_CANCEL, { timer_cid });
            setTimerList(prev => prev.filter(t => t.timer_cid !== timer_cid));
        } catch { }
    }

    async function handleHoldCancel(watch_cid, member_cluster_cid) {
        try {
            await send(COMMANDS.WATCH_HOLD_CANCEL, { watch_cid, member_cluster_cid });
        } catch { }
    }

    async function handleReleaseHold(cluster_cid) {
        setManualHolds(prev => prev.filter(h => h.cluster_cid !== cluster_cid));
        try {
            await send(COMMANDS.OVERRIDE_HOLD_RELEASE, { cluster_cid });
        } catch { }
    }

    // ---- Derived state ------------------------------------------------------

    const locPath = device ? locationPath(device.location_id, locations) : null;

    // Timer derived values
    const targetService    = device ? (activeEp
        ? device.services?.find(s => s.endpoint_cid === activeEp)
        : device.services?.[0]) : null;
    const targetPrimaryAttr = pickPrimaryAttr(targetService?.primary_attrs);

    // Telemetry attributes across all services → "Sensor History" charts.
    // Service page: a tap on a specific service (ep_filter) scopes this page to
    // that one endpoint — siblings fall away and it reads as a single service.
    // Used by telemetry, behaviors, and serviceRows below.
    const serviceScoped = !!activeEp && !device?.is_group
        && (device?.services || []).some(s => s.endpoint_cid === activeEp);
    const scopedServices = (device?.services || [])
        .filter(s => !serviceScoped || s.endpoint_cid === activeEp);

    const telemetryAttrs = scopedServices.flatMap(s =>
        (s.primary_attrs || [])
            .filter(a => a.is_telemetry && a.cluster_cid && a.attribute_id != null)
            .map(a => ({
                target_cid: `${a.cluster_cid}.${a.attribute_id}`,
                label:      telemetryChartLabel(a, t('detail.sensor_fallback')),
                type:       a.type ?? null,
            })));
    const onOffTimerAttr    = supportsOnOffActions(targetPrimaryAttr?.system_name) ? targetPrimaryAttr : null;
    const timerDeviceIsOn  = onOffTimerAttr?.hot_value === 1 || onOffTimerAttr?.value === 1;
    // Default to flipping the current state, but honour an explicit user choice
    // so they can force ON or OFF regardless of the present state.
    const timerAction      = timerActionOverride ?? (timerDeviceIsOn ? 'off' : 'on');
    const targetClusterCid = onOffTimerAttr?.cluster_cid ?? null;

    const devicePrefix = activeEp ? (activeEp + '.') : (node_cid ? (node_cid + '.') : null);
    const deviceTimers = timerList.filter(t => {
        if (!devicePrefix) return false;
        if (t.target_cid.startsWith(devicePrefix)) return true;
        if (activeEp && t.target_cid === activeEp) return true;
        return false;
    });
    const adhocTimer  = deviceTimers.find(t => t.timer_type === 'adhoc') ?? null;

    // Hold-watch countdowns and manual (toggle) holds for THIS device — the same
    // rows the home Active Timers card builds, filtered to this device by cid
    // prefix. member_cluster_cid / cluster_cid sit under the endpoint, so the
    // shared devicePrefix (node- or endpoint-scoped) matches them directly.
    const deviceHolds = devicePrefix
        ? buildHoldCountdowns(watches, routines).filter(h => h.member_cluster_cid?.startsWith(devicePrefix))
        : [];
    const deviceManualHolds = devicePrefix
        ? manualHolds.filter(mh => mh.cluster_cid?.startsWith(devicePrefix))
        : [];

    // Group-of-services derived values (is_group only).
    const isGroup          = device?.is_group === true;
    // All typed services on this real device — the sibling tab strip that
    // replaces the retired device page's service list. Switching among them is an
    // in-page scope swap (setActiveEp), so the strip is only worth showing when
    // there's more than one service to switch between.
    const serviceTabs = !isGroup
        ? (device?.services || []).filter(s => s.endpoint_type_name)
        : [];
    const hasIdentify      = device?.services?.some(svc =>
        svc.primary_attrs?.some(attr => attr.cluster_system_name === 'Identify')
    );

    const serviceRows = (device?.services || [])
        .filter(svc => svc.endpoint_type_name)
        .filter(svc => !serviceScoped || svc.endpoint_cid === activeEp)
        .map(svc => {
            const primaryAttr = pickPrimaryAttr(svc.primary_attrs);
            const onOffAttr  = pickToggleAttr(svc.primary_attrs);
            const levelAttr  = pickLevelAttr(svc.primary_attrs);
            const thermoAttr = (svc.primary_attrs || []).find(a => a.cluster_system_name === 'Thermostat');
            const thermoDisplay = thermoAttr
                ? (formatAttributeValue(thermoAttr.value, thermoAttr.type, settings, thermoAttr.precision) ?? thermoAttr.display_value ?? null)
                : null;
            return { svc, primaryAttr, onOffAttr, levelAttr, thermoDisplay };
        });

    // First OnOff cluster across all services — drives the action-bar power button.
    const primaryOnOff = serviceRows.find(r => r.onOffAttr)?.onOffAttr ?? null;
    const isOn         = primaryOnOff?.hot_value === 1 || primaryOnOff?.value === 1;

    // Events are already scoped by the server (per active tab endpoint).


    // ---- Render -------------------------------------------------------------

    // Header names the page *type*; the specific name lives in the body hero.
    const headerType = isGroup
        ? t('detail.type_group')
        : (serviceScoped ? t('detail.type_service') : t('detail.type_device'));

    const heroLabel = targetService ? serviceLabel(targetService) : (device ? deviceLabel(device) : '');

    return (
        <div
            className="drawer-container--fullscreen"
            data-status={device ? deviceCardStatus(device) : undefined}
        >
            <Header
                title={headerType}
                onClose={onClose}
                actions={device
                    ? <FavoriteButton cid={device.device_cid} favorites={favorites} onToggle={onToggleFavorite} />
                    : undefined}
            />

            {loading && <p className="status-loading">Loading…</p>}
            {error   && <p className="status-error">Failed to load: {error}</p>}

            {device && !loading && <>

                <PageHero
                    label={heroLabel}
                    editable={!!device && canRun(user, COMMANDS.ENDPOINT_RENAME)}
                    editing={editingName}
                    value={nameInput}
                    onChange={setNameInput}
                    onStartEdit={startEditName}
                    onCommit={confirmEditName}
                    onCancel={cancelEditName}
                    actions={!isGroup && (
                        <DeviceBadges
                            protocol={device.protocol}
                            isThread={device.is_thread}
                            repeaterRole={device.repeater_role}
                            wifiRssi={device.wifi_rssi}
                            battery={device.battery}
                            online={online}
                        />
                    )}
                />

                {/* Device-level rows (location + When Offline). These are
                    node-level and shared across a device's services, so every
                    service page of a real device carries them — the device page is
                    being retired. Groups have no underlying node, so skip.
                    (Identity badges now sit in the hero name row via DeviceBadges.) */}
                {!isGroup && (<>
                {/* Reassigning the location sends DEVICE_UPDATE, so the row is
                    only tappable when policy allows it; the location text (and
                    the identify button, which is device.control) stay for all. */}
                <div
                    className={styles.locationRow}
                    style={{ cursor: canRun(user, COMMANDS.DEVICE_UPDATE) ? 'pointer' : 'default' }}
                    onClick={canRun(user, COMMANDS.DEVICE_UPDATE) ? () => setLocationSheetOpen(true) : undefined}
                >
                    {online && hasIdentify ? (
                        <button
                            className="btn btn-icon"
                            title={identifying ? t('detail.identifying', { secs: identifySecs }) : t('detail.identify')}
                            style={{ color: identifying ? 'var(--accent)' : undefined }}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={e => { e.stopPropagation(); handleIdentify(); }}
                        >
                            <LocationIcon />
                        </button>
                    ) : (
                        <LocationIcon className="btn btn-icon" />
                    )}
                    <div className={styles.locationContent}>
                        <span className="font-lg dim">{locPath || t('detail.not_assigned')}</span>
                    </div>
                    {identifying && <span className="font-sm" style={{ color: 'var(--accent)' }}>{identifySecs}s</span>}
                </div>

                {/* "How important is this service?" (offline tier) now lives as the
                    first row of the Service Settings card below. */}

                <BottomSheet
                    open={locationSheetOpen}
                    title={t('detail.location')}
                    options={locationOptions(locations, t, { addNew: true })}
                    value={device.location_id}
                    onSelect={handleLocationSelect}
                    onClose={() => setLocationSheetOpen(false)}
                    searchable showCancel scrollToActive
                />
                <BottomSheet
                    open={offlineSheetOpen}
                    title={t('detail.when_offline')}
                    options={OFFLINE_TIERS.map(tr => ({
                        value: tr.key,
                        label: (
                            <span style={{ display: 'flex', flexDirection: 'column' }}>
                                <span>{t(tr.labelKey)}</span>
                                <span className="font-sm dim">{t(tr.descKey)}</span>
                            </span>
                        ),
                    }))}
                    value={device?.offline_tier ?? 'non_critical'}
                    onSelect={setTier}
                    onClose={() => setOfflineSheetOpen(false)}
                />
                </>)}

                {/* Hero — the single scoped service. */}
                {serviceRows.length > 0 && (
                    <div className={styles.servicesSection}>
                        {serviceRows.slice(0, 1).map(({ svc, primaryAttr, onOffAttr, levelAttr, thermoDisplay }) => {
                            const CustomControl = CONTROL_REGISTRY[svc.icon_name] ?? null;
                            if (CustomControl) {
                                // The headline attribute's OWN change time; falls back
                                // to the device's first-seen ("Added …") when it has
                                // no recorded change — never a sibling attribute's time.
                                const lastChanged = serviceTimestampLabel(primaryAttr, svc.date_commissioned, settings, t);
                                return (
                                    <div key={svc.endpoint_cid} className={styles.serviceColumn}>
                                        <CustomControl
                                            service={svc}
                                            online={online}
                                            send={send}
                                        />
                                        {lastChanged && (
                                            <span className="font-md dim">
                                                {lastChanged}
                                            </span>
                                        )}
                                    </div>
                                );
                            }
                            const display = thermoDisplay
                                ?? (primaryAttr
                                    ? (formatAttributeValue(primaryAttr.value, primaryAttr.type, settings, primaryAttr.precision)
                                        ?? primaryAttr.display_value
                                        ?? String(primaryAttr.value ?? ''))
                                    : null);
                            // The headline attribute's OWN change time; falls back to
                            // the device's first-seen ("Added …") when it has no
                            // recorded change — never a sibling attribute's time.
                            const lastChanged = serviceTimestampLabel(primaryAttr, svc.date_commissioned, settings, t);
                            // Info badges — whitelisted descriptor attributes
                            // (attribute_dict.display_in_ui, e.g. PowerMode AC/DC)
                            // rendered as small pills under the hero image.
                            const badgeAttrs = infoBadgeAttrs(svc.primary_attrs);
                            return (
                                <div key={svc.endpoint_cid} className={styles.serviceColumn} style={{ position: 'relative' }}>
                                    <EndpointIcon
                                        svc={svc}
                                        primaryAttr={primaryAttr}
                                        iconHeight={80}
                                        online={online}
                                        showValue
                                    />

                                    {badgeAttrs.length > 0 && (
                                        <div style={{ display: 'flex', gap: 'var(--space-6)' }}>
                                            {badgeAttrs.map(b => (
                                                <span key={`${b.cluster_cid}.${b.attribute_id}`} className="count-badge">
                                                    {primaryAttrText(b, settings)}
                                                </span>
                                            ))}
                                        </div>
                                    )}

                                    {lastChanged && (
                                        <span className="font-md dim">
                                            {lastChanged}
                                        </span>
                                    )}
                                    {levelAttr && (
                                        <div style={{ position: 'absolute', left: '100%', bottom: 0, marginLeft: 'var(--space-32)' }}>
                                            <LevelSlider
                                                levelAttr={levelAttr}
                                                online={online && (onOffAttr ? onOffAttr.hot_value === 1 || onOffAttr.value === 1 : true)}
                                                send={send}
                                            />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}


                {/* Action row: Offline status (centered) | Timer · Power.
                    The favorite now lives in the page header, left of the menu. */}
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', padding: 'var(--space-8) var(--space-12)', flexShrink: 0 }}>
                    {!online && (
                        <span
                            className="font-md"
                            style={{ position: 'absolute', left: '50%', transform: 'translateX(-50%)', whiteSpace: 'nowrap' }}
                        >
                            {t('status.offline')}
                            {device?.offline_since && (
                                <span className="dim font-sm"> · {formatElapsedSince(device.offline_since)}</span>
                            )}
                        </span>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                        {/* Timer — opens the timer sheet; accent + countdown when one is set. */}
                        {!isGroup && targetClusterCid && canRun(user, COMMANDS.TIMER_SET) && (
                            <button
                                className={styles.iconBtn}
                                title={t('detail.timer')}
                                style={{ color: adhocTimer ? 'var(--accent)' : undefined, background: 'transparent', display: 'inline-flex', alignItems: 'center', gap: 'var(--space-4)' }}
                                onClick={() => { setTimerError(null); setTimerPanelOpen(true); }}
                            >
                                <TimerIcon />
                            </button>
                        )}
                        {!isGroup && online && primaryOnOff && (
                            <button
                                className={styles.iconBtn}
                                title={isOn ? t('device.turn_off') : t('device.turn_on')}
                                style={{ background: 'transparent' }}
                                onClick={() => send(COMMANDS.CLUSTER_TOGGLE, { cluster_cid: primaryOnOff.cluster_cid, command: 'Toggle' }).catch(() => {})}
                            >
                                <PowerIcon tone={isOn ? 'accent-amber' : undefined} />
                            </button>
                        )}
                    </div>
                </div>

                {/* Timer sheet — set an adhoc on/off timer, or view/cancel the
                    active one. Opened from the timer icon in the action row. */}
                {!isGroup && targetClusterCid && (
                    <Sheet
                        open={timerPanelOpen}
                        title={t('detail.timer')}
                        onClose={resetTimerPanel}
                        keyboardAware
                    >
                        {adhocTimer ? (
                            <div className="drawer-item drawer-item--spread">
                                <div>
                                    <div style={{ fontSize: 'var(--font-size-md)' }}>
                                        {t('detail.timer_turns_at', {
                                            action: adhocTimer.action,
                                            time: new Date(adhocTimer.fire_at).toLocaleTimeString(undefined, {
                                                hour:    'numeric',
                                                minute:  '2-digit',
                                                hour12:  settings?.time_format !== '24h',
                                                ...(settings?.timezone ? { timeZone: settings.timezone } : {}),
                                            }),
                                        })}
                                    </div>
                                    <div style={{ fontSize: 'var(--font-size-md)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                                        <span>{t('detail.countdown')}: {formatCountdown(adhocTimer.fire_at, t)}</span>
                                        <button
                                            className="btn btn-secondary"
                                            style={{ fontSize: 'var(--font-size-sm)', padding: 'var(--space-2) var(--space-8)' }}
                                            onClick={() => handleCancelTimer(adhocTimer.timer_cid)}
                                        >
                                            {t('common.cancel')}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        ) : (
                            <div style={{ padding: 'var(--space-8) var(--space-16) var(--space-12)', display: 'flex', flexDirection: 'column', gap: 'var(--space-10)' }}>

                                <div className="font-md" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)', flexWrap: 'wrap' }}>
                                    {t('detail.timer_turn')}
                                    <button
                                        type="button"
                                        onClick={() => setTimerActionSheetOpen(true)}
                                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'var(--accent)', fontWeight: 'var(--font-weight-bold)', display: 'inline-flex', alignItems: 'center', gap: 'var(--space-4)' }}
                                    >
                                        {timerAction === 'on' ? t('detail.timer_on') : t('detail.timer_off')}
                                        <span style={{ color: 'var(--text-muted)', fontSize: '1.2em', lineHeight: 1 }}>▾</span>
                                    </button>
                                    {t('detail.timer_in')}
                                </div>

                                <BottomSheet
                                    open={timerActionSheetOpen}
                                    title={t('detail.timer_action')}
                                    options={[
                                        { value: 'on',  label: t('detail.timer_turn_on') },
                                        { value: 'off', label: t('detail.timer_turn_off') },
                                    ]}
                                    value={timerAction}
                                    onSelect={v => setTimerActionOverride(v)}
                                    onClose={() => setTimerActionSheetOpen(false)}
                                />

                                <div className="field">
                                    <DurationPicker
                                        value={timerCustomSecs}
                                        onChange={secs => { setTimerCustomSecs(secs); setTimerCustomTime(''); }}
                                    />
                                </div>

                                <div className="field">
                                    <label className="font-sm dim">{t('detail.or_specific_time')}</label>
                                    <div style={{ display: 'flex', gap: 'var(--space-8)', alignItems: 'center' }}>
                                        <input
                                            className="input"
                                            type="time"
                                            style={{ flex: 1 }}
                                            value={timerCustomTime}
                                            onChange={e => { setTimerCustomTime(e.target.value); setTimerCustomSecs(0); }}
                                        />
                                        <button className="btn btn-primary" onClick={handleSetTimer} disabled={timerSaving}>
                                            {timerSaving ? '…' : t('detail.set_timer')}
                                        </button>
                                    </div>
                                </div>

                                {timerError && <p className="status-error" style={{ margin: 0 }}>{timerError}</p>}
                            </div>
                        )}
                    </Sheet>
                )}

                {/* Bars stack — Watches, Events */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-12)', padding: 'var(--space-12)' }}>

                {/* Active Timers — same card as the home page, filtered to this
                    device: adhoc/override timers, hold-watch countdowns, and
                    manual holds. Navigation is disabled (devices=[]) since we're
                    already on this device. */}
                {(deviceTimers.length > 0 || deviceHolds.length > 0 || deviceManualHolds.length > 0) && (
                    <ActiveTimerCard
                        timers={deviceTimers}
                        holds={deviceHolds}
                        manualHolds={deviceManualHolds}
                        devices={[]}
                        groups={groups}
                        onCancel={handleCancelTimer}
                        onCancelHold={handleHoldCancel}
                        onReleaseHold={handleReleaseHold}
                        onNavigate={() => {}}
                    />
                )}

                {/* Sibling service strip — the other services sharing this device.
                    A "Siblings:" label then a horizontal, highlight-the-current tab
                    bar that re-scopes the whole page in place (setActiveEp) instead
                    of pushing a new page, so touring siblings never grows the nav
                    stack. Shown only when there's more than one service to switch
                    between. */}
                {serviceTabs.length > 1 && (
                    <div className={styles.siblingRow}>
                        <span className={styles.siblingLabel}>{t('detail.siblings_label')}</span>
                        <div className={styles.siblingTabs} role="tablist">
                            {serviceTabs.map(svc => (
                                <button
                                    key={svc.endpoint_cid}
                                    role="tab"
                                    aria-selected={svc.endpoint_cid === activeEp}
                                    className={`${styles.tab} ${svc.endpoint_cid === activeEp ? styles.tabActive : ''}`}
                                    onClick={() => setActiveEp(svc.endpoint_cid)}
                                >
                                    <span className={styles.tabName}>{serviceLabel(svc)}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {/* Behaviors. Real devices use the per-service launcher: the
                    device is a container, the service is the atomic subject, so
                    each service taps through to its own two lenses (decision
                    #10/#11). Groups keep the original single Watches section —
                    their sources are group-shaped, not per-endpoint. A memberless
                    group has no anchor endpoint, so skip it then. */}
                {!isGroup && canRun(user, COMMANDS.ROUTINE_GET_WATCHES) && (
                    <BehaviorsSection
                        device={device}
                        watches={watches}
                        routines={routines}
                        groups={groups}
                        ep_filter={serviceScoped ? activeEp : null}
                        onOpenServiceBehaviors={svc => onOpenServiceBehaviors?.(node_cid, svc)}
                    />
                )}
                {/* Groups — join/leave this service to/from cluster groups. Only
                    for real-device services (groups are typed on a node's cluster);
                    needs a scoped endpoint to know which service is the subject. */}
                {!isGroup && targetService?.endpoint_cid && canRun(user, COMMANDS.GROUP_ADD_MEMBER) && (
                    <GroupMembershipPicker
                        endpoint_cid={targetService.endpoint_cid}
                        primaryClusterCid={targetPrimaryAttr?.cluster_cid ?? null}
                        groups={groups}
                        send={send}
                        onGroupsChange={onGroupsChange}
                        onOpenGroup={onOpenGroup}
                    />
                )}
                {/* Sensor history — telemetry charts for numeric sensor attrs */}
                <TelemetrySection attrs={telemetryAttrs} send={send} />

                {/* Event Log — the page is scoped to one service (ep_filter), so
                    this is a single tab over that endpoint. */}
                <EventLogSection
                    send={send}
                    services={scopedServices}
                    resetKey={activeEp ?? device_cid ?? node_cid ?? null}
                    locations={locations}
                />

                {/* Service Settings — offline alert tier plus per-service rows
                    (user override, hold indicator, brightness curve), each a
                    BottomSheet picklist row. House policy per offline tier is set
                    in Server Config; this picks the tier. Admin-only; not shown for
                    groups (no node, so no offline tier). */}
                {!isGroup && canRun(user, COMMANDS.DEVICE_UPDATE) && (() => {
                    const tier        = device.offline_tier ?? 'non_critical';
                    const activeTier  = OFFLINE_TIERS.find(x => x.key === tier) ?? OFFLINE_TIERS[1];
                    // User override is offered per on/off service.
                    const onOffSvcs   = serviceRows.filter(r => r.onOffAttr).map(r => r.svc);
                    // Brightness curve is offered per dimmable service.
                    const dimmableSvcs = serviceRows.filter(r => r.levelAttr).map(r => r.svc);
                    const overrideLabel = (secs) => {
                        const p = OVERRIDE_PRESETS.find(x => x.value === (secs ?? null));
                        return p ? t(p.key) : t('detail.override_minutes', { n: Math.round(secs / 60) });
                    };
                    // Candidate hold indicators: every on/off service in the system.
                    // Labels come from the centralized location-aware resolver
                    // (useLabel().fromCid) so a service with no user-set name shows
                    // "Type (Location)" — never the raw cid.
                    // Dedup by on_off_cluster_cid — the same service can surface
                    // under more than one entry in `devices`, which would list it
                    // multiple times in the picklist.
                    const indicatorByCid = new Map();
                    for (const d of devices || []) {
                        for (const s of d.services || []) {
                            if (s.on_off_cluster_cid && !indicatorByCid.has(s.on_off_cluster_cid)) {
                                indicatorByCid.set(s.on_off_cluster_cid, {
                                    value: s.on_off_cluster_cid,
                                    // Full location path in the picklist (not the minimal suffix).
                                    label: label.fromCid(s.on_off_cluster_cid, { fullPath: true }).qualified,
                                    icon:  <ServiceOptionIcon icon_name={s.icon_name} />,
                                });
                            }
                        }
                    }
                    const indicatorOptions = [
                        { value: '', label: t('detail.indicator_none') },
                        ...[...indicatorByCid.values()]
                            .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
                    ];
                    const indicatorLabel = (svc) => {
                        const cid = svc.override_indicator_cid ?? null;
                        if (!cid) return t('detail.indicator_none');
                        return indicatorOptions.find(o => o.value === cid)?.label ?? cid;
                    };
                    return (
                        <>
                        <CollapseCard
                            title={t('detail.settings')}
                            expanded={deviceSettingsOpen}
                            onToggle={() => setDeviceSettingsOpen(o => !o)}
                            headerRight={
                                <span style={{ marginLeft: 'auto' }}>
                                    <HelpButton title={t('help.settings.title')}>
                                        <HelpBody lead={t('help.settings.lead')}>
                                            <HelpItem term={t('detail.when_offline')}       desc={t('help.settings.offline')} />
                                            <HelpItem term={t('detail.service_image')}      desc={t('help.settings.image')} />
                                            <HelpItem term={t('detail.user_override')}      desc={t('help.settings.override')} />
                                            <HelpItem term={t('detail.hold_indicator')}     desc={t('help.settings.indicator')} />
                                            <HelpItem term={t('detail.state_verification')} desc={t('help.settings.verification')} />
                                            <HelpItem term={t('detail.brightness_schedule')} desc={t('help.settings.brightness')} />
                                        </HelpBody>
                                    </HelpButton>
                                </span>
                            }
                        >
                            {/* "How important is this service?" — the offline tier.
                                First row on every real device's service page; the tier
                                is node-level, so any of a device's service pages edits
                                the same value (the device page is retired). */}
                            <div className="drawer-item drawer-item--spread" style={{ cursor: 'pointer' }} onClick={() => setOfflineSheetOpen(true)}>
                                <span className="dim">{t('detail.when_offline')}</span>
                                <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                                    <span className="font-md">{t(activeTier.labelKey)}</span>
                                    <ForwardIcon />
                                </span>
                            </div>

                            {/* Service image — per-service override of the service's icon.
                                Only shown when viewing a single service (scoped by ep_filter). */}
                            {targetService && (
                                <>
                                <div className="drawer-divider" />
                                <div
                                    className="drawer-item drawer-item--spread"
                                    style={{ cursor: 'pointer' }}
                                    onClick={() => setImageSheetOpen(true)}
                                >
                                    <span className="dim">{t('detail.service_image')}</span>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                                        <span className="font-md">{targetService.service_image ? targetService.service_image : t('detail.service_image_default')}</span>
                                        <ForwardIcon />
                                    </span>
                                </div>
                                </>
                            )}

                            {/* User override — how long to ignore routine control of an
                                on/off service after the user sets it by hand. One row
                                per on/off service. */}
                            {onOffSvcs.map((svc, oi) => (
                                <div key={svc.endpoint_cid}>
                                    <div className="drawer-divider" />
                                    <div
                                        className="drawer-item drawer-item--spread"
                                        style={{ cursor: 'pointer' }}
                                        onClick={() => setOverrideSheetSvc(svc)}
                                    >
                                        <span className="dim">{onOffSvcs.length > 1
                                            ? `${t('detail.user_override')} · ${serviceLabel(svc)}`
                                            : t('detail.user_override')}</span>
                                        <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                                            <span className="font-md">{overrideLabel(svc.user_override_seconds ?? null)}</span>
                                            <ForwardIcon />
                                        </span>
                                    </div>
                                    {/* Hold indicator — shown whenever the override
                                        engages a hold (toggle latch or any timed
                                        window). Server-resolved so "Use default"
                                        tracks the actual global default: the row is
                                        hidden for Off and for a default that is Off. */}
                                    {svc.override_engages_hold && (
                                        <div
                                            className="drawer-item drawer-item--spread"
                                            style={{ cursor: 'pointer' }}
                                            onClick={() => setIndicatorSheetSvc(svc)}
                                        >
                                            <span className="dim" style={{ flexShrink: 0 }}>{t('detail.hold_indicator')}</span>
                                            <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', minWidth: 0, flex: 1, justifyContent: 'flex-end' }}>
                                                <span className="font-md" style={{ whiteSpace: 'normal', textAlign: 'right', wordBreak: 'break-word', minWidth: 0 }}>{indicatorLabel(svc)}</span>
                                                <span style={{ flexShrink: 0, display: 'inline-flex' }}><ForwardIcon /></span>
                                            </span>
                                        </div>
                                    )}
                                    <div className="drawer-divider" />
                                    {/* State verification — confirm a command actually
                                        changed the device's state, not just that it was
                                        accepted. Opt-in per service (locks, above all). */}
                                    <label className="drawer-item drawer-item--spread" style={{ cursor: 'pointer' }}>
                                        <span className="dim">{onOffSvcs.length > 1
                                            ? `${t('detail.state_verification')} · ${serviceLabel(svc)}`
                                            : t('detail.state_verification')}</span>
                                        <span className="toggle-switch">
                                            <input
                                                type="checkbox"
                                                checked={svc.state_verification === true}
                                                onChange={e => setStateVerification(svc, e.target.checked)}
                                            />
                                            <span className="toggle-slider" />
                                        </span>
                                    </label>
                                </div>
                            ))}

                            {/* Brightness by time of day — per dimmable service, a spread
                                row matching the rows above. Tapping opens the curve
                                picker sheet (App.Curve library + "＋ New curve…"). */}
                            {dimmableSvcs.map(svc => (
                                <div key={`bright-${svc.endpoint_cid}`}>
                                    <div className="drawer-divider" />
                                    <CurvePicker
                                        value={svc.level_curve_cid ?? null}
                                        onChange={cid => setLevelCurveCid(svc, cid)}
                                        send={send}
                                        active={active}
                                        asRow
                                        label={dimmableSvcs.length > 1
                                            ? `${t('detail.brightness_schedule')} · ${serviceLabel(svc)}`
                                            : t('detail.brightness_schedule')}
                                        onCreateCurve={() => onAddCurve?.()}
                                        onEditCurve={onEditCurve}
                                        newCurveId={newCurveId}
                                        onConsumeNewCurve={onConsumeNewCurve}
                                    />
                                </div>
                            ))}
                        </CollapseCard>

                        <BottomSheet
                            open={!!overrideSheetSvc}
                            title={t('detail.user_override')}
                            options={OVERRIDE_PRESETS.map(p => ({
                                value: p.value === null ? '__default__' : p.value,
                                label: t(p.key),
                            }))}
                            value={overrideSheetSvc
                                ? ((overrideSheetSvc.user_override_seconds ?? null) === null
                                    ? '__default__'
                                    : overrideSheetSvc.user_override_seconds)
                                : undefined}
                            onSelect={(v) => setOverride(overrideSheetSvc, v === '__default__' ? null : v)}
                            onClose={() => setOverrideSheetSvc(null)}
                        />

                        <BottomSheet
                            open={!!indicatorSheetSvc}
                            title={t('detail.hold_indicator')}
                            options={indicatorOptions}
                            value={(indicatorSheetSvc?.override_indicator_cid) ?? ''}
                            onSelect={(v) => setIndicator(indicatorSheetSvc, v)}
                            onClose={() => setIndicatorSheetSvc(null)}
                        />

                        <ServiceImagePicker
                            open={imageSheetOpen}
                            currentImage={targetService?.service_image ?? null}
                            onSelect={setServiceImage}
                            onClose={() => setImageSheetOpen(false)}
                        />
                        </>
                    );
                })()}

                {/* (Sibling services now live in the horizontal tab strip under the
                    hero — an in-page scope swap, no longer a push-navigation card.) */}

                {/* Developer — quick links to the matching Device Catalog type,
                    plus the raw Device Properties and Control pages. Requires the
                    dev-tools capability AND the personal Developer Mode toggle; not
                    shown for groups (no underlying node). */}
                {!isGroup && userCan(user, CAP.DEV_TOOLS) && settings?.developer_mode === 1 && (
                    <CollapseCard
                        title={t('detail.developer')}
                        expanded={developerOpen}
                        onToggle={() => setDeveloperOpen(o => !o)}
                    >
                        {/* Jump straight to this service's type in the Device
                            Catalog. Keyed by (protocol, endpoint_type_id) — the
                            device carries the protocol, the scoped service its type.
                            Hidden when the active service has no resolvable type. */}
                        {targetService?.endpoint_type_id != null && (
                            <>
                                <div
                                    className="drawer-item drawer-item--spread"
                                    style={{ cursor: 'pointer' }}
                                    onClick={() => onOpenDeviceCatalog?.({
                                        protocol:         device.protocol,
                                        endpoint_type_id: targetService.endpoint_type_id,
                                    })}
                                >
                                    <span>{t('detail.developer_catalog')}</span>
                                    <ForwardIcon />
                                </div>
                                <div className="drawer-divider" />
                            </>
                        )}
                        <div className="drawer-item drawer-item--spread" style={{ cursor: 'pointer' }} onClick={onOpenDeviceProperties}>
                            <span>{t('deviceprops.title')}</span>
                            <ForwardIcon />
                        </div>
                        <div className="drawer-divider" />
                        <div className="drawer-item drawer-item--spread" style={{ cursor: 'pointer' }} onClick={onOpenDeviceControl}>
                            <span>{t('devicecontrol.title')}</span>
                            <ForwardIcon />
                        </div>
                    </CollapseCard>
                )}

                </div>

            </>}
        </div>
    );
}
