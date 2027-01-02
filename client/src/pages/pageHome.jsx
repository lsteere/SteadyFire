// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageHome.jsx
// ============================================================================
// Home page — current issues, favourited routines, devices and notes.

import { useMemo, useState, useEffect, useRef } from 'react';
import DeviceSummary    from '../cards/cardDevice.jsx';
import NotificationsCard from '../cards/cardNotifications.jsx';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { formatElapsedSince, houseNow } from '../utils/display.js';
import { groupBySharedParents } from '../utils/behavior.js';
import { deviceLabel, locationPathFull } from '../utils/labels.js';
import { nodeCidOf, isContainer } from '../utils/helpers.js';
import { brokenCauseCids } from '../../../shared/Broken.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import { levelOfResponse, LEVEL } from '../../../shared/Severity.js';
import { cancelRunning } from '../utils/cancelRunning.js';
import { useSubscribeTimerEvents, useSubscribeNotificationEvents } from '../context/EventChannels.js';
import { useUser } from '../context/UserContext.js';
import { useOrganizer } from '../context/OrganizerContext.jsx';
import NoteCard from '../cards/cardNote.jsx';
import SheetNoteShare from '../parts/sheetNoteShare.jsx';
import ItemDueSheet from '../parts/sheetItemDue.jsx';
import HighPriorityCard, { HP_COLLAPSE_KEY } from '../cards/cardHighPriority.jsx';
import ComingUpCard, { COMING_UP_COLLAPSE_KEY } from '../cards/cardComingUp.jsx';
import { dateRows, rowsBetween, comingUpRows, overlapPairs, overlapNotes, nextReminderEdge, momentText, SNOOZE_DISMISS } from '../utils/dates.js';
import { useWakeAt } from '../hooks/useWakeAt.js';
import { useToggleItem } from '../hooks/useToggleItem.js';
import { useSnoozeOf } from '../hooks/useSnoozeOf.js';
import { completeAll } from '../utils/organizer.js';
import { FavoriteIcon, FavoriteFilledIcon, RunIcon, ForwardIcon, getIconUrl, ICON_SIZE_XS } from '../utils/Icons.jsx';
import { useDragReorder } from '../hooks/useDragReorder.js';
import { useDeviceSwipe } from '../hooks/useDeviceSwipe.jsx';
import { useProtocolSwitchOff } from '../hooks/useProtocolSwitchOff.jsx';
import { hasSubsystemRoute } from '../utils/subsystemRoutes.js';
import ModeBar from '../parts/barMode.jsx';
import TileBar from '../parts/barTile.jsx';
import SubsystemStatusStrip from '../parts/subsystemStatusStrip.jsx';
import { useSystemStatus } from '../hooks/useSystemStatus.js';
import { MONITOR_ON_HOME, MONITOR_ON_HOME_DEFAULT } from '../parts/monitorVisibility.js';
import FirmwareCard from '../cards/cardFirmware.jsx';
import RestoredBanner from '../parts/bannerRestored.jsx';
import RemoteBanner from '../parts/bannerRemote.jsx';
import { ResourceAlert } from '../parts/hostResources.jsx';
import Gate    from '../parts/gate.jsx';
import { useT } from '../context/I18nContext.jsx';
import { useConnection } from '../context/ConnectionContext.js';
import { NeedsServer } from '../parts/bannerConnection.jsx';
import ActiveTimerCard, { buildReminders } from '../cards/cardActiveTimers.jsx';
import DiscoverySection from '../cards/cardDiscovery.jsx';
import GettingStartedSection from '../cards/cardGettingStarted.jsx';
import { useGettingStarted } from '../hooks/useGettingStarted.js';
import PairingSection from '../cards/cardPairing.jsx';
import InProgressSection from '../cards/cardInProgress.jsx';
import { useRoutineRun } from '../parts/routineValue.jsx';
import { isEnabled } from '../../../shared/Utils.js';
import { kitProblemText } from '../utils/kitTypes.js';
import { useModesOffer } from '../hooks/useFeature.js';

// ── formatOffline — Current Issues header helper ─────────────────────────────

function formatOffline(since, t) {
    const elapsed = formatElapsedSince(since);
    return elapsed ? t('home.offline', { elapsed }) : null;
}

// One light row under an issue header — name + type. `depth` indents nested
// rows (a routine shown under the watch that runs it).
//
// The row is a LINK to the record it names. Every issue the Home page lists is
// something the user has to go and fix, so naming it without offering the way
// there is a dead end — these rows were plain text, so the whole Current Issues
// list, watches and routines alike, was untappable. Routing goes through
// onNavigateToCid so the row does not need to know which editor a cid opens.
function IssueRow({ kind, name, cid, onOpen, depth = 1 }) {
    const { t } = useT();
    const open = cid && onOpen ? () => onOpen(cid) : undefined;
    return (
        <div
            className={`font-sm dim row gap-xs${open ? ' pointer' : ''}`}
            style={{ padding: `3px 0 3px ${depth * 16}px` }}
            onClick={open}
        >
            <span>↳ {kind}: {name || t('common.unnamed')}</span>
            {open && <span className="ml-auto shrink-0"><ForwardIcon /></span>}
        </div>
    );
}

// What an issue broke, nested beneath its header — the watches (stacked where
// they broke on the same routines, so a routine two of them run is named once
// rather than under each) and the routines no affected watch runs. One shape
// for an offline device's card and a stopped protocol's.
function IssueEffects({ watchBlocks, looseRoutines, onOpen }) {
    const { t } = useT();
    if (watchBlocks.length === 0 && looseRoutines.length === 0) return null;
    return (
        <>
            <div className="drawer-divider" />
            {watchBlocks.map(({ key, watches: ws, routines: kids }) => (
                <div key={key}>
                    {ws.map(w => <IssueRow key={w.watch_cid} kind={t('home.kind_watch')} name={w.name} cid={w.watch_cid} onOpen={onOpen} />)}
                    {kids.map(r => <IssueRow key={r.routine_cid} kind={t('home.kind_routine')} name={r.name} cid={r.routine_cid} onOpen={onOpen} depth={2} />)}
                </div>
            ))}
            {looseRoutines.map(r => <IssueRow key={r.routine_cid} kind={t('home.kind_routine')} name={r.name} cid={r.routine_cid} onOpen={onOpen} />)}
        </>
    );
}

// ── Small helper: splice from/to on a copy of an array ─────────────────────
function reorder(arr, from, to) {
    const next = [...arr];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    return next;
}

export default function HomePage({
    // Whether Home is the VISIBLE pane. Home is the floor of the nav stack and
    // stays mounted under every pushed page, so without this its polls run
    // forever no matter what the user is looking at — two clients' worth of
    // system.status when a page carrying its own Monitor strip is open.
    // Defaults true: a caller that forgets it gets the old always-poll.
    active = true,
    devices,
    groups,
    routines,
    watches,
    modes,
    modesInUse = true,
    activeModeCid,
    changingModeCid,
    onModeActivate,
    onModeDeactivate,
    onModesChange,
    onOpenModeEdit,
    favorites,
    favoritesOrder,
    connected,
    locations,
    send,
    onControl,
    onToggleFavorite,
    showToast,
    onFavoritesReorder,
    onOpenRoutineEdit,
    onNavigateToCid,
    onOpenSubsystem,
    onOpenDates,
    onOpenNote,
    onAddDevice,
    user,
    discovered,
    onAddDiscovered,
    onDismissDiscovered,
    pairings,
    onStopPairing,
    onDismissPairing,
    onAckCommission,
}) {
    const { settings } = useUser();
    const { t, tError } = useT();
    const { stale } = useConnection() ?? {};
    const { forDevice, forRecord, rollup, of: severityOf } = useSeverity();
    const Modes_     = useModesOffer(modesInUse);
    // Three-way, not a flag: Always / Never / Only When Needed. Home only
    // decides whether to mount the strip at all — WHICH of its three cards
    // survive in when-needed mode is the strip's own call, since it owns the
    // section header they sit under and renders the same three on the System Monitor page.
    const monitorMode = settings?.system_monitor_on_home ?? MONITOR_ON_HOME_DEFAULT;

    // ── Active timers ─────────────────────────────────────────────────────────

    const [activeTimers,   setActiveTimers]   = useState([]);
    const [manualHolds,    setManualHolds]    = useState([]);
    const timerPollRef = useRef(null);

    function loadTimers() {
        send(COMMANDS.TIMER_LIST, {})
            .then(result => {
                setActiveTimers(result.timers || []);
                setManualHolds(result.manual_holds || []);
            })
            .catch(() => {});
    }

    useEffect(() => {
        if (!connected || !active) return;
        loadTimers();
        // Poll every 30 s as a safety net for any events that may have been missed.
        // The net only has to hold while somebody is looking: the live subscription
        // below keeps running regardless, and re-activating refetches immediately.
        timerPollRef.current = setInterval(loadTimers, 30_000);
        return () => clearInterval(timerPollRef.current);
    }, [connected, active]); // eslint-disable-line react-hooks/exhaustive-deps

    // Reactively refresh whenever any timer event arrives.
    useSubscribeTimerEvents(loadTimers);

    // ── Notification inbox ────────────────────────────────────────────────────

    const [notifications, setNotifications] = useState([]);

    function loadNotifications() {
        send(COMMANDS.NOTIFICATION_INBOX_LIST, {})
            .then(result => setNotifications(result.notifications || []))
            .catch(() => {});
    }

    useEffect(() => {
        if (!connected) return;
        loadNotifications();
    }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // Refresh live on post/ack (from any device); the broadcast reconciles the
    // optimistic updates below.
    useSubscribeNotificationEvents(loadNotifications);

    function ackNotification(log_id) {
        setNotifications(prev => prev.filter(n => n.log_id !== log_id));
        send(COMMANDS.NOTIFICATION_ACK, { log_id }).catch(() => {});
    }

    function ackAllNotifications() {
        setNotifications([]);
        send(COMMANDS.NOTIFICATION_ACK_ALL, {}).catch(() => {});
    }

    // Acknowledge a device's current offline episode. The server stamps the node
    // and broadcasts DEVICE_UPDATED { offline_acked: true }, which App patches into
    // the shared devices list — re-running the issue grouping without this device.
    // No local device state to update optimistically; the broadcast is the update.
    function ackOffline(node_cid) {
        send(COMMANDS.DEVICE_ACK_OFFLINE, { node_cid }).catch(() => {});
    }

    const { cancelTimer, cancelReminder, releaseHold } =
        cancelRunning(send, { setTimers: setActiveTimers, setHolds: setManualHolds });

    // ── Armed watch reminders (from watches' active_reminders) ────────────────
    const reminders = useMemo(() => buildReminders(watches, routines), [watches, routines]);

    // ── Derived base lists sorted by favoritesOrder ────────────────────────────

    const favOrder = useMemo(() => {
        const map = new Map();
        (favoritesOrder || []).forEach((cid, i) => map.set(cid, i));
        return map;
    }, [favoritesOrder]);

    // Favourited devices stay on the home screen even when offline — the card
    // greys/colors by tier rather than disappearing (offline is exactly when
    // you want to see it).
    //
    // Each home entry is { favCid, device, serviceCid? }: a whole-container card
    // (group / kit, favorited at device_cid) or a single service rendered
    // standalone. A REAL DEVICE only ever reaches the else-branch now — device
    // favorites are retired (migration 2081), so `favorites.has(d.device_cid)`
    // can only be true for a container. The branch is kept as-is rather than
    // narrowed to `is_group || is_kit`: it already reads "whatever was favorited
    // at container level", which stays correct however containers grow.
    const favDevices = useMemo(() => {
        const entries = [];
        (devices || []).forEach(d => {
            if (favorites?.has(d.device_cid)) {
                entries.push({ favCid: d.device_cid, device: d });
            } else if (!isContainer(d)) {
                (d.services || []).forEach(s => {
                    if (s.endpoint_cid && favorites?.has(s.endpoint_cid)) {
                        entries.push({ favCid: s.endpoint_cid, device: d, serviceCid: s.endpoint_cid });
                    }
                });
            }
        });
        return entries.sort((a, b) => (favOrder.get(a.favCid) ?? 999) - (favOrder.get(b.favCid) ?? 999));
    }, [devices, favorites, favOrder]);

    const favRoutines = useMemo(() =>
        (routines || [])
            .filter(r => favorites?.has(r.routine_cid) && brokenCauseCids(r).length === 0)
            .sort((a, b) => (favOrder.get(a.routine_cid) ?? 999) - (favOrder.get(b.routine_cid) ?? 999)),
        [routines, favorites, favOrder]
    );

    // Favourited notes come from the VISIBLE set, so an archived card, a
    // deleted one, or one no longer shared with this person simply is not
    // drawn — its favourite waits (archived) or is swept (deleted).
    // High Priority is a setting, not a favourite (cardHighPriority.jsx), and
    // shows only while it has something in it.
    const organizer = useOrganizer();
    const favNotes = useMemo(() =>
        organizer.visible
            .filter(c => favorites?.has(c.entry_id))
            .sort((a, b) => (favOrder.get(a.entry_id) ?? 999) - (favOrder.get(b.entry_id) ?? 999)),
        [organizer.visible, favorites, favOrder]
    );
    const showHighPriority = !!settings?.home_high_priority && organizer.highPriority.length > 0;
    // Coming Up (design/Dates_Design.md D5): only while something is in it.
    // Now is the SERVER's now (D13); the card redraws at the next moment a line
    // changes tint or words, and at midnight.
    const now        = houseNow(settings);
    const today      = now.slice(0, 10);
    // Overlaps are asked of EVERY date, so a line here can name one that is not
    // on Coming Up yet — and the page wakes for every date's edges, since one
    // that ends off this card clears an overlap on it.
    const allDates   = useMemo(() => dateRows({
        dates: organizer.dates, dateNotices: organizer.dateNotices, user_id: organizer.user_id, today,
        houseNotice: settings?.house_notice_days, todos: organizer.todos,
    }), [organizer.dates, organizer.dateNotices, organizer.user_id, today, settings?.house_notice_days, organizer.todos]);
    const comingUp   = useMemo(() => comingUpRows(allDates, now), [allDates, now]);
    const lastDay    = comingUp.reduce((day, R_) => (R_.occ.end > day ? R_.occ.end : day), today);
    const overlaps   = overlapNotes(overlapPairs(rowsBetween(allDates, today, lastDay), now), comingUp);
    useWakeAt(nextReminderEdge(allDates, now), now);
    const toggleItem = useToggleItem(showToast);
    // Put a Coming Up line away until later, or for good. Saying when it is back matters: the
    // line is gone the moment this lands, and the card with it if it was the last.
    async function snooze(R_, until_at) {
        if (!connected) { showToast?.(t('dates.notice_offline')); return; }
        try {
            await organizer.setSnooze(R_, until_at);
            showToast?.(until_at === SNOOZE_DISMISS
                ? t('dates.dismissed')
                : t('dates.snoozed_until', { when: momentText(until_at, today, settings) }));
        } catch (err) {
            showToast?.(tError(err));
        }
    }
    // id of a just-added to-do item that should grab focus.
    const [noteFocusId, setNoteFocusId] = useState(null);
    // The favourited note whose sharing is being chosen (SheetNoteShare), or null.
    const [shareNoteId, setShareNoteId] = useState(null);
    // The to-do item whose due date is open: { entry_id, item_id }, or null.
    const [dueFor, setDueFor] = useState(null);
    const snoozeOf = useSnoozeOf(allDates, now, connected, showToast);

    // ── Local ordered arrays for in-progress reorder ──────────────────────────

    const [orderedfavRoutines,   setOrderedfavRoutines]   = useState([]);
    const [orderedFavDevices, setOrderedFavDevices] = useState([]);
    const [orderedFavNotes,   setOrderedFavNotes]   = useState([]);

    // Refs that always hold the current ordered values so saveOrder never reads
    // a stale closure capture from inside setState updater functions.
    const orderedfavRoutinesRef   = useRef([]);
    const orderedFavDevicesRef = useRef([]);
    const orderedFavNotesRef   = useRef([]);

    // Sync from derived lists when they change (same sync-from-derived pattern).
    useEffect(() => { setOrderedfavRoutines(favRoutines);    orderedfavRoutinesRef.current   = favRoutines;   }, [favRoutines]);
    useEffect(() => { setOrderedFavDevices(favDevices); orderedFavDevicesRef.current = favDevices; }, [favDevices]);
    useEffect(() => { setOrderedFavNotes(favNotes);     orderedFavNotesRef.current   = favNotes;   }, [favNotes]);

    // ── Save order to server (optimistic fire-and-forget) ─────────────────────

    // One order across all three kinds: a routine, a device entry, a note card.
    function saveOrder(newAutos, newDevices, newNotes) {
        if (!user) return;
        const combined = [...newAutos, ...newDevices, ...newNotes];
        const cidOf    = item => item.routine_cid ?? item.favCid ?? item.entry_id;
        const orders   = combined.map((item, idx) => ({
            cid:  cidOf(item),
            sort: idx,
        }));
        onFavoritesReorder?.(combined.map(cidOf));
        send(COMMANDS.FAVORITE_SAVE_ORDER, { user_id: user.user_id, orders }).catch(() => {});
    }

    // ── Drag hooks ────────────────────────────────────────────────────────────
    // Routines reorder inside TileBar (it owns the tile drag); only the device
    // cards need a hook here.

    const devicesDrag = useDragReorder('fav-device-row', (from, to) => {
        setOrderedFavDevices(prev => {
            const next = reorder(prev, from, to);
            orderedFavDevicesRef.current = next;
            saveOrder(orderedfavRoutinesRef.current, next, orderedFavNotesRef.current);
            return next;
        });
    });

    // Note cards are moved as on the Organizer page (NoteCard's cardDnd).
    const notesDrag = useDragReorder('note-card', (from, to) => {
        setOrderedFavNotes(prev => {
            const next = reorder(prev, from, to);
            orderedFavNotesRef.current = next;
            saveOrder(orderedfavRoutinesRef.current, orderedFavDevicesRef.current, next);
            return next;
        });
    });

    // ── Derived issue grouping (cause → effect) ────────────────────────────────
    // Current Issues groups breakage UNDER the offline device that caused it.
    // Each offline non-benign device is a header; the routines/watches it broke
    // nest beneath it. Benign devices (offline is normal) are excluded entirely,
    // as is anything broken only by a benign device. Breakage not tied to a
    // currently-offline non-benign device (removed node, deleted group, a
    // routine broken by another routine) falls into the "Other Issues" bucket so
    // it is never lost.
    const issueGroups = useMemo(() => {
        const routineByCid   = new Map((routines || []).map(r => [r.routine_cid, r]));
        // Impaired for EITHER reason — a target that was deleted or one that is
        // merely offline. Both belong in Current Issues; the grouping below is
        // what tells them apart, by whether the cause resolves to a device that
        // is currently down.
        const brokenAutos    = (routines || []).filter(r => brokenCauseCids(r).length > 0);

        const devicesByNode  = new Map((devices || []).filter(d => !isContainer(d)).map(d => [d.node_cid, d]));
        // An acknowledged offline episode drops off Current Issues (the device
        // card/page still show offline). It's excluded here — cause AND effect —
        // so the routines/watches it broke also leave the list, since with the
        // outage acknowledged there is no issue header to nest them under.
        // ★ Membership follows the device's RESPONSE, not a hardcoded value.
        // This used to test `importance !== 'benign'` — a string migration 0021
        // retired, which would have quietly listed every device including ones
        // set to Ignore. Testing the level means the list tracks the setting
        // instead of disagreeing with it: Ignore (0) is absent, everything from
        // "Just show it" (1) up is present, which is what those words promise.
        const _listed = d => levelOfResponse(d.importance) > LEVEL.NOMINAL;
        const offlineDevices = (devices || []).filter(d =>
            d.status !== 1 && !isContainer(d) && !d.protocol_down && _listed(d) && !d.offline_acked);

        // Per device: watches (each with the broken routines it runs, regrouped
        // into watchBlocks by pass D so neither side repeats) and loose routines
        // (broken, but run by no affected watch).
        const groups = new Map(offlineDevices.map(d => [d.node_cid, { device: d, watches: [], looseRoutines: [] }]));

        // ★ A PROTOCOL THAT IS NOT RUNNING IS ONE ISSUE, not one per device —
        // every one of its devices is dark for the same reason, and each card
        // would say so with an "offline for" nothing measured and an Ack the
        // server has no outage to stamp. Its devices share one group, keyed by
        // the protocol, and what they broke nests under it like any device's.
        // Shown whatever each device's own response says: the cause is the
        // protocol, not the device.
        const protocolGroups = new Map();
        for (const d of (devices || [])) {
            if (isContainer(d) || !d.protocol_down) continue;
            const key = `protocol:${d.protocol_down.protocol}`;
            if (!groups.has(key)) {
                const g = { down: d.protocol_down, devices: [], watches: [], looseRoutines: [] };
                groups.set(key, g);
                protocolGroups.set(key, g);
            }
            groups.get(key).devices.push(d);
        }
        // The group a node's breakage nests under: its protocol's when that is
        // not running, its own otherwise.
        const groupKey = nc => {
            const down = devicesByNode.get(nc)?.protocol_down;
            return down ? `protocol:${down.protocol}` : nc;
        };
        const otherRoutines = [];
        const otherWatches = [];

        // An acked offline device is treated like a benign one: its breakage is
        // silenced too, so the routines/watches it broke don't resurface in "Other
        // Issues" after the outage was dismissed. This also keeps the invariant
        // that every 'grouped' node has an entry in `groups` (built from the same
        // non-benign, non-acked offlineDevices set).
        const classify = nc => {
            const d = devicesByNode.get(nc);
            if (d?.protocol_down) return 'grouped';
            const silent = d && (!_listed(d) || d.offline_acked);
            if (d && d.status !== 1 && !silent) return 'grouped';
            if (d && d.status !== 1 &&  silent) return 'silent';
            return 'other';
        };
        // Cause cids → { nodes:Set of offline non-benign node_cids, other:bool }.
        const resolve = causeCids => {
            const nodes = new Set();
            let other = causeCids.length === 0;
            for (const cid of causeCids) {
                const cls = classify(nodeCidOf(cid));
                if (cls === 'grouped') nodes.add(groupKey(nodeCidOf(cid)));
                else if (cls === 'other') other = true;
            }
            return { nodes, other };
        };

        // Pass A — map each broken routine to the device(s) it belongs under.
        const routineNodes   = new Map();   // routine_cid → Set(node_cid)
        const otherRoutineCids = new Set();
        for (const r of brokenAutos) {
            const { nodes, other } = resolve(brokenCauseCids(r));
            routineNodes.set(r.routine_cid, nodes);
            if (nodes.size === 0 && other) { otherRoutines.push(r); otherRoutineCids.add(r.routine_cid); }
        }

        // Pass B — place watches, nesting the broken routines they run. A watch
        // is affected if directly broken or if it runs a broken routine.
        const nested = new Set();   // `${node_cid}|${routine_cid}` already shown under a watch
        for (const t of (watches || [])) {
            const runBroken = (t.routine_cids || [])
                .map(rc => routineByCid.get(rc))
                .filter(r => r && routineNodes.get(r.routine_cid)?.size);
            // Own causes only — the routines it runs are folded in separately
            // just below, and counting them twice would nest a watch under a
            // device its own sources never mention.
            const ownCauses = brokenCauseCids(t);
            const affected  = ownCauses.length > 0 || (t.routine_cids || []).some(rc =>
                routineNodes.has(rc));
            if (!affected) continue;

            const direct    = ownCauses.length > 0
                ? resolve(ownCauses)
                : { nodes: new Set(), other: false };
            const watchNodes = new Set(direct.nodes);
            for (const r of runBroken) for (const nc of routineNodes.get(r.routine_cid)) watchNodes.add(nc);

            for (const nc of watchNodes) {
                const children = runBroken.filter(r => routineNodes.get(r.routine_cid).has(nc));
                groups.get(nc).watches.push({ watch: t, routines: children });
                for (const r of children) nested.add(`${nc}|${r.routine_cid}`);
            }
            // Affected but under no offline non-benign device → Other, unless its
            // only causes are benign (silent).
            if (watchNodes.size === 0) {
                const hasOther = direct.other || (t.routine_cids || []).some(rc => otherRoutineCids.has(rc));
                if (hasOther) otherWatches.push(t);
            }
        }

        // Pass C — broken routines under a device that no watch nests get listed
        // directly beneath the device.
        for (const r of brokenAutos) {
            for (const nc of routineNodes.get(r.routine_cid)) {
                if (!nested.has(`${nc}|${r.routine_cid}`)) groups.get(nc).looseRoutines.push(r);
            }
        }

        // Pass D — collapse each device's watch list so a routine two watches
        // both run isn't listed under each of them. Same rule as the Behaviors
        // lenses (groupBySharedParents): watches that run the same broken
        // routines stack, and those routines are named once beneath them.
        for (const g of groups.values()) {
            const watchByCid   = new Map(g.watches.map(w => [w.watch.watch_cid, w.watch]));
            const order        = new Map(g.watches.map((w, i) => [w.watch.watch_cid, i]));
            g.watchBlocks = groupBySharedParents(
                g.watches.map(({ watch, routines: kids }) => [watch.watch_cid, kids.map(r => r.routine_cid)]),
            ).map(b => ({
                key:      b.key,
                watches:  b.parents.map(c => watchByCid.get(c)),
                routines: b.children.map(rc => routineByCid.get(rc)),
            })).sort((a, b) => order.get(a.watches[0].watch_cid) - order.get(b.watches[0].watch_cid));
        }

        return {
            devices: offlineDevices.map(d => groups.get(d.node_cid)),
            protocols: [...protocolGroups.values()],
            otherRoutines,
            otherWatches,
            // A kit missing a member its type needs (Kit_Types_Design Q2):
            // flagged, never dissolved behind the user's back.
            otherKits: (devices || []).filter(d => d.is_kit && d.kit_problem),
        };
    }, [devices, routines, watches]);

    const hasIssues = issueGroups.devices.length > 0
        || issueGroups.protocols.length > 0
        || issueGroups.otherRoutines.length > 0
        || issueGroups.otherWatches.length > 0
        || issueGroups.otherKits.length > 0;

    const hasDiscovered = (discovered?.length ?? 0) > 0;
    const hasPairings   = (pairings?.active?.length ?? 0) + (pairings?.failed?.length ?? 0) > 0;

    // Newly-commissioned devices awaiting setup (server-set is_new flag, cleared
    // by Ack). Real devices only — groups/kits aren't commissioned. Sorted newest
    // first by date_commissioned so the most recent add sits on top.
    const newlyCommissioned = useMemo(() =>
        (devices || [])
            .filter(d => d.is_new && !isContainer(d))
            .sort((a, b) => String(b.date_commissioned ?? '').localeCompare(String(a.date_commissioned ?? ''))),
        [devices]
    );
    const hasNewlyCommissioned = newlyCommissioned.length > 0;

    const hasAny = favDevices.length > 0 || favRoutines.length > 0 || favNotes.length > 0 || showHighPriority
                || comingUp.length > 0 || hasIssues || hasDiscovered || hasPairings || hasNewlyCommissioned;

    // A favourited routine that asks for a value is asked here too, and the run
    // reports itself exactly as it does on the Routines page — same hook, same
    // toast. The bare `.catch(() => {})` that used to stand in for this is why a
    // refused run on a favourite looked like it worked.
    const { runRoutine: handleAutoRun, prompt: autoRunPrompt, running } =
        useRoutineRun(send, routines, showToast);

    // The same card slides the Devices page offers — delete / disable, and the
    // resting-open pause that is the only sign a device is out of service.
    // Without them a disabled favourite looked live and could not be switched.
    const { swipeFor, confirmModal: removeConfirm } = useDeviceSwipe({ send, showToast });
    const switchOff = useProtocolSwitchOff({ send, showToast, onNavigateToCid });

    // ── Favourite routine tiles ───────────────────────────────────────────────
    // The same tile a mode gets (barTile.jsx), so the gesture is the same one:
    // HOLD to run. A routine has no on/off state to show — it is momentary — so
    // it is never `active`; it blinks while it runs and settles back.
    const routineTiles = useMemo(() => orderedfavRoutines.map(r => ({
        key:      r.routine_cid,
        label:    r.name,
        // No name-match fallback (unlike a mode): a routine name is a sentence,
        // so the run glyph stands in until someone picks artwork. Migration 2071.
        iconUrl:  r.icon ? getIconUrl(r.icon) : null,
        glyph:    <RunIcon />,
        changing: running.has(r.routine_cid),
        // A switched-off routine is skipped silently by the server, so the tile
        // says so rather than offering a hold that does nothing. Still openable
        // in edit mode, which is where it gets switched back on.
        off:      !isEnabled(r.enabled),
        routine:  r,
    })), [orderedfavRoutines, running]);

    function handleRoutineReorder(next) {
        const ordered = next.map(tile => tile.routine);
        setOrderedfavRoutines(ordered);
        orderedfavRoutinesRef.current = ordered;
        saveOrder(ordered, orderedFavDevicesRef.current, orderedFavNotesRef.current);
    }

    // ── Mode bar ───────────────────────────────────────────────────────────────

    // Mode activation (and everything else the bar offers) is authoring-tier
    // policy, so the whole bar is hidden from accounts that can't run mode.set.
    const modeBar = !Modes_.shown ? null : (
        <Gate run={COMMANDS.MODE_SET}>
            <ModeBar
                modes={modes}
                activeModeCid={activeModeCid}
                changingModeCid={changingModeCid}
                onModeActivate={onModeActivate}
                onModeDeactivate={onModeDeactivate}
                onModesChange={onModesChange}
                onOpenModeEdit={onOpenModeEdit}
                canCreate={Modes_.create}
                send={send}
                showToast={showToast}
            />
        </Gate>
    );

    // ── Subsystem health monitor ─────────────────────────────────────────────────
    // Live subsystem health, surfaced under the mode bar as a "Subsystem Monitor"
    // section header plus a row of icons placed directly on the page (no card).
    // Its home is the System Monitor page; showing it here is opt-in per user
    // (Settings → Preferences). Gated on SYSTEM_STATUS, the same command that
    // gates the System Monitor page — Home's copy shows nobody anything the page
    // would not.
    // Polled HERE rather than inside the strip because the rollup needs it even
    // when the strip is hidden: infrastructure is part of "how is the server",
    // and a dead border router leaving every Thread device dark must not leave
    // the home badge reading nominal. The strip receives the rows as a prop, so
    // there is still only one poll.
    //
    // Gated on `active` as well as `connected`: nothing reads this while Home is
    // covered (the rollup renders on Home alone), and re-activating re-runs the
    // poll, so the cost is one immediate fetch on return instead of a poll that
    // never sleeps.
    const systemStatus = useSystemStatus(send, connected && active);
    const subsystems   = systemStatus ? (systemStatus.subsystems || []) : null;
    const inventory    = systemStatus?.inventory || null;
    const firmware     = systemStatus?.firmware  || null;
    // Our devices left on a radio network other than the one this server
    // chose — moved back on the Thread card, which is where these open. The
    // server sends a protocol only while it has some.
    // Acknowledged here (DEVICE_ACK_NETWORK) leaves the card at once rather than
    // at the next status poll, which leaves them out from then on.
    const [networkAcked, setNetworkAcked] = useState(() => new Set());
    const networkIssues = (systemStatus?.networks ?? [])
        .map(N => ({ ...N, elsewhere: N.elsewhere.filter(cid => !networkAcked.has(cid)) }))
        .filter(N => N.elsewhere.length > 0);
    function ackNetwork(node_cids) {
        setNetworkAcked(prev => new Set([...prev, ...node_cids]));
        send(COMMANDS.DEVICE_ACK_NETWORK, { node_cids }).catch(err => showToast?.(err?.message ?? t('common.save_failed')));
    }
    // Long jobs running now (monitor/Jobs.js): an install, a backup, an update.
    const jobs = systemStatus?.jobs ?? [];

    // Running from the backup disk (design/Backup_Design.md §9). First thing
    // under the mode bar on both layouts: it changes how everything below it
    // should be read.
    const restoredBanner = <RestoredBanner notice={systemStatus?.backup_restored ?? null} send={send} />;

    // The remote address, offered once per user (design/Remote_Access_Design.md
    // §4.4). An offer, not an alarm, so it sits below everything that warns.
    const remoteBanner = <RemoteBanner send={send} />;

    // This machine short of memory or disk, or too hot. Shown whatever the
    // Monitor-on-Home setting says: the strip never draws these (they are lines
    // on the Monitor's System card, not icons), so this is the only place Home
    // can name them — and it renders nothing while every figure is good.
    const resourceAlert = <ResourceAlert subsystems={subsystems} onOpen={onOpenSubsystem} />;

    const healthStrip = monitorMode === MONITOR_ON_HOME.NEVER ? null : (
        <Gate run={COMMANDS.SYSTEM_STATUS}>
            <SubsystemStatusStrip open={connected && active} send={send} onOpenSubsystem={onOpenSubsystem}
                subsystems={subsystems} inventory={inventory} firmware={firmware}
                onOpenCid={onNavigateToCid} onlyWhenNeeded />
        </Gate>
    );

    const onboarding     = systemStatus?.onboarding ?? null;
    const guide          = useGettingStarted({ active, connected, devices, routines, watches, subsystems, onboarding, canAddDevice: !!onAddDevice,
                                                 helperOffered: !!pairings?.helper_possible, send });
    const gettingStarted = (
        <GettingStartedSection guide={guide} subsystems={subsystems} onboarding={onboarding}
            onAddDevice={onAddDevice} onOpenSubsystem={onOpenSubsystem} />
    );

    // ── Home severity rollup ──────────────────────────────────────────────────
    // The whole house as one number: MAX over every device, every watch and
    // routine, and every subsystem. This is what the numeric scale bought — no
    // per-surface special-casing, just max().
    //
    // The kind of the WORST contributor rides along, because "level 2, and the
    // system is blind" is a materially different statement from "level 2, and
    // the system can see fine" — an understated rollup is exactly what a dead
    // sensor produces.
    const homeSeverity = useMemo(() => {
        let worst = { level: 0 };
        const consider = (s) => { if (s.level > worst.level) worst = { level: s.level }; };

        for (const d of (devices || [])) {
            if (isContainer(d)) continue;   // synthetic — their members already counted
            consider(forDevice(d));
        }
        for (const r of (routines || [])) consider(forRecord(r, devices, routines));
        for (const w of (watches  || [])) consider(forRecord(w, devices, routines));
        for (const s of (subsystems || [])) {
            // A subsystem row carries its configured response as `importance`,
            // the same shape a device payload uses — so one resolver covers both.
            consider(severityOf(s.situations || [], s.importance));
        }
        return worst;
    }, [devices, routines, watches, subsystems, forDevice, forRecord, severityOf]);

    // ── Empty state ────────────────────────────────────────────────────────────
    // No "disconnected" message here — the ConnectionNotice under the header
    // already reports connection status. Cached favourites stay visible.

    if (!hasAny && networkIssues.length === 0 && jobs.length === 0) {
        return (
            <main className="card-grid">
                {modeBar}
                {restoredBanner}
                {resourceAlert}
                {healthStrip}
                {remoteBanner}
                <NotificationsCard notifications={notifications} onAck={ackNotification} onAckAll={ackAllNotifications} onOpen={onNavigateToCid} onOpenSubsystem={onOpenSubsystem} />
                {gettingStarted}
                {/* Below the guide only once there is something to favorite:
                    "tap the heart on any device" is no help before the first. */}
                {(guide.canFavorite || guide.cards.length === 0) && (
                    <div className="empty-state">
                        <h2>{t('home.no_favourites')}</h2>
                        <p>{t('home.fav_hint_1')}<FavoriteIcon />{t('home.fav_hint_2')}</p>
                    </div>
                )}
            </main>
        );
    }

    // ── Render ─────────────────────────────────────────────────────────────────

    return (
        <main className="card-grid">
            {modeBar}
            {restoredBanner}
            {resourceAlert}
            {healthStrip}
            {remoteBanner}

            {/* onOpen was missing here while the empty-state copy above had it, so
                a notification was tappable only on a home page with nothing on it. */}
            <NotificationsCard notifications={notifications} onAck={ackNotification} onAckAll={ackAllNotifications} onOpen={onNavigateToCid} onOpenSubsystem={onOpenSubsystem} />

            {/* ── Active Timers + hold-watch countdowns + manual holds ── */}
            {(activeTimers.length > 0 || reminders.length > 0 || manualHolds.length > 0) && (
                <ActiveTimerCard
                    timers={activeTimers}
                    reminders={reminders}
                    manualHolds={manualHolds}
                    devices={devices}
                    groups={groups}
                    onCancel={cancelTimer}
                    onCancelReminder={cancelReminder}
                    onReleaseHold={releaseHold}
                    onNavigate={node_cid => onControl(node_cid)}
                />
            )}

            {/* ── Coming Up ── dates from their notice day through their last day. */}
            {comingUp.length > 0 && (
                <>
                    <div className="grid-section-header font-lg">{t('home.reminders')}</div>
                    <ComingUpCard
                        rows={comingUp}
                        overlaps={overlaps}
                        now={now}
                        collapsed={!!organizer.collapsed[COMING_UP_COLLAPSE_KEY]}
                        onToggleCollapsed={() => organizer.toggleCollapsed(COMING_UP_COLLAPSE_KEY)}
                        onOpenDates={() => onOpenDates?.()}
                        onOpenDate={R_ => onOpenDates?.(R_.subject_cid)}
                        onSnooze={snooze}
                    />
                </>
            )}

            {/* ── Current Issues ──
                One header per offline device (cause); the routines/watches it
                broke nest beneath it (effect). Header links to the device page.
                Benign devices are excluded; orphaned breakage falls to Other. */}
            {(hasIssues || networkIssues.length > 0) && (
                <>
                    <div className="grid-section-header font-lg row gap-sm">
                        <span>{t('home.current_issues')}</span>
                        {/* The whole house as one number. This used to append
                            "system issue" when kind was 'health', to separate
                            "serious, and blind" from "serious, and looking right
                            at it" — but migration 0020 removed the condition
                            situations, so every issue is a system issue and the
                            suffix qualified nothing. */}
                        {!stale && homeSeverity.level > 0 && (
                            <span className="row gap-xs ml-auto font-sm severity-text" data-severity={homeSeverity.level}>
                                <span className="severity-chip" data-severity={homeSeverity.level} />
                                {t(`severitypolicy.level_${homeSeverity.level}`)}
                            </span>
                        )}
                    </div>

                    {/* Every card here is live state; old, it would claim the
                        server is in trouble (or is fine) as of now. */}
                    {stale ? (
                        <div className="card"><NeedsServer /></div>
                    ) : (<>
                        {issueGroups.devices.map(({ device, watchBlocks, looseRoutines }) => {
                            const sev     = forDevice(device);
                            // Location and offline duration each get their own line —
                            // the duration is the reason the card is here, so it reads
                            // as its own fact rather than a tail on the location.
                            const where   = locationPathFull(device.location_id, locations) || null;
                            // A device the protocol no longer lists is not waiting
                            // to come back — the useful offer is Remove.
                            const offline = device.unlisted
                                ? t('home.unlisted', { protocol: device.protocol ?? '' })
                                : formatOffline(device.offline_since, t);
                            return (
                                <div key={device.device_cid} className="card" data-severity={sev.level || undefined}>
                                    <div
                                        className="drawer-item drawer-item--spread pointer p-0"
                                        onClick={() => onControl(device.node_cid)}
                                    >
                                        <div className="col gap-xs">
                                            <span className="font-md">{deviceLabel(device)}</span>
                                            {where   && <span className="font-sm dim">{where}</span>}
                                            {offline && <span className="font-sm dim">{offline}</span>}
                                        </div>
                                        {/* Ack dismisses THIS outage from Current Issues;
                                            the card/page keep showing offline until it
                                            recovers. stopPropagation so it doesn't also
                                            open the device. */}
                                        <div className="row-inline gap-sm shrink-0">
                                            {device.unlisted && canRun(user, COMMANDS.NODE_REMOVE) && (
                                                <button
                                                    className="btn btn-secondary font-sm py-xs px-md"
                                                    onClick={(e) => { e.stopPropagation(); swipeFor(device).onDelete(); }}
                                                >
                                                    {t('home.remove')}
                                                </button>
                                            )}
                                            <button
                                                className="btn btn-secondary font-sm py-xs px-md"
                                                onClick={(e) => { e.stopPropagation(); ackOffline(device.node_cid); }}
                                            >
                                                {t('home.ack')}
                                            </button>
                                            <ForwardIcon />
                                        </div>
                                    </div>
                                    <IssueEffects watchBlocks={watchBlocks} looseRoutines={looseRoutines} onOpen={onNavigateToCid} />
                                </div>
                            );
                        })}

                        {/* One card per protocol that is not running, in place of a
                            card per device. Two ways out: start it again, or forget
                            its devices (asked first — useProtocolSwitchOff). */}
                        {issueGroups.protocols.map(({ down, devices: downDevices, watchBlocks, looseRoutines }) => (
                            <div key={down.protocol} className="card"
                                 data-severity={rollup(downDevices.map(d => forDevice(d).level)) || undefined}>
                                <div className="col gap-xs">
                                    <span className="font-md">
                                        {t(down.reason === 'off' ? 'home.protocol_off' : 'home.protocol_not_running',
                                           { protocol: down.protocol })}
                                    </span>
                                    <span className="font-sm dim">{t('home.protocol_devices', { count: downDevices.length })}</span>
                                </div>
                                <div className="row gap-sm mt-sm wrap">
                                    {hasSubsystemRoute(down.section, user) && (
                                        <button className="btn btn-secondary font-sm py-xs px-md"
                                                onClick={() => onOpenSubsystem?.(down.section)}>
                                            {t(down.reason === 'off' ? 'home.protocol_switch_on' : 'home.protocol_settings')}
                                        </button>
                                    )}
                                    {canRun(user, COMMANDS.SYSTEM_PROTOCOL_FORGET) && (
                                        <button className="btn btn-secondary font-sm py-xs px-md"
                                                onClick={() => switchOff.begin(down.protocol, {
                                                    mode: 'forget',
                                                    onProceed: () => send(COMMANDS.SYSTEM_PROTOCOL_FORGET, { protocol: down.protocol })
                                                        .then(() => showToast?.(t('home.protocol_forgotten', { protocol: down.protocol })))
                                                        .catch(err => showToast?.(err?.message ?? t('common.save_failed'))),
                                                })}>
                                            {t('home.protocol_forget')}
                                        </button>
                                    )}
                                </div>
                                <IssueEffects watchBlocks={watchBlocks} looseRoutines={looseRoutines} onOpen={onNavigateToCid} />
                            </div>
                        ))}

                        {networkIssues.map(N => (
                            <div key={N.protocol} className="card" data-severity={LEVEL.NOTICE}>
                                <div className="drawer-item drawer-item--spread pointer p-0"
                                     onClick={() => onOpenSubsystem?.('border_router')}>
                                    <div className="col gap-xs">
                                        <span className="font-md">{t('home.network_elsewhere', { technology: N.technology ?? N.protocol })}</span>
                                        {(devices || []).filter(d => !isContainer(d) && N.elsewhere.includes(d.node_cid)).map(d => (
                                            <span key={d.device_cid} className="font-sm dim">- {deviceLabel(d)}</span>
                                        ))}
                                    </div>
                                    <div className="row-inline gap-sm shrink-0">
                                        {canRun(user, COMMANDS.DEVICE_ACK_NETWORK) && (
                                            <button
                                                className="btn btn-secondary font-sm py-xs px-md"
                                                onClick={(e) => { e.stopPropagation(); ackNetwork(N.elsewhere); }}
                                            >
                                                {t('home.ack')}
                                            </button>
                                        )}
                                        <ForwardIcon />
                                    </div>
                                </div>
                            </div>
                        ))}

                        {/* Rolls up to the worst thing inside it rather than asserting a
                            level of its own — it used to be hardcoded red no matter
                            what it held. */}
                        {(issueGroups.otherRoutines.length > 0 || issueGroups.otherWatches.length > 0
                          || issueGroups.otherKits.length > 0) && (
                            <div className="card" data-severity={rollup([
                                ...issueGroups.otherRoutines.map(r => forRecord(r, devices, routines).level),
                                ...issueGroups.otherWatches.map(w => forRecord(w, devices, routines).level),
                                ...issueGroups.otherKits.map(() => LEVEL.NOTICE),
                            ]) || undefined}>
                                <span className="font-md">{t('home.other_issues')}</span>
                                <div className="drawer-divider" />
                                {issueGroups.otherRoutines.map(r => <IssueRow key={r.routine_cid} kind={t('home.kind_routine')} name={r.name} cid={r.routine_cid} onOpen={onNavigateToCid} />)}
                                {issueGroups.otherWatches.map(tr => <IssueRow key={tr.watch_cid} kind={t('home.kind_watch')} name={tr.name} cid={tr.watch_cid} onOpen={onNavigateToCid} />)}
                                {issueGroups.otherKits.map(k => (
                                    <IssueRow key={k.device_cid} kind={t('home.kind_kit')}
                                              name={`${k.name} — ${kitProblemText(k.kit_problem, t)}`}
                                              cid={k.device_cid} onOpen={onNavigateToCid} />
                                ))}
                            </div>
                        )}
                    </>)}
                </>
            )}

            {/* ── Firmware Updates ──
                ★ OUTSIDE THE MONITOR'S THREE-WAY SETTING, ON PURPOSE. "System
                Monitor on Home" defaults to `never`, so a firmware card that
                only joined the monitor block would be invisible on most
                installs — and a maintenance notice nobody is shown is the same
                as no notice at all.

                ⚠ RENDERED ONLY WHEN THE MONITOR BLOCK IS NOT GOING TO. At
                `always` the block shows every card, and at `when_needed` an
                available update is exactly what makes it show — so both already
                carry this card, and rendering it here as well would print it
                twice. `never` is the only mode that needs it, which is also the
                only mode the user asked to be overridden.

                It is the SAME component the Monitor uses, so the rows, the
                progress and the Update buttons cannot drift between the two
                places they appear. Collapsed it is one line; the detail is a tap
                away. Sits with the other "waiting for you" queues rather than
                with Current Issues — an available update is not breakage. */}
            {monitorMode === MONITOR_ON_HOME.NEVER && (firmware?.count ?? 0) > 0 && (
                <Gate run={COMMANDS.SYSTEM_STATUS}>
                    <FirmwareCard
                        firmware={firmware}
                        send={send}
                        onOpenCid={onNavigateToCid}
                        t={t}
                    />
                </Gate>
            )}

            {/* ── In progress ──
                Long jobs the server is running (cardInProgress.jsx), each
                opening the card that owns it. Directly above Pairing, the
                other thing the server is busy with. */}
            <InProgressSection jobs={jobs} onOpenSubsystem={onOpenSubsystem} onOpenCid={onNavigateToCid} />

            {/* ── Pairing ──
                Pairings the server is running, and failures until dismissed
                (cardPairing.jsx). Directly above Newly Commissioned, where a
                pairing that succeeds lands. */}
            <PairingSection
                pairings={pairings}
                onStop={onStopPairing}
                onDismiss={onDismissPairing}
            />

            {/* ── Newly Commissioned Devices ──
                Devices just added to the fabric that haven't been acknowledged
                yet. Same cards the Devices page uses (tap to name / set location),
                plus an Ack button that clears the device from this setup queue.
                Sits under Current Issues (breakage first) and above the discovery
                section. Renders nothing once every new device is acknowledged. */}
            {hasNewlyCommissioned && (
                <>
                    <div className="grid-section-header font-lg row">
                        <span>{t('home.newly_commissioned')}</span>
                        <span className="count-badge">{newlyCommissioned.length}</span>
                    </div>
                    {newlyCommissioned.map(device => (
                        <DeviceSummary
                            key={device.device_cid}
                            device={device}
                            devices={devices}
                            send={send}
                            locations={locations}
                            onControl={() => onControl(device.node_cid)}
                            onOpenService={(svc) => onControl(nodeCidOf(svc.endpoint_cid), svc.endpoint_cid, null)}
                            onOpenKit={(kit_cid) => onControl(null, null, kit_cid)}
                            favorites={favorites}
                            onToggleFavorite={onToggleFavorite}
                            swipe={swipeFor(device)}
                            footer={onAckCommission && (
                                <>
                                    <div className="drawer-divider" />
                                    <div className="row">
                                        <button
                                            className="btn btn-secondary font-sm py-xs px-md ml-auto"
                                            onClick={() => onAckCommission(device.node_cid)}
                                        >
                                            {t('home.ack')}
                                        </button>
                                    </div>
                                </>
                            )}
                        />
                    ))}
                </>
            )}

            {/* ── Newly Discovered Devices ──
                Devices waiting to be added. Its own section, below Current
                Issues (breakage outranks opportunity) and above favourites
                (design/Discovery_Design.md §4.1). Renders null when empty. */}
            <DiscoverySection
                devices={discovered}
                onAdd={onAddDiscovered}
                onDismiss={onDismissDiscovered}
            />

            {/* ── Getting Started ── below what is waiting for an answer, above
                what the person has put on Home themselves. */}
            {gettingStarted}

            {/* ── Favourited Routines ──
                Tiles, not cards. They were full routine cards run by DOUBLE-TAP
                while the modes directly above them were tiles run by HOLD, so
                two rows of home-screen buttons answered to two different
                gestures. One widget now draws both (barTile.jsx) and the hold is
                the only way to fire either. */}
            {routineTiles.length > 0 && (
                <>
                    <div className="grid-section-header font-lg">{t('home.fav_routines')}</div>
                    <TileBar
                        layout="grid"
                        items={routineTiles}
                        dragKey="fav-auto-row"
                        namesSetting="routine_names"
                        onReorder={handleRoutineReorder}
                        onPress={tile => handleAutoRun(tile.key)}
                        onOpenEditor={tile => onOpenRoutineEdit(tile.key)}
                        // ⊖ UNFAVOURITES — it does NOT delete the routine. The
                        // mode bar's badge deletes because a mode lives on that
                        // bar; a favourite is a view of a routine that lives on
                        // the Routines page, and destroying it from a home-screen
                        // corner badge would be a trap.
                        badge={{
                            title:   tile => t('home.unfavorite', { name: tile.label }),
                            onClick: tile => onToggleFavorite?.(tile.key),
                            // The heart, not a minus: the pip draws the thing it
                            // takes away, and the heart is what put the routine
                            // here in the first place (FavoriteButton).
                            glyph:   <FavoriteFilledIcon size={ICON_SIZE_XS} />,
                        }}
                        editGate={COMMANDS.ROUTINE_UPDATE}
                        editTitle={t('home.edit_fav_routines')}
                    />
                </>
            )}

            {/* ── Favourited Notes ──
                The card's ⋮ menu is the Organizer page's (user, 2026-11-29):
                Rename, Favorite, Mark all complete, Share. Still for USING a
                list rather than managing it otherwise — delete or archive the
                card, and move items between lists, on the Organizer page; the
                null handlers below are what take those controls away. */}
            {(showHighPriority || orderedFavNotes.length > 0) && (
                <>
                    <div className="grid-section-header font-lg">{t('home.fav_notes')}</div>
                    {showHighPriority && (
                        <HighPriorityCard
                            items={organizer.highPriority}
                            onItem={organizer.patchItem}
                            onToggleItem={toggleItem}
                            onItemStar={(entry_id, item_id) => organizer.toggleItemField(entry_id, item_id, 'high_priority')}
                            onItemDue={(entry_id, item_id) => setDueFor({ entry_id, item_id })}
                            collapsed={!!organizer.collapsed[HP_COLLAPSE_KEY]}
                            onToggleCollapsed={() => organizer.toggleCollapsed(HP_COLLAPSE_KEY)}
                            focusId={noteFocusId}
                            clearFocus={() => setNoteFocusId(null)}
                        />
                    )}
                    {orderedFavNotes.map((card, index) => (
                        <NoteCard
                            key={card.entry_id}
                            card={card}
                            index={index}
                            cardDnd={notesDrag}
                            canReorderCards={orderedFavNotes.length > 1}
                            cardCount={orderedFavNotes.length}
                            reorderEnabled
                            isOwner={card.owner_user_id === organizer.user_id}
                            onTitle={title => organizer.patchEntry(card.entry_id, { title })}
                            onOpen={card.type === 'text' ? () => onOpenNote?.(card.entry_id) : null}
                            onAddItem={() => {
                                // A collapsed card would never mount the new row to focus it.
                                if (organizer.collapsed[card.entry_id]) organizer.toggleCollapsed(card.entry_id);
                                setNoteFocusId(organizer.addItem(card.entry_id).item_id);
                            }}
                            onMarkAllComplete={() => organizer.patchItems(card.entry_id, items =>
                                completeAll(items, today))}
                            onItem={(item_id, patch) => organizer.patchItem(card.entry_id, item_id, patch)}
                            onToggleItem={item => toggleItem(card.entry_id, item)}
                            onDeleteItems={ids => organizer.deleteItems(card.entry_id, ids)}
                            onArchiveItems={ids => organizer.archiveItems(card.entry_id, ids)}
                            onBlockedArchiveItem={() => showToast?.(t('notes.item_archive_blocked'))}
                            onReorderItems={(from, to) => organizer.reorderItems(card.entry_id, from, to)}
                            onMoveItem={null}
                            onItemDue={item => setDueFor({ entry_id: card.entry_id, item_id: item.item_id })}
                            onShare={() => setShareNoteId(card.entry_id)}
                            onDelete={null}
                            onArchive={null}
                            onItemStar={item_id => organizer.toggleItemField(card.entry_id, item_id, 'high_priority')}
                            favorites={favorites}
                            onToggleFavorite={onToggleFavorite}
                            collapsed={!!organizer.collapsed[card.entry_id]}
                            onToggleCollapsed={() => organizer.toggleCollapsed(card.entry_id)}
                            focusId={noteFocusId}
                            clearFocus={() => setNoteFocusId(null)}
                        />
                    ))}
                    <SheetNoteShare card={shareNoteId ? orderedFavNotes.find(c => c.entry_id === shareNoteId) ?? null : null}
                                    onClose={() => setShareNoteId(null)} />
                </>
            )}

            {/* Outside the section above: removing high priority can empty it
                while the sheet is up. */}
            <ItemDueSheet target={dueFor} snoozeOf={snoozeOf} onClose={() => setDueFor(null)} />

            {/* ── Favourited Devices ── */}
            {orderedFavDevices.length > 0 && (
                <>
                    <div className="grid-section-header font-lg">{t('home.fav_devices')}</div>
                    <div className="fav-list">
                        {orderedFavDevices.map((entry, index) => {
                            const device = entry.device;
                            return (
                            // The drag-reorder row, not a card: DeviceSummary draws its own.
                            <div
                                key={entry.favCid}
                                data-fav-device-row={index}
                                style={devicesDrag.getRowStyle(index)}
                            >
                                <DeviceSummary
                                    device={device}
                                    devices={devices}
                                    serviceCid={entry.serviceCid ?? null}
                                    send={send}
                                    locations={locations}
                                    onControl={() => onControl(device.node_cid, null, isContainer(device) ? device.device_cid : null)}
                                    onOpenService={(svc) => onControl(nodeCidOf(svc.endpoint_cid), svc.endpoint_cid, null)}
                                    favorites={favorites}
                                    onToggleFavorite={null}
                                    reorder={orderedFavDevices.length > 1 ? devicesDrag.reorderFor(index, orderedFavDevices.length) : null}
                                    swipe={swipeFor(device)}
                                />
                            </div>
                            );
                        })}
                    </div>
                </>
            )}

            {/* Asks a favourited routine's question before running it. */}
            {autoRunPrompt}

            {/* Delete confirmation for a card's slide-left. */}
            {removeConfirm}
            {switchOff.ui}

        </main>
    );
}
