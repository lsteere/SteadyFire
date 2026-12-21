// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageDeviceDetail.jsx
// ============================================================================
// Device detail page. Scoped to a single service when opened with an ep_filter
// (a tap on a service card); otherwise shows the whole device.

import { useState, useEffect, useRef } from 'react';
import { COMMANDS, userCan, canRun, CAP } from '../../../shared/Shared.js';
import { useUser }                     from '../context/UserContext.js';
import { useSubscribeTimerEvents }     from '../context/TimerEventsContext.js';
import { useSubscribeClusterState }    from '../context/ClusterStateContext.js';
import { useSeverity }                 from '../context/SeverityContext.jsx';
import { OFFLINE_ALERT_KEY, levelOfResponse, resolveResponse } from '../../../shared/Severity.js';
import { serviceTimestampLabel } from '../utils/display.js';
import { commandLabel } from '../utils/args.js';
import { pickPrimaryAttr, pickToggleAttr, pickLevelAttr, pickModeAttr, pickColorControl, pickStateCommandAttr, stateCommandPressable, telemetryChartLabel, calcChartAttrs, serviceToggle, canVerifyState } from '../utils/attributes.js';
import ToggleButton from '../parts/buttonToggle.jsx';
import { deviceLabel, serviceLabel, locationPathFull, offlineWhy } from '../utils/labels.js';
import { applyClusterStateToDevices } from '../utils/clusterState.js';
import { IMPORTANCE_LEVELS, importanceLevel, removeBlockReason, disableTarget } from '../utils/helpers.js';
import { EndpointIcon, DeviceBadges, ServiceArtwork, DeviceKindIcon, ReadingTags } from '../parts/deviceComponents.jsx';
import MoveNetworkButton from '../parts/buttonMoveNetwork.jsx';
import ShareDeviceSheet  from '../parts/sheetShareDevice.jsx';
import Header                          from '../parts/header.jsx';
import Sheet  from '../parts/sheet.jsx';
import { useLocationPicker } from '../hooks/useLocationPicker.jsx';
import { fetchKitTypes } from '../hooks/useKitTypes.js';
import { fittingTypes } from '../../../shared/KitTypes.js';
import EventLogSection                 from '../cards/cardEventLog.jsx';
import BehaviorsSection                 from '../cards/cardBehaviors.jsx';
import AccessCodesSection              from '../cards/cardAccessCodes.jsx';
import VerificationRows                from '../parts/rowVerification.jsx';
import GroupMembershipPicker             from '../parts/pickerGroupMembership.jsx';
import ServiceImagePicker               from '../parts/pickerServiceImage.jsx';
import { LevelSlider }               from '../parts/sliderLevel.jsx';
import ModePicker                    from '../parts/pickerMode.jsx';
import { ColorControl }              from '../parts/colorControl.jsx';
import { TelemetrySection } from '../parts/telemetryChart.jsx';
import { SignalSheet, BatterySheet, unitCharts, hasSignalHistory, hasBatteryHistory } from '../parts/sheetUnitHistory.jsx';
import DurationPicker                  from '../parts/pickerDuration.jsx';
import styles                          from './pageDeviceDetail.module.css';
import { LocationIcon, TimerIcon, ForwardIcon, KitIcon, EditIcon, SettingsIcon, DeveloperIcon, FavoriteButton, ICON_SIZE_SM, CancelIcon, SaveIcon, ChevyRightIcon } from '../utils/Icons.jsx';
import { pageAllowed } from '../utils/pageAccess.js';
import CollapseCard                 from '../parts/cardCollapse.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import PageHero                     from '../parts/pageHero.jsx';
import { AutoField }                from '../parts/inputAutoName.jsx';
import DisabledBanner               from '../parts/bannerDisabled.jsx';
import EditorFooter, { DeviceImpacts, DeviceDeleteQuestion, deviceDeleteTitleKey } from '../parts/editorFooter.jsx';
import RepairSection            from '../parts/sectionRepair.jsx';
import ReadingsSheet, { ReadingsRow } from '../parts/sheetReadings.jsx';
import { withRanges }           from '../parts/pickerRange.jsx';
import { controlFor, hasPictureSlot } from '../controls/index.js';
import { placements } from '../utils/placements.js';
import { FallbackBoundary }          from '../parts/errorBoundary.jsx';
import { useT }                      from '../context/I18nContext.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import ActiveTimerCard, { buildReminders, formatCountdown } from '../cards/cardActiveTimers.jsx';
import OfflineLabel                 from '../parts/offlineLabel.jsx';
import { RangeViewProvider }        from '../parts/sheetRange.jsx';
import { isEnabled, stripAutoName } from '../../../shared/Utils.js';

// (Safety Interlocks are rows of the Service Settings card below. User Override
// is a card on the service's behaviors page — see cardOverride.jsx; its live
// hold stays here, on the Active Timers card.)

// ---- Helpers ----------------------------------------------------------------

// The location sheet is hooks/useLocationPicker.jsx, shared with a kit's page.

// ---- StateCommandControl ----------------------------------------------------
// One button per state the service's commands can put it in, the current state
// selected. For a service whose state is COMMANDED rather than written, so
// there is no value to toggle — a lock has LockDoor and UnlockDoor, not an
// on/off flag, and 'Toggle' is not among its commands.
//
// The buttons are the server-derived state_commands, never a hardcoded pair, so
// a cluster seeded with the same result_type 'static' rows gets its control with
// no change here.
//
// Each button is LABELLED with its action ("Lock") and SELECTED by its state
// (the door is locked), which is why the active one is shown rather than hidden:
// a lone "Unlock" button would leave the current position to be inferred from
// the artwork. Labels come from i18n keyed by command name — a protocol command
// name is an identifier, not a phrase a person should be shown, and 'LockDoor'
// has no business on a button. An unlabelled command falls back to its spaced
// name, so a newly seeded cluster reads as "Open Valve" until someone writes it
// a better word.

// The swatch for an "If this goes offline" choice: the colour a card's edge —
// and the Device Settings button — takes at that level. Ignore (level 0) leaves
// the attribute off, which draws the hollow chip; [data-severity="0"] would
// fill it with the text colour instead.
function OfflineChip({ response }) {
    const level = levelOfResponse(response);
    return <span className="severity-chip" data-severity={level || undefined} />;
}

function StateCommandControl({ stateAttr, online, send }) {
    const { t } = useT();

    // The active button is the one whose command lands on the CURRENT value.
    // Compared against value (the internal state), not display_value, which is
    // free to be reworded for display.
    const current = stateAttr.value == null ? null : String(stateAttr.value);

    return (
        <div className="row gap-xs">
            {stateAttr.state_commands.map((State_Command_) => {
                const { command_name, state_value } = State_Command_;
                const active = current === String(state_value);
                return (
                    <button
                        key={command_name}
                        className={`btn ${active ? 'btn-primary' : 'btn-secondary'} font-sm py-xs px-sm`}
                        // A state already reached needs no command — unless the
                        // command repeats (Play at a sounding speaker is another
                        // sound). Offline, none of them can be reached at all.
                        disabled={!online || !stateCommandPressable(State_Command_, active)}
                        onClick={() => send(COMMANDS.CLUSTER_TOGGLE, {
                            cluster_cid: stateAttr.cluster_cid,
                            command:     command_name,
                        }).catch(() => {})}
                    >
                        {commandLabel(command_name, t)}
                    </button>
                );
            })}
        </div>
    );
}


// ---- Component --------------------------------------------------------------

export default function ServiceDetailPage({
    open,
    node_cid,
    ep_filter,
    device_cid,
    connected,
    send,
    devices,
    locations,
    watches,
    routines,
    groups,
    modes = [],
    onGroupsChange,
    onWatchesChange,
    active,
    onAddLocation,
    newLocationId,
    onConsumeNewLocation,
    onClose,
    onOpenDeviceControl,
    onOpenDeviceProperties,
    onOpenDeviceCatalog,
    onOpenWatchEdit,
    onOpenServiceBehaviors,
    onOpenSounds,
    onOpenGroup,
    onOpenKit,
    favorites,
    onToggleFavorite,
    showToast,
    ranges = [],
    onOpenRangeEdit,
    navGuardRef,
}) {
    const { user, settings } = useUser();
    const { t } = useT();
    const { forDevice } = useSeverity();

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
    // The location row's sheet (shared with a kit's page). The pick is shown at
    // once so the reopened sheet highlights it; assignLocation then persists and
    // reconciles with the server's copy.
    const Location_ = useLocationPicker({
        active, value: device?.location_id, locations,
        onAssign: id => {
            if (!device) return;
            setDevice(prev => prev ? { ...prev, location_id: id } : prev);
            assignLocation(id);
        },
        onAddLocation, newLocationId, onConsumeNewLocation,
    });
    // The Readings sheet — where each reading shows, its Range, calculated
    // readings — opened from Service Settings (sheetReadings.jsx).
    const [readingsOpen, setReadingsOpen] = useState(false);
    // Armed when the user taps "New location…" so we only auto-select a location
    // created during *this* round-trip to the editor (baseline = newest id at arm
    // time; a different id on return means something new was created).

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
    const [deviceSheetOpen,  setDeviceSheetOpen]  = useState(false);
    const [shareSheetOpen,   setShareSheetOpen]   = useState(false);
    const [wifiSheetOpen,    setWifiSheetOpen]    = useState(false);
    const [batterySheetOpen, setBatterySheetOpen] = useState(false);
    const [threadSheetOpen,  setThreadSheetOpen]  = useState(false);
    // Service image picker state
    const [imageSheetOpen, setImageSheetOpen] = useState(false);

    // Service rename lives in its own sheet, opened from the service strip —
    // see the strip's comment for why it is not inline there.
    const [serviceNameSheetOpen, setServiceNameSheetOpen] = useState(false);
    const [serviceNameInput,     setServiceNameInput]     = useState('');
    const [serviceNameSeed,      setServiceNameSeed]      = useState('');

    // Both name boxes seed from THE STORED NAME, never from the displayed label.
    // The marker on a stored auto name is what tells the Auto toggle which state
    // it is in, and a label is the marker already resolved away — seeding from
    // one puts text the user never chose into the field and reads as custom.
    function startEditName() {
        setNameInput(device?.name ?? '');
        setEditingName(true);
    }

    function openServiceNameSheet() {
        setServiceNameInput(targetService?.name ?? '');
        setServiceNameSeed(targetService?.name ?? '');
        setServiceNameSheetOpen(true);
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
    }, [open, node_cid, ep_filter, device_cid, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    /**
     * Re-read THIS device from the server, keeping the page mounted.
     *
     * ★ CALLED AFTER EVERY SAVE ON THIS PAGE. The page holds its own copy of the
     * device and patches it optimistically with whatever the user typed, which
     * is right for the instant it takes the write to land and wrong the moment
     * the server has an opinion of its own — and it always does: a name handed
     * back to the generator is stored as a bare marker and DERIVED, so the text
     * that lands is never the text that was sent. Without this, saving "Auto"
     * left the field showing the marked wording the user was replacing until the
     * page was reopened.
     *
     * Deliberately not a broadcast subscription. The page already knows the
     * exact moment it changed something, and a save is rare and deliberate;
     * subscribing would mean re-deriving here which broadcasts are ours.
     */
    function reloadDevice() {
        if (!connected) return;
        const getParams = device_cid
            ? { device_cid }
            : { node_cid, ...(ep_filter ? { ep_filter } : {}) };
        send(COMMANDS.DEVICE_GET, getParams)
            .then(res => { if (res?.device) setDevice(res.device); })
            .catch(() => {});   // the optimistic patch stands; next save retries
    }

    // Live cluster state patch — this page's subscription to the server's state
    // stream. Only updates the live state on the page (icon, value); does not
    // touch the events list, which is on-demand via the "Show events" button.
    function patchClusterState(data, parsed) {
        setDevice(prev => {
            if (!prev) return prev;
            // No node short-circuit: a kit has no node, and matching (by node,
            // endpoint or carried cluster) happens inside
            // applyClusterStateToDevices, which returns an untouched device as is.
            const [updated] = applyClusterStateToDevices([prev], data, parsed);
            return updated;
        });
    }
    useSubscribeClusterState(patchClusterState);

    // Re-read on RETURN. Settings of this device are edited on pages pushed above
    // it — the service's behaviors page sets its override and its curve — and
    // this page holds its own copy, so without this the Behaviors card's hand and
    // curve pills kept what they said before the visit. Coming back is the one
    // moment that copy can be stale; the first activation is the initial load.
    const wasActiveRef = useRef(active);
    useEffect(() => {
        if (active && wasActiveRef.current === false) reloadDevice();
        wasActiveRef.current = active;
    }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

    // Reactively refresh on TIMER_UPDATED / TIMER_FIRED / TIMER_CANCELLED so
    // watch countdowns and adhoc timer state stay live without a manual reload.
    // (refreshTimers is hoisted further down — async function declaration.)
    useSubscribeTimerEvents(refreshTimers);

    // ★ This page saves as you go — except a typed name, which is kept only by
    // ✓ or Enter (design/Save_Rules_Design.md rule 5). Leaving with one typed
    // and not yet kept asks first, with the prompt an editor uses.
    const nameUnconfirmed = (editingName && nameInput.trim() !== (device?.name ?? ''))
        || (serviceNameSheetOpen && serviceNameInput.trim() !== serviceNameSeed.trim());
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty: nameUnconfirmed, onClose,
        bodyKey: 'common.unconfirmed_body',
    });

    if (!open) return null;

    const online = device?.status === 1;

    // ---- Name edit ----------------------------------------------------------

    function cancelEditName() {
        setEditingName(false);
    }

    // The HERO renames the DEVICE. Empty (or marked) hands the name back to the
    // server, which derives it from the node's vendor/product identity — so the
    // optimistic patch is a guess and the DEVICE_UPDATED broadcast carries the
    // text that actually landed.
    async function confirmEditName() {
        if (!device) return;
        const trimmed = nameInput.trim();
        setEditingName(false);
        // Compared against the SAME text the field was seeded with, so an
        // untouched box writes nothing — including the marker, which would
        // otherwise re-derive a name that is already derived.
        if (trimmed === (device.name ?? '')) return;
        const name = trimmed || null;
        setDevice(prev => prev && { ...prev, name });
        try {
            await send(COMMANDS.DEVICE_UPDATE, { device_cid: device.device_cid, name });
        } catch {
            // Swallowed: reloadDevice below re-reads whatever actually landed,
            // so a failed write corrects itself rather than rejecting into a
            // click handler with nothing to catch it.
        } finally {
            // The stored name is derived when the field was handed back, so what
            // landed is not what was sent — read it rather than assume it.
            reloadDevice();
        }
    }

    // The STRIP's sheet renames the SERVICE the page is scoped to. Same shape as
    // the hero's rename one level down: same seed-from-stored-name rule, same
    // hand-it-back-by-clearing, different row.
    async function confirmServiceName() {
        setServiceNameSheetOpen(false);
        if (!targetService) return;
        const trimmed = serviceNameInput.trim();
        if (trimmed === (targetService.name ?? '')) return;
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
            // See confirmEditName — the reload is what corrects a failed write.
        } finally {
            reloadDevice();   // same reason as the hero's rename above
        }
    }

    // ---- Offline tier -------------------------------------------------------
    // How this device's offline (and recovery) events alert. Admin-only.

    async function setTier(tier) {
        if (!device || tier === resolveResponse(device)) return;
        const prev = resolveResponse(device);
        setDevice(p => p && { ...p, importance: tier });
        try {
            await send(COMMANDS.DEVICE_UPDATE, { device_cid: device.device_cid, importance: tier });
        } catch {
            setDevice(p => p && { ...p, importance: prev });
        }
    }

    // ---- Enabled ------------------------------------------------------------
    // Whether the DEVICE, or ONE SERVICE, is switched on for us — user intent,
    // distinct from `status` (what the device itself is doing), which none of
    // this touches.
    //
    // The same split routines and watches use, and for the same reason:
    // <EditorFooter> at the foot of the page owns the one-way Disable, the
    // banner at the top owns Enable, so exactly one control for each direction
    // is on screen at a time.
    //
    // ⚠ THE FOOTER IS NOT ALWAYS DEVICE-LEVEL. It was, and on a bridged child
    // that made it write the BRIDGE's flag — the node row is the bridge's,
    // shared with every sibling — while the card's slide had correctly written
    // the child's sole SERVICE flag. So the page showed that service's Enable
    // banner and a Disable button at once, and pressing it would have taken the
    // bridge and all its siblings out of service. `disableTarget` in helpers.js
    // answers WHICH record owns the flag, once, for this footer and that slide
    // both. What the button still is NOT is a per-service control on an ordinary
    // multi-service device: one button at the bottom of a page that can be
    // scoped to any of six services cannot say which of them it means.
    //
    // The two levels are INDEPENDENT (migration 2009), so they get one writer
    // each and neither writes the other's flag — re-enabling the device must
    // leave a separately-muted service exactly as the user left it.
    // Optimistic; the server's DEVICE_UPDATED broadcast re-patches other views.
    //
    // One writer per level rather than an enable/disable pair per level: both
    // directions are the same round-trip and only the value differs.

    async function setDeviceEnabled(on) {
        if (!device || isEnabled(device.enabled) === !!on) return;
        setDevice(p => p && { ...p, enabled: on ? 1 : 0 });
        try {
            await send(COMMANDS.DEVICE_TOGGLE,
                       { node_cid: device.node_cid, enabled: on ? 1 : 0 });
        } catch {
            setDevice(p => p && { ...p, enabled: on ? 0 : 1 });
        }
    }

    async function setServiceEnabled(endpoint_cid, on) {
        const patch = v => p => p && { ...p, services: p.services.map(x =>
            x.endpoint_cid === endpoint_cid ? { ...x, enabled: v } : x) };
        setDevice(patch(on ? 1 : 0));
        try {
            await send(COMMANDS.DEVICE_TOGGLE, { endpoint_cid, enabled: on ? 1 : 0 });
        } catch {
            setDevice(patch(on ? 0 : 1));
        }
    }

    // ---- State verification (per controllable service) ----------------------
    // Opt-in "Layer 3": after a command is accepted, also wait for the device's
    // state-change echo confirming it actually reached the commanded value (a
    // lock, above all). Off by default. Saved optimistically against local state.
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
        // Waiting (secs = null) until the device acks; the countdown starts on the
        // reply, so the number on screen matches the device actually blinking.
        setIdentifying(true);
        setIdentifySecs(null);
        try {
            const result = await send(COMMANDS.DEVICE_IDENTIFY, { device_cid: device.device_cid });
            setIdentifySecs(result.duration ?? 10);
            identifyRef.current = setInterval(() => {
                setIdentifySecs(prev => {
                    if (prev <= 1) { clearInterval(identifyRef.current); setIdentifying(false); return 0; }
                    return prev - 1;
                });
            }, 1000);
        } catch {
            setIdentifying(false);
            showToast?.(t('detail.identify_failed', { name: deviceLabel(device) }));
        }
    }

    // ---- Location picker ----------------------------------------------------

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

    async function handleReminderCancel(watch_cid, member_cid) {
        try {
            await send(COMMANDS.WATCH_REMINDER_CANCEL, { watch_cid, member_cid });
        } catch { }
    }

    async function handleReleaseHold(cluster_cid) {
        setManualHolds(prev => prev.filter(h => h.cluster_cid !== cluster_cid));
        try {
            await send(COMMANDS.OVERRIDE_HOLD_RELEASE, { cluster_cid });
        } catch { }
    }

    // "Combine them?" from the calc walk: a kit named after this device, of the
    // first TYPE these services make whole (shared/KitTypes.js — temperature +
    // humidity make an Air Quality Sensor), then its page. Its calculated
    // attributes come from the type.
    async function combineIntoKit(services) {
        const [Type_] = fittingTypes(await fetchKitTypes(send), services.map(s => s.headline_cluster_id));
        if (!Type_) { showToast?.(t('kit.combine_none')); return; }
        // One call, the kit and its members together: never a kit made and
        // then filled, which could stop part-way (Save_Rules_Design §4.1).
        const { kit } = await send(COMMANDS.KIT_CREATE, { name: stripAutoName(deviceLabel(device)),
                                                         endpoint_type_id: Type_.endpoint_type_id,
                                                         members: services.map(s => s.endpoint_cid) });
        onOpenKit?.({ device_cid: kit.kit_cid });
    }

    // ---- Derived state ------------------------------------------------------

    const locPath = device ? (locationPathFull(device.location_id, locations) || null) : null;

    // Timer derived values
    const targetService    = device ? (activeEp
        ? device.services?.find(s => s.endpoint_cid === activeEp)
        : device.services?.[0]) : null;
    const targetPrimaryAttr = pickPrimaryAttr(targetService?.primary_attrs);

    // May THIS service's image be overridden per instance?
    //
    // Not when a custom control renders the type. A control is chosen by
    // (protocol, endpoint_type_id) and paints its live values at coordinates
    // pinned to that type's artwork — Thermostat's setpoints sit at fixed points
    // of a 260x200 drawing. An instance override cannot change which control
    // runs, so picking a different picture here would leave the overlays over
    // artwork they do not fit, silently. The setting has no meaning it can keep,
    // so it is not offered. The TYPE's image stays editable in the Device
    // Catalog, where it is 1:1 with the control and applies everywhere at once.
    const canPickServiceImage = !!targetService && !controlFor(targetService);

    // What this page calls its subject: THE DEVICE, at every service count.
    //
    // ⚠ THE HERO NEVER CHANGES WHEN YOU SWITCH SERVICES. It used to: a page
    // scoped to one service of a multi-service device showed that SERVICE's
    // name, so tabbing along the strip retitled the page under the reader. The
    // page is the device's — its location, its When Offline, its badges, its
    // Device Settings are all node-level and none of them re-scope — and the
    // strip at the bottom is what says which service the scoped sections are
    // showing. One subject, named once, in the place that does not move.
    const displayLabel = device ? deviceLabel(device) : '';

    // Telemetry attributes across all services → "Sensor History" charts.
    // Service page: a tap on a specific service (ep_filter) scopes this page to
    // that one endpoint — siblings fall away and it reads as a single service.
    // Used by telemetry, behaviors, and serviceRows below.
    const serviceScoped = !!activeEp && !device?.is_group
        && (device?.services || []).some(s => s.endpoint_cid === activeEp);
    const scopedServices = (device?.services || [])
        .filter(s => !serviceScoped || s.endpoint_cid === activeEp);

    // The speakers shown here that play the sound library get a Sounds link
    // under Behaviors. With exactly one, the Sounds page's ▶ plays on it;
    // with several (an unscoped page) it plays on the default speaker.
    const soundSpeakers = (device?.is_group ? [] : scopedServices).filter(s => s.plays_sound_library);

    const chartable = a => a.is_telemetry && a.cluster_cid && a.attribute_id != null;
    const toChart   = a => ({
        target_cid: `${a.cluster_cid}.${a.attribute_id}`,
        label:      telemetryChartLabel(a, t('detail.sensor_fallback')),
        type:       a.type ?? null,
    });

    // Sensor History is the selected service's own charts. The node's telemetry
    // (signal, battery) describes the UNIT, not the service, so it opens from
    // its badge in the hero — the reading and its history in one place.
    // A protocol that keeps either on a functional endpoint (YoLink) also ships
    // it in that service's primary_attrs, so the node's cids are dropped here.
    const unitChartsNow = unitCharts(device, t);
    const nodeChartCids = new Set([...unitChartsNow.signal, ...unitChartsNow.battery].map(a => a.target_cid));
    // Calculated readings belong to a SERVICE (or a kit) — the one this tab
    // shows. A reading on two services lives on a kit, never on the device.
    //
    // ★ READ FROM THE APP'S LIST, NOT THIS PAGE'S COPY. `device` here is fetched
    // once and patched only by this page's own saves and cluster changes; a
    // reading added or deleted from its card, and every CALC_CHANGED value,
    // reaches the App list (DEVICE_LIST_CHANGED refetch, applyCalcValueToDevices)
    // and never this copy — a deleted reading stayed listed until a reload.
    //
    // Their charts join the service's own, with the backfilled span marked
    // approximate (Calc._backfill).
    const liveDevice   = (devices || []).find(d => d.device_cid === device?.device_cid) ?? device;
    const liveService  = liveDevice?.services?.find(s => s.endpoint_cid === targetService?.endpoint_cid) ?? null;
    const calcReadings = liveService?.calc_readings ?? [];
    // Every reading on the page that can wear a Range — the scoped service's
    // (or every service's) readings, then the service's calculated ones. From the
    // live list too: BAND_CHANGED patches it, never this page's copy.
    const rangeReadings = [
        ...(liveDevice?.services || [])
            .filter(s => !serviceScoped || s.endpoint_cid === activeEp)
            .flatMap(s => (s.primary_attrs || []).filter(a => a.is_telemetry && !a.is_utility)),
        ...calcReadings,
    ];
    const calcCharts = calcChartAttrs(calcReadings, t, settings);
    const telemetryAttrs = withRanges([
        ...scopedServices
            .flatMap(s => (s.primary_attrs || []).filter(chartable).map(toChart))
            .filter(a => !nodeChartCids.has(a.target_cid)),
        ...calcCharts,
    ], rangeReadings, ranges);
    // The timer sends On, then Off: only a toggle that can go both ways — the
    // one the power button is drawn from — can carry one.
    const onOffTimerAttr    = pickToggleAttr(targetService?.primary_attrs);
    const timerDeviceIsOn  = onOffTimerAttr?.is_active === true;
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

    // Watch reminders and manual (toggle) holds for THIS device — the same rows
    // the home Active Timers card builds, filtered to this device by cid
    // prefix. member_cid / cluster_cid sit under the endpoint, so the shared
    // devicePrefix (node- or endpoint-scoped) matches them directly.
    const deviceReminders = devicePrefix
        ? buildReminders(watches, routines).filter(h => h.member_cid?.startsWith(devicePrefix))
        : [];
    const deviceManualHolds = devicePrefix
        ? manualHolds.filter(mh => mh.cluster_cid?.startsWith(devicePrefix))
        : [];

    // Group-of-services derived values (is_group only). A kit is the other
    // synthetic container: no node behind it, so it deletes through its own
    // command — and neither has an enabled flag of its own to switch, which
    // `disableTarget` below is what now knows.
    const isGroup          = device?.is_group === true;
    // The kit the selected service belongs to — its tab is then only a pointer
    // there (§11). Never on a kit's own page or a group's.
    const inKit = !isGroup && !device?.is_kit && liveService?.kit_cid
        ? { kit_cid: liveService.kit_cid, kit_name: liveService.kit_name } : null;

    // ── Record-lifecycle footer (Delete / Disable) ───────────────────────────
    // A real device only: groups and kits open pageContainerDetail, which has
    // its own Delete. Delete is withheld by the SAME rule the devices list uses
    // for its slide gesture (removeBlockReason: a bridged child has no pairing
    // of its own; a vendor-paired device is the server probe's question) —
    // one rule, read in two places, rather than a second opinion here.
    const canDelete  = !!device && !removeBlockReason(device) && canRun(user, COMMANDS.NODE_REMOVE);
    // All typed services on this real device — the sibling tab strip that
    // replaces the retired device page's service list. Switching among them is an
    // in-page scope swap (setActiveEp), so the strip is only worth showing when
    // there's more than one service to switch between.
    const serviceTabs = !isGroup
        ? (device?.services || []).filter(s => s.endpoint_type_name)
        : [];
    // Which record the footer's Disable writes — see the note above
    // setDeviceEnabled. The sole service is counted off the same typed list the
    // tab strip and the card use, so a one-service device reads the same here
    // as it does there. Containers answer null (no collective flag at all).
    const disableTgt = disableTarget(device, serviceTabs.length === 1 ? serviceTabs[0] : null);
    const canDisable = !!disableTgt && disableTgt.enabled
                       && canRun(user, COMMANDS.DEVICE_TOGGLE);
    // A bridged child's node flag is the BRIDGE's, so its own page must neither
    // write it nor offer to: the banner says which record is switched off and
    // sends the user to the bridge, where that flag lives with its own card.
    const isBridgeChild = !!device?.bridge_cid && !device?.is_bridge;
    const hasIdentify      = !!device?.can_identify;
    // The device's Thread network, when it is not the one this server chose —
    // unless somebody acknowledged it there on Home (mesh_network.acked): then
    // the badge's "!" is the only reminder, and Move is on the Thread card.
    const elsewhere = device?.mesh_network?.selected === false && !device.mesh_network.acked
        ? device.mesh_network : null;
    // The same fact before any acknowledgement: the Thread badge's "!" and the
    // sheet it opens, which offer the move whether or not Home was told OK.
    const onOtherNetwork = device?.mesh_network?.selected === false ? device.mesh_network : null;

    const serviceRows = (device?.services || [])
        .filter(svc => svc.endpoint_type_name)
        .filter(svc => !serviceScoped || svc.endpoint_cid === activeEp)
        .map(svc => {
            const primaryAttr = pickPrimaryAttr(svc.primary_attrs);
            const onOffAttr  = pickToggleAttr(svc.primary_attrs);
            const levelAttr  = pickLevelAttr(svc.primary_attrs);
            const stateAttr  = pickStateCommandAttr(svc.primary_attrs);
            const modeAttr   = pickModeAttr(svc.primary_attrs);
            const color      = pickColorControl(svc.primary_attrs);
            return { svc, primaryAttr, onOffAttr, levelAttr, stateAttr, modeAttr, color };
        });

    // The first service with a toggle — drives the action-row button.
    const toggleSvc = serviceRows.find(r => serviceToggle(r.svc))?.svc ?? null;

    // Events are already scoped by the server (per active tab endpoint).


    // ---- Render -------------------------------------------------------------

    // Header names the page *type*; the specific name lives in the body hero.
    // One type for every real device now — the hero is the device whether the
    // scoped sections below are showing one of six services or its only one.
    const headerType = isGroup ? t('detail.type_group') : t('detail.type_device');

    // The page carries the same tint its card does, so opening a device doesn't
    // lose the signal that something is wrong with it.
    const { level: sevLevel } = forDevice(device);

    return (
        // A chip on this page opens its Range to look at (sheetRange.jsx).
        <RangeViewProvider ranges={ranges} services={liveDevice?.services}>
        <div
            className="drawer-container--fullscreen"
            data-severity={sevLevel || undefined}
        >
            {/* ★ NO STAR IN THIS HEADER. It carried the DEVICE favorite, twinned
                with the SERVICE star in the action row below — two identical
                glyphs on one page answering two different questions, which no
                amount of placement or labelling fixes. Device-level favorites
                are retired (migration 2081); the service star below is the only
                one this page has. A group or kit keeps its container star, but
                that lives on pageContainerDetail, not here. */}
            {/* The Device Settings button (the sliders glyph) holds the
                DEVICE's own settings. Everything below the service tabs is about
                one service, so a node-level setting has no row there — and a
                line of its own under Location would cost a whole row for one
                setting. Groups have no node to configure.
                ★ It is FILLED with the device's "If this goes offline" level
                (user, 2026-12-14): the colour the card's edge takes when the
                device drops off, so the level shows without opening the sheet.
                Ignore leaves it unfilled, as an Ignore card's edge is. Its
                tooltip says the level in words; colour never stands alone. */}
            <Header
                title={headerType}
                onClose={onClose}
                actions={device && !isGroup && canRun(user, COMMANDS.DEVICE_UPDATE) && (
                    <button className="btn btn-icon" onClick={() => setDeviceSheetOpen(true)}
                            data-severity={levelOfResponse(resolveResponse(device)) || undefined}
                            title={t('detail.device_settings_level', {
                                level: t(importanceLevel(resolveResponse(device)).labelKey) })}>
                        <SettingsIcon />
                    </button>
                )}
            />

            {loading && <p className="status-loading">{t('common.loading')}</p>}
            {error   && <p className="status-error">Failed to load: {error}</p>}

            {device && !loading && <>

                <PageHero
                    label={displayLabel}
                    titleIcon={<DeviceKindIcon device={device} />}
                    editable={!!device && canRun(user, COMMANDS.DEVICE_UPDATE)}
                    // A device names itself from its hardware identity now, so it
                    // carries the same Auto toggle its services do. A group has no
                    // hardware to be named after and stays hand-named.
                    autoName={!isGroup}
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
                            meshNetwork={device.mesh_network}
                            wifiRssi={device.wifi_rssi}
                            radio={device.signal_radio}
                            meshRssi={device.mesh_rssi}
                            onWifiClick={hasSignalHistory(device, t) ? () => setWifiSheetOpen(true) : null}
                            battery={device.battery}
                            onBatteryClick={hasBatteryHistory(device, t) ? () => setBatterySheetOpen(true) : null}
                            onThreadClick={() => setThreadSheetOpen(true)}
                            online={online}
                        />
                    )}
                />

                {/* Out of service — one banner PER LEVEL, stacked, device first.
                    (Migration 2009; the routine/watch/alert pattern.)

                    Two banners rather than one message covering both, because a
                    banner owns its own Enable button and a single button over a
                    compound state cannot say WHICH thing it puts back. Stacking
                    them also means "both" needs no third string: the user sees
                    the two facts and the two controls that answer them.

                    Device first because it is the wider fact — it would still
                    gag this service after the service itself was re-enabled.

                    ★ This is the gate, rendered. The gate suppresses when the
                    service is out of service OR its node is (DeviceService
                    .isMuted); these are that same OR, decomposed into its two
                    operands, which is why they can never disagree with it.
                    Groups have no node and no service settings — nothing to
                    show, and nothing that could be out of service. */}
                {!isGroup && (<>
                    {/* Above the disabled banner on purpose: "this device is
                        defunct" outranks "this device is switched off" — the
                        second is a state the user chose, the first is one they
                        need to know about before they act on anything here. */}
                    <RepairSection
                        node_cid={device.node_cid}
                        send={send}
                        connected={connected}
                        showToast={showToast}
                        onDone={onClose}
                    />
                    <DisabledBanner
                        disabled={!isEnabled(device.enabled)}
                        message={t(isBridgeChild ? 'disabled.bridge' : 'disabled.device')}
                        onEnable={!isBridgeChild && canRun(user, COMMANDS.DEVICE_TOGGLE)
                            ? () => setDeviceEnabled(true) : null}
                    />
                    {scopedServices.filter(s => !isEnabled(s.enabled)).map(s => (
                        <DisabledBanner
                            key={`off-${s.endpoint_cid}`}
                            disabled
                            // ALWAYS NAMED. It used to go unnamed on a scoped
                            // page, on the grounds that the service's name was
                            // already the page title — which stopped being true
                            // when the hero became the device. Unnamed, it now
                            // reads as "this device is out of service" on a
                            // device with five other services that are fine.
                            message={t('disabled.service_named', { name: serviceLabel(s) })}
                            onEnable={canRun(user, COMMANDS.DEVICE_TOGGLE)
                                ? () => setServiceEnabled(s.endpoint_cid, true) : null}
                        />
                    ))}

                    {/* On a Thread network other than the one this server chose:
                        a device moved here from another server without a reset
                        stays on that server's network — it works through that
                        border router, and dies with it. A fact to act on, so the
                        same strip as a re-pair, with the move in it. The badge's
                        "!" says the same thing; this is where it is acted on. */}
                    {elsewhere && (
                        <div className="notice-strip">
                            <span className="grow">{t('thread.network_elsewhere', { network: elsewhere.name })}</span>
                            {elsewhere.target && canRun(user, COMMANDS.NODE_MOVE_NETWORK) && (
                                <MoveNetworkButton send={send} node_cid={device.node_cid} name={deviceLabel(device)}
                                                   target={elsewhere.target}
                                                   moving={elsewhere.moving} showToast={showToast}
                                                   onMoved={reloadDevice} />
                            )}
                        </div>
                    )}
                </>)}

                {/* Device-level rows (location + When Offline). These are
                    node-level and shared across a device's services, so this page
                    carries them whichever service it was scoped to. Groups have no
                    underlying node, so skip.
                    (Identity badges now sit in the hero name row via DeviceBadges.) */}
                {!isGroup && (<>
                {/* Reassigning the location sends DEVICE_UPDATE, so the row is
                    only tappable when policy allows it; the location text (and
                    the identify button, which is device.control) stay for all. */}
                <div
                    className={styles.locationRow}
                    style={{ cursor: canRun(user, COMMANDS.DEVICE_UPDATE) ? 'pointer' : 'default' }}
                    onClick={canRun(user, COMMANDS.DEVICE_UPDATE) ? Location_.open : undefined}
                >
                    {/* Identify needs the device on the air, so offline the button
                        renders disabled rather than silently doing nothing. The row
                        itself stays tappable — reassigning a location is a local
                        record change and works offline.
                        The pin is AMBER only when tapping it will locate the device;
                        a device with no Identify, or one that is offline, gets a
                        muted pin. The colour rides a tone because a tone on the glyph
                        beats the disabled button's own dimming. */}
                    {hasIdentify ? (
                        <button
                            className="btn btn-icon"
                            disabled={!online}
                            title={!identifying ? t('detail.identify')
                                : identifySecs == null ? t('detail.identify_waiting')
                                : t('detail.identifying', { secs: identifySecs })}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={e => { e.stopPropagation(); handleIdentify(); }}
                        >
                            <LocationIcon tone={identifying ? 'accent' : online ? 'accent-amber' : 'muted'} />
                        </button>
                    ) : (
                        <LocationIcon className="btn btn-icon" tone="muted" />
                    )}
                    <div className="row grow gap-lg">
                        <span className="font-lg dim">{locPath || t('detail.not_assigned')}</span>
                    </div>
                    {identifying && (
                        <span className="font-sm text-accent">
                            {identifySecs == null ? t('detail.identify_waiting') : `${identifySecs}s`}
                        </span>
                    )}
                </div>

                <SignalSheet open={wifiSheetOpen} onClose={() => setWifiSheetOpen(false)}
                             units={device ? [device] : []} send={send} />
                <BatterySheet open={batterySheetOpen} onClose={() => setBatterySheetOpen(false)}
                              units={device ? [device] : []} send={send} />

                {/* The Thread badge's "!": which network it is on, and the move.
                    The sheet is the question (its title asks it), so the button
                    does not ask again. */}
                <Sheet open={threadSheetOpen && !!onOtherNetwork}
                       title={onOtherNetwork ? t('thread.move_title', { name: deviceLabel(device), network: onOtherNetwork.target }) : ''}
                       onClose={() => setThreadSheetOpen(false)}>
                    {onOtherNetwork && (
                        <div className="col gap-md pt-sm px-lg pb-md">
                            <p className="font-md my-0">{t('thread.network_elsewhere', { network: onOtherNetwork.name })}</p>
                            <p className="font-md dim my-0">{t('thread.move_body')}</p>
                            {onOtherNetwork.target && canRun(user, COMMANDS.NODE_MOVE_NETWORK) && (
                                <div className="row">
                                    <MoveNetworkButton send={send} node_cid={device.node_cid} name={deviceLabel(device)}
                                                       target={onOtherNetwork.target} moving={onOtherNetwork.moving}
                                                       confirm={false} showToast={showToast}
                                                       onMoved={() => { setThreadSheetOpen(false); reloadDevice(); }} />
                                </div>
                            )}
                        </div>
                    )}
                </Sheet>

                {/* Device Settings — the header's Device Settings button: the device's own
                    settings, and sharing it with another app. */}
                <Sheet
                    open={deviceSheetOpen}
                    title={t('detail.device_settings')}
                    options={[{
                        value:  'offline',
                        // The chip is the colour the button wears, beside the
                        // words for it — the key to that colour.
                        icon:   <OfflineChip response={resolveResponse(device)} />,
                        label:  t('detail.when_offline'),
                        detail: t(importanceLevel(resolveResponse(device)).labelKey),
                    }, ...(device.can_share && canRun(user, COMMANDS.NODE_SHARE) ? [{
                        value: 'share',
                        action: true,
                        label: t('detail.share'),
                        detail: t('detail.share_hint'),
                    }] : [])]}
                    onSelect={v => {
                        if (v === 'offline') setOfflineSheetOpen(true);
                        if (v === 'share')   setShareSheetOpen(true);
                    }}
                    onClose={() => setDeviceSheetOpen(false)}
                />
                <ShareDeviceSheet open={shareSheetOpen} onClose={() => setShareSheetOpen(false)}
                                  send={send} node_cid={device.node_cid} name={deviceLabel(device)}
                                  showToast={showToast} />

                {Location_.sheet}
                <Sheet
                    open={offlineSheetOpen}
                    title={t('detail.when_offline')}
                    options={IMPORTANCE_LEVELS.map(tr => {
                        // Notify me and Wake me each run a specific, editable
                        // ROUTINE, and the words alone do not say which — so the
                        // description names it. Read from the live routine list
                        // rather than written into the string, because the name
                        // is the user's to change; if they rename "Device
                        // Offline", this follows.
                        //
                        // ⚠ SAME KEYS, DIFFERENT TABLE (migration 2036).
                        // OFFLINE_ALERT_KEY's values moved from alert_.system_key
                        // to routine.system_key unchanged, so only the list being
                        // searched changes here. That is also why fireOffline
                        // needed no edit at all.
                        const alert_key  = OFFLINE_ALERT_KEY[tr.key];
                        const alert_name = alert_key
                            ? routines?.find(r => r.system_key === alert_key)?.name
                            : null;
                        return {
                            value:  tr.key,
                            icon:   <OfflineChip response={tr.key} />,
                            label:  t(tr.labelKey),
                            detail: alert_name
                                ? t('response.fires_alert', { alert: alert_name })
                                : t(tr.descKey),
                        };
                    })}
                    value={resolveResponse(device)}
                    onSelect={setTier}
                    onClose={() => setOfflineSheetOpen(false)}
                />
                </>)}

                {/* Developer — quick links to the matching Device Catalog type,
                    plus the raw Device Properties and Control pages. Requires the
                    dev-tools capability AND the personal Developer Mode toggle; not
                    shown for groups (no underlying node). Above the service strip,
                    outside the card column, so it carries the column's padding. */}
                {!isGroup && userCan(user, CAP.DEV_TOOLS) && settings?.developer_mode === 1 && (
                    <div className="p-md">
                        <CollapseCard
                            title={t('detail.developer')}
                            titleIcon={<DeveloperIcon />}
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
                            <div className="drawer-item drawer-item--spread" onClick={onOpenDeviceProperties}>
                                <span>{t('deviceprops.title')}</span>
                                <ForwardIcon />
                            </div>
                            <div className="drawer-divider" />
                            <div className="drawer-item drawer-item--spread" onClick={onOpenDeviceControl}>
                                <span>{t('devicecontrol.title')}</span>
                                <ForwardIcon />
                            </div>
                        </CollapseCard>
                    </div>
                )}

                {/* Service strip — WHICH SERVICE everything below it is
                    showing, and the only place a service is named.
                    A label, a horizontal highlight-the-current tab bar that
                    re-scopes the page in place (setActiveEp) rather than pushing
                    a page (so touring services never grows the nav stack), and a
                    rename button.

                    ★ ABOVE THE HERO. Everything below this line is the selected
                    service; everything above it (name, badges, location) is the
                    device. The strip used to sit under the action row, so it
                    picked a service from BELOW the controls it re-scoped.

                    ★ ALWAYS RENDERED, one service or six. It used to appear only
                    at two or more, which made a device's one service the one
                    thing on this page with nowhere to be seen or named — the
                    hero was the device, and the service it was scoped to went
                    unmentioned. The label is all that changes: "Service:" for
                    one, "Services:" when there are others to switch between.

                    ⚠ THE KEY IS STILL detail.siblings_label. "Siblings" was the
                    word on screen and it was the wrong register — the user has
                    services, the code has siblings, exactly the split the
                    Naming Conventions table draws for Node/Device. The key,
                    .siblingRow and serviceTabs are developer-facing and stay;
                    only the sentence the user reads changed.

                    The rename button sits OUTSIDE .siblingTabs deliberately —
                    that div is the horizontal scroller, and anything inside it
                    scrolls out of reach. It always acts on the ACTIVE tab, and
                    the sheet it opens is titled with that service's name, since
                    a button pinned at the right edge is otherwise ambiguous
                    about which of six tabs it edits. */}
                {serviceTabs.length > 0 && (
                    <div className={styles.siblingRow}>
                        <span className={styles.siblingLabel}>
                            {t(serviceTabs.length > 1 ? 'detail.siblings_label' : 'detail.service_label')}
                        </span>
                        <div className={styles.siblingTabs} role="tablist">
                            {serviceTabs.map(svc => (
                                <button
                                    key={svc.endpoint_cid}
                                    role="tab"
                                    aria-selected={svc.endpoint_cid === activeEp}
                                    className={`tab ${svc.endpoint_cid === activeEp ? 'tab-active' : ''}`}
                                    onClick={() => setActiveEp(svc.endpoint_cid)}
                                >
                                    <span className="tab-name">{serviceLabel(svc)}</span>
                                </button>
                            ))}
                        </div>
                        {targetService && canRun(user, COMMANDS.ENDPOINT_RENAME) && (
                            <button
                                className="btn btn-icon shrink-0"
                                title={t('detail.rename_service')}
                                aria-label={t('detail.rename_service')}
                                onClick={openServiceNameSheet}
                            >
                                <EditIcon />
                            </button>
                        )}
                    </div>
                )}

                {/* ★★ A SERVICE IN A KIT HAS NO PAGE OF ITS OWN BELOW THE STRIP
                    (design/Kit_Types_Design.md §11). The kit is used like any
                    device, so this tab only says which kit and goes there.
                    Above the strip is the hardware's and stays; so does the
                    strip's rename (the kit names a shared reading by it).
                    ⚠ STANDING RULE: a new per-service section added below must
                    also appear per member on the kit's pages — walked from
                    kitMembers (utils/kitTypes.js) on the kit page's cards or on the
                    kit's Behaviors page — or it is unreachable for every
                    service in a kit. */}
                {inKit ? (
                    <div className="row gap-sm pointer font-md px-md py-md"
                         onClick={onOpenKit ? () => onOpenKit({ device_cid: inKit.kit_cid }) : undefined}>
                        <KitIcon size={ICON_SIZE_SM} />
                        <span>{t('detail.part_of_kit', { name: inKit.kit_name ?? '' })}</span>
                        {onOpenKit && <ForwardIcon />}
                    </div>
                ) : (<>
                    {/* Hero — the single scoped service. */}
                    {serviceRows.length > 0 && (
                        <div className={styles.servicesSection}>
                            {serviceRows.slice(0, 1).map(({ svc, primaryAttr, onOffAttr, levelAttr, stateAttr, modeAttr, color }) => {
                                // ★ TWO SLOTS, COMPOSED — NOT A BRANCH.
                                // The registry answers ONE question: what this service
                                // LOOKS like. Which controls it gets is a different
                                // question, answered by what its attributes can do.
                                // This used to be an early return, so registering an
                                // artwork COST the service its badges, its state
                                // command and its level slider — a color bulb could
                                // have a picture or a brightness slider, never both.
                                // A stitched kit makes the same point louder: it has
                                // no type id to register at all, and must still get
                                // every control its members earn.
                                const CustomControl = controlFor(svc);
                                // The headline attribute's OWN change time; falls back to
                                // the device's first-seen ("Added …") when it has no
                                // recorded change — never a sibling attribute's time.
                                const lastChanged = serviceTimestampLabel(primaryAttr, svc.date_commissioned, settings, t);
                                // The service's chips — its placements, the one rule
                                // every surface asks (utils/placements.js). Read from the App's
                                // live list, which BAND_CHANGED, CALC_CHANGED and
                                // PLACEMENTS_CHANGED patch; this page's own copy hears
                                // none of them — so the picture reads it too, a
                                // custom control's included (the thermometer draws
                                // the chip under its own art).
                                const liveSvc = liveDevice?.services?.find(s => s.endpoint_cid === svc.endpoint_cid) ?? svc;
                                return (
                                    <div key={svc.endpoint_cid} className={styles.serviceColumn}>
                                        <ServiceArtwork online={online}>
                                            {CustomControl ? (
                                                /* Contained, so a throw in the hero
                                                   control costs the artwork and not
                                                   the whole page. */
                                                <FallbackBoundary
                                                    label={svc.endpoint_cid}
                                                    fallback={<EndpointIcon svc={liveSvc} online={online} iconHeight={150} />}>
                                                    <CustomControl
                                                        service={liveSvc}
                                                        online={online}
                                                        variant="detail"
                                                        send={send}
                                                    />
                                                </FallbackBoundary>
                                            ) : (
                                                <EndpointIcon
                                                    svc={liveSvc}
                                                    iconHeight={80}
                                                    online={online}
                                                />
                                            )}
                                        </ServiceArtwork>

                                        <ReadingTags items={placements(liveSvc, { pictureSlot: hasPictureSlot(liveSvc) }).chips} />

                                        {lastChanged && (
                                            <span className="font-md dim mt-sm">
                                                {lastChanged}
                                            </span>
                                        )}

                                        {/* Commanded-state control (lock/unlock), directly
                                            under the artwork it acts on. Services with an
                                            on/off toggle are excluded by the pick itself —
                                            the power button in the action row is theirs. */}
                                        {/* A two-state one (a lock) is the action row's toggle instead. */}
                                        {!isGroup && stateAttr && serviceToggle(svc)?.kind !== 'state'
                                            && canRun(user, COMMANDS.CLUSTER_TOGGLE) && (
                                            <StateCommandControl
                                                stateAttr={stateAttr}
                                                online={online}
                                                send={send}
                                            />
                                        )}

                                        {/* Access Codes — directly under the buttons
                                            it belongs with. A code is another way to
                                            work the same lock, so it reads as part of
                                            that control rather than as a card sitting
                                            below the containers.

                                            ★ EARNED BY CAPABILITY, NOT BY TYPE. There
                                            is no lock control in the registry and this
                                            needs none: the section asks the service
                                            for its code limits and renders nothing
                                            when the answer is none, exactly the way
                                            the state buttons above it come from
                                            derived state_commands rather than from
                                            anything knowing what a lock is. Keying it
                                            to Matter.10 instead would serve one type
                                            id on one protocol and cost the service its
                                            image picker (canPickServiceImage).

                                            mt-md (the section's own, so a service with
                                            no codes leaves no gap) rather than the
                                            column's own gap:
                                            .serviceColumn stacks at space-xs, which is
                                            right for a caption under a timestamp and
                                            far too tight between the buttons and a
                                            card. The mode picker and the sliders below
                                            take the same space-md for the same reason. */}
                                        {!isGroup && canRun(user, COMMANDS.CREDENTIAL_LIST) && (
                                            <AccessCodesSection
                                                cluster_cid={primaryAttr?.cluster_cid ?? null}
                                                send={send}
                                            />
                                        )}

                                        {/* The modes this service can be put into —
                                            off / heat / cool on a thermostat. Above
                                            the sliders on purpose: a setpoint is
                                            meaningless until the thing is running,
                                            so the mode is the first decision.
                                            Written, not commanded, which is the only
                                            thing separating it from the state
                                            buttons above. */}
                                        {!isGroup && modeAttr && canRun(user, COMMANDS.CLUSTER_SET_STATE) && (
                                            <div style={{ marginTop: 'var(--space-md)' }}>
                                                <ModePicker
                                                    modeAttr={modeAttr}
                                                    online={online}
                                                    send={send}
                                                />
                                            </div>
                                        )}


                                        {/* Brightness, then color — the stack of
                                            things this lamp can be TOLD, in the order
                                            a person reaches for them. Both sliders take
                                            their geometry from STACKED_SLIDER so they
                                            line up under the artwork.

                                            Its own container, and the margin is the
                                            point: .serviceColumn's gap is space-xs,
                                            which is right for a caption under a
                                            timestamp and far too tight between a
                                            reading and a control that acts on it.
                                            Separating them here rather than widening
                                            that gap leaves the badges and the
                                            timestamp sitting as closely as they
                                            should. */}
                                        {(levelAttr || (!isGroup && color && canRun(user, COMMANDS.CLUSTER_TOGGLE))) && (
                                            <div className="col items-center gap-md"
                                                 style={{ marginTop: 'var(--space-md)' }}>
                                                {levelAttr && (
                                                    <LevelSlider
                                                        levelAttr={levelAttr}
                                                        online={online && (onOffAttr ? onOffAttr.is_active === true : true)}
                                                        send={send}
                                                    />
                                                )}

                                                {/* Which of color's two parts appear is
                                                    the lamp's own answer
                                                    (ColorCapabilities), not its type's.
                                                    Gated on the same permission as every
                                                    other cluster command. */}
                                                {!isGroup && color && canRun(user, COMMANDS.CLUSTER_TOGGLE) && (
                                                    <ColorControl
                                                        color={color}
                                                        online={online && (onOffAttr ? onOffAttr.is_active === true : true)}
                                                        send={send}
                                                    />
                                                )}
                                            </div>
                                        )}

                                    </div>
                                );
                            })}
                        </div>
                    )}


                    {/* Action row: Favorite · Offline status (centered) · Timer · Power.
                        THE page's only star, keyed to the service the page is scoped
                        to. It had a twin in the page header holding the whole-device
                        favorite; that granularity is retired (migration 2081) and the
                        header star with it, so this one no longer excludes anything.

                        ★ margin-auto, not space-between. The row is flex-end so the
                        timer/power group stays right; pushing the star left with
                        `auto` keeps that true whether or not the star renders, where
                        space-between would drag the group across the row the moment
                        the star was absent. */}
                    {/* No padding-bottom: the bars stack below opens with its own
                        p-md, and the two stacked put a space-sm and a space-md
                        between this row and the service strip. One gap is the
                        stack's; this row only owns the one above it. */}
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', padding: 'var(--space-sm) var(--space-md) 0', flexShrink: 0 }}>
                        {!isGroup && targetService && onToggleFavorite && (
                            <span style={{ marginRight: 'auto' }}>
                                <FavoriteButton
                                    cid={targetService.endpoint_cid}
                                    favorites={favorites}
                                    onToggle={cid => onToggleFavorite(cid)}
                                />
                            </span>
                        )}
                        {!online && (
                            <div style={{ position: 'absolute', left: '50%', transform: 'translateX(-50%)', whiteSpace: 'nowrap' }}>
                                <OfflineLabel since={device?.offline_since} why={offlineWhy(device)} />
                            </div>
                        )}
                        <div className="row gap-md">
                            {/* Timer — opens the timer sheet; accent + countdown when one is set.
                                A timer fires a command at the device, so offline it can't
                                do its job and the button is disabled. An already-running
                                timer stays cancellable from the Active Timers card below. */}
                            {!isGroup && targetClusterCid && canRun(user, COMMANDS.TIMER_SET) && (
                                <button
                                    className="btn btn-icon"
                                    disabled={!online}
                                    title={t('detail.timer')}
                                    onClick={() => { setTimerError(null); setTimerPanelOpen(true); }}
                                >
                                    {/* The accent is a TONE, not a color on the button: .icon
                                        resolves its own color from --icon-color, so a parent
                                        `color` never reaches the glyph — which is why a running
                                        timer used to look exactly like an idle one. */}
                                    <TimerIcon tone={adhocTimer ? 'accent' : undefined} />
                                </button>
                            )}
                            {/* The service's one toggle — on/off, lock/unlock, an
                                opener's press — held to fire (ToggleButton). */}
                            {!isGroup && toggleSvc && (
                                <ToggleButton svc={toggleSvc} send={send} online={online} />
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
                        >
                            {adhocTimer ? (
                                <div className="drawer-item drawer-item--spread">
                                    <div>
                                        <div className="font-md">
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
                                        <div className="font-md row dim">
                                            <span>{t('detail.countdown')}: {formatCountdown(adhocTimer.fire_at, t)}</span>
                                            <button
                                                className="btn btn-secondary font-sm py-xs px-sm"
                                                onClick={() => handleCancelTimer(adhocTimer.timer_cid)}
                                            >
                                                {t('common.cancel')}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div className="col gap-md pt-sm px-lg pb-md">

                                    <div className="font-md row wrap gap-sm">
                                        {t('detail.timer_turn')}
                                        <button
                                            type="button"
                                            onClick={() => setTimerActionSheetOpen(true)}
                                            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'var(--accent)', fontWeight: 'var(--font-weight-bold)', display: 'inline-flex', alignItems: 'center', gap: 'var(--space-xs)' }}
                                        >
                                            {timerAction === 'on' ? t('detail.timer_on') : t('detail.timer_off')}
                                            <span style={{ color: 'var(--text-muted)', fontSize: '1.2em', lineHeight: 1 }}>▾</span>
                                        </button>
                                        {t('detail.timer_in')}
                                    </div>

                                    <Sheet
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
                                        <div className="row">
                                            <input
                                                className="input flex-1"
                                                type="time"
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

                </>)}

                {/* Bars stack — Watches, Events */}
                <div className="col gap-md p-md">

                {/* The rest of the service's sections — none for a kit member
                    (the pointer above stands in for them). */}
                {!inKit && (<>

                    {/* Behaviors — the FIRST card of the stack, the order a
                        group's and a kit's page use (user decision, 2026-11-12).
                        Real devices use the per-service launcher: the
                        device is a container, the service is the atomic subject, so
                        each service taps through to its own two lenses (decision
                        #10/#11). Groups keep the original single Watches section —
                        their sources are group-shaped, not per-endpoint. A memberless
                        group has no anchor endpoint, so skip it then. */}
                    {!isGroup && canRun(user, COMMANDS.ROUTINE_GET_INVOKERS) && (
                        <BehaviorsSection
                            device={device}
                            send={send}
                            active={active}
                            watches={watches}
                            routines={routines}
                            groups={groups}
                            modes={modes}
                            ep_filter={serviceScoped ? activeEp : null}
                            onOpenServiceBehaviors={svc => onOpenServiceBehaviors?.(node_cid, svc)}
                        />
                    )}

                    {soundSpeakers.length > 0 && pageAllowed(user, { page: 'sounds' }) && (
                        <div className="card">
                            <div className="row pointer"
                                 onClick={() => onOpenSounds?.(soundSpeakers.length === 1 ? soundSpeakers[0].on_off_cluster_cid : null)}>
                                <span className="font-lg dim grow">{t('sounds.title')}</span>
                                <ChevyRightIcon />
                            </div>
                        </div>
                    )}

                    {/* Active Timers — same card as the home page, filtered to this
                        device: adhoc/override timers, hold-watch countdowns, and
                        manual holds. Navigation is disabled (devices=[]) since we're
                        already on this device. */}
                    {(deviceTimers.length > 0 || deviceReminders.length > 0 || deviceManualHolds.length > 0) && (
                        <ActiveTimerCard
                            timers={deviceTimers}
                            reminders={deviceReminders}
                            manualHolds={deviceManualHolds}
                            devices={[]}
                            groups={groups}
                            onCancel={handleCancelTimer}
                            onCancelReminder={handleReminderCancel}
                            onReleaseHold={handleReleaseHold}
                            onNavigate={() => {}}
                        />
                    )}

                    {/* The service's name, in the one control that draws an
                        auto-namable field. Reused, not redrawn: the Auto toggle, the
                        read-only-while-auto rule and the "the server owns this"
                        placeholder are one behaviour, and the watch and routine
                        editors already use this exact control for their own names.

                        A sheet is what hosts it because the strip is a horizontal
                        scroller — a text field inside one is a bad place to type —
                        and because closing the sheet UNMOUNTS its children, which is
                        what keeps useAutoName's "the user took this field back"
                        claim from surviving a cancelled edit. */}
                    <Sheet
                        open={serviceNameSheetOpen}
                        title={targetService ? serviceLabel(targetService) : t('detail.rename_service')}
                        // ✕ and a tap outside discard — a name field that saved on
                        // backdrop-tap would commit an edit the user was backing
                        // out of. Save keeps it.
                        onClose={() => setServiceNameSheetOpen(false)}
                        showCancel={false}
                        headerActions={<>
                            <button className="btn btn-icon" title={t('common.cancel')} onClick={() => setServiceNameSheetOpen(false)}><CancelIcon /></button>
                            <button className="btn btn-icon" title={t('common.save')} onClick={confirmServiceName}><SaveIcon /></button>
                        </>}
                    >
                        <div className="col gap-md pt-sm px-lg pb-md">
                            <AutoField
                                label={t('common.name')}
                                value={serviceNameInput}
                                onChange={setServiceNameInput}
                                placeholder={t('common.name_placeholder')}
                                autoPlaceholder={t('common.name_auto_placeholder')}
                            />
                        </div>
                    </Sheet>

                    {/* Sensor history — telemetry charts for numeric sensor attrs */}
                    <TelemetrySection attrs={telemetryAttrs} send={send} />

                    {/* Event Log — the page is scoped to one service (ep_filter), so
                        the list covers that single endpoint and rows carry no
                        service name. Hides itself entirely when there is nothing to
                        show. */}
                    <EventLogSection
                        send={send}
                        cids={[
                            ...(scopedServices || []).map(s => s.endpoint_cid).filter(Boolean),
                            // A calculated reading's band changes are logged against
                            // its own cid, which no endpoint prefix reaches.
                            ...calcReadings.map(c => c.calc_cid),
                        ]}
                        resetKey={activeEp ?? device_cid ?? node_cid ?? null}
                    />

                    {/* Service Settings — what we verify after commanding this service,
                        what it looks like, and its readings. Verification and the
                        image are DEVICE_UPDATE's; the Readings row shows to everyone
                        (the sheet is read-only without device.manage), so a viewer
                        can still see which Range grades a reading. The offline tier
                        is the NODE's, so it lives under the header's Device Settings button; User Override
                        and Safety Interlocks are cards on the service's behaviors
                        page. Not shown for groups, nor when no row applies. */}
                    {!isGroup && (() => {
                        const canEdit = canRun(user, COMMANDS.DEVICE_UPDATE);
                        // Which services may verify a command: canVerifyState.
                        const verifiableSvcs = canEdit ? serviceRows.map(r => r.svc).filter(canVerifyState) : [];
                        const showImage   = canEdit && canPickServiceImage;
                        const hasReadings = !!liveService
                            && placements(liveService, { pictureSlot: hasPictureSlot(liveService) }).items.length > 0;
                        if (verifiableSvcs.length === 0 && !showImage && !hasReadings) return null;
                        return (
                            <>
                            <CollapseCard
                                title={t('detail.settings')}
                                titleIcon={<SettingsIcon />}
                                expanded={deviceSettingsOpen}
                                onToggle={() => setDeviceSettingsOpen(o => !o)}
                                help={
                                    <HelpButton title={t('help.settings.title')}>
                                        <HelpBody lead={t('help.settings.lead')}>
                                            <HelpItem term={t('detail.state_verification')} desc={t('help.settings.verification')} />
                                            <HelpItem term={t('detail.service_image')}      desc={t('help.settings.image')} />
                                            <HelpItem term={t('readings.title')}            desc={t('help.settings.readings')} />
                                        </HelpBody>
                                    </HelpButton>
                                }
                            >
                                {/* State verification — opt-in per commandable
                                    service (locks, above all). One part, shared
                                    with a kit's settings for its members. */}
                                <VerificationRows services={verifiableSvcs} onChange={setStateVerification} />

                                {/* ("If this goes offline" is node-level, so it left
                                    this card for the header's Device Settings.) */}

                                {/* Service image — per-service override of the service's icon.
                                    Only shown when viewing a single service (scoped by
                                    ep_filter), and never for a type a custom control
                                    renders — see canPickServiceImage. */}
                                {showImage && (
                                    <>
                                    {verifiableSvcs.length > 0 && <div className="drawer-divider" />}
                                    <div
                                        className="drawer-item drawer-item--spread"
                                        onClick={() => setImageSheetOpen(true)}
                                    >
                                        <span className="dim">{t('detail.service_image')}</span>
                                        <span className="row">
                                            <span className="font-md">{targetService.service_image ? targetService.service_image : t('detail.service_image_default')}</span>
                                            <ForwardIcon />
                                        </span>
                                    </div>
                                    </>
                                )}

                                {/* Readings — where each shows, its Range, calculated
                                    readings: the Readings sheet. */}
                                {hasReadings && (
                                    <>
                                    {(verifiableSvcs.length > 0 || showImage) && <div className="drawer-divider" />}
                                    <ReadingsRow svc={liveService} pictureSlot={hasPictureSlot(liveService)}
                                                 onOpen={() => setReadingsOpen(true)} />
                                    </>
                                )}

                                {/* (The brightness time-curve stays on the Behaviors
                                    page: it DRIVES the service on a clock, which makes
                                    it one of the things listed there, not a rule about
                                    them.) */}
                            </CollapseCard>

                            <ServiceImagePicker
                                open={imageSheetOpen && canPickServiceImage}
                                currentImage={targetService?.service_image ?? null}
                                defaultImage={targetService?.service_image_default ?? null}
                                defaultLabel={t('detail.service_image_default')}
                                onSelect={setServiceImage}
                                onClose={() => setImageSheetOpen(false)}
                            />
                            </>
                        );
                    })()}

                    {/* The Readings sheet: where each reading shows, its Range,
                        and calculated readings — dew point and the like, computed
                        from the readings THIS service sends. Not for groups: a
                        group has no readings of its own. */}
                    {!isGroup && liveService && (
                        <ReadingsSheet
                            open={readingsOpen} onClose={() => setReadingsOpen(false)}
                            svc={liveService} pictureSlot={hasPictureSlot(liveService)}
                            ranges={ranges} send={send} showToast={showToast} onOpenRangeEdit={onOpenRangeEdit}
                            onOpenGroup={onOpenGroup}
                            calc={device?.is_kit ? null : {
                                device:   { ...liveDevice, services: [liveService] },
                                siblings: liveService.kit_cid ? [] : (liveDevice?.services || [])
                                    .filter(s => s.endpoint_cid !== liveService.endpoint_cid && !s.kit_cid),
                                onCombine: combineIntoKit,
                            }} />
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
                </>)}
                {/* (Sibling services now live in the horizontal tab strip under the
                    hero — an in-page scope swap, no longer a push-navigation card.) */}

                {/* Delete / Disable — the two actions that act on this DEVICE
                    rather than on anything it does, in the same footer, in the
                    same order, as the Routine, Watch, Curve and Schedule
                    editors. Rendered only when at least one of them is on
                    offer, so a bridged child (no Delete) that the user also
                    can't disable gets no empty rule across the foot of its page. */}
                {(canDelete || canDisable) && (
                    <EditorFooter
                        send={send}
                        command={canDelete ? COMMANDS.NODE_REMOVE : null}
                        idParams={{ node_cid: device?.node_cid }}
                        title={t(deviceDeleteTitleKey(device))}
                        question={<DeviceDeleteQuestion device={device} />}
                        renderImpacts={r => <DeviceImpacts impacts={r} />}
                        onError={showToast}
                        enabled={!!disableTgt?.enabled}
                        onDisable={!canDisable ? null
                            : disableTgt.level === 'service'
                                ? () => setServiceEnabled(disableTgt.svc.endpoint_cid, false)
                                : () => setDeviceEnabled(false)}
                        onDeleted={() => {
                            showToast?.(t('devices.removed', { name: deviceLabel(device) }));
                            onClose?.();
                        }}
                    />
                )}

                </div>

            </>}
            {dirtyModal}
        </div>
        </RangeViewProvider>
    );
}
