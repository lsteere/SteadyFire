// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageDevices.jsx
// ============================================================================
// Renders the home-screen device grid from the server-supplied device list.
// Each device row in the list is one card. A bridge node contributes one
// "bridge" device (is_bridge=1) plus one device per bridged child
// (each carries bridge_cid = the bridge's device_cid).
//
// Sort/filter operate on the device list directly. The "Group Bridged Devices"
// toggle clusters every device that shares a bridge under one container card,
// keyed by the bridge's device_cid (device.is_bridge / device.bridge_cid).

import { useState } from 'react';
import DeviceSummary from '../cards/cardDevice.jsx';
import Header from '../parts/header.jsx';
import DiscoverySection from '../parts/discoverySection.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import BottomSheet, { CLEAR_FILTERS_VALUE, clearFiltersOption } from '../parts/bottomSheet.jsx';
import { COMMANDS, formatPascalCase }   from '../../../shared/Shared.js';
import { deviceLabel, compareLabels } from '../utils/labels.js';
import { nodeCidOf, isOffline, removeBlockReason, STATUS_LABELS } from '../utils/helpers.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import { loadFilters, saveFilters, loadString, saveString } from '../utils/localPrefs.js';
import { useUser }            from '../context/UserContext.js';
import { SortIcon, DeviceIcon, GroupIcon, KitIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useFilterFlash } from '../hooks/useFilterFlash.js';
import FilterButton from '../parts/filterButton.jsx';
import { useT } from '../context/I18nContext.jsx';
// Reuse the event-card tab styling (Devices ⇄ Groups toggle).

function deviceTypeName(device) {
    return formatPascalCase(device.services?.[0]?.endpoint_type_name) ?? '';
}

// Devices-page filter selections are a purely local UI preference: a JSON array
// of prefix-encoded values (loc:/typ:/sts:) in localStorage. Persisted via the
// shared loadFilters/saveFilters helpers (utils/localPrefs.js) — the same ones
// the notes header filters use. Keyed per tab so Devices/Groups keep independent
// selections (Kits has no toolbar).
const _DEVICE_FILTERS_KEY = 'auto_devices_filters';
const _filtersKey = view => `${_DEVICE_FILTERS_KEY}:${view}`;
// Devices' sort is the server-synced `devices_sort` setting (cross-device);
// Groups keeps its own local-only sort so the two tabs never share/clobber.
const _GROUPS_SORT_KEY = 'auto_groups_sort';

// The three tabs, in bar order. Also the render order of their grids.
const _TABS = ['devices', 'groups', 'kits'];

// The glyph each tab is known by elsewhere — the same three the device cards
// badge a group and a kit with (cardDevice.jsx) and the same one the menu puts
// beside Devices. A tab that names a thing and a card that shows one have to
// agree on its picture, or the badge on the card is a fourth thing to learn.
const _TAB_ICONS = { devices: DeviceIcon, groups: GroupIcon, kits: KitIcon };

// The Status filter's buckets, in offer order. Labels come from STATUS_LABELS
// so "Offline" here is the same word the card's Offline label uses — a second
// spelling of a status is how a product ends up with two status vocabularies.
const _STATUS_BUCKETS = [
    { key: 'online',  labelKey: STATUS_LABELS[1] },
    { key: 'offline', labelKey: STATUS_LABELS[2] },
];

// One device card in the grid. Lives at module scope — defined inside
// DevicesPage it would be a new component type on every render, making React
// unmount/remount every card (and refire each control's mount effects, e.g.
// the temperature sensor's telemetry fetch) on every device-list update.
function DeviceCardWrapper({ device, send, locations, favorites, onToggleFavorite, onControl, onProperties, onRemove, showToast }) {
    const { t } = useT();
    const { forDevice } = useSeverity();
    const { level } = forDevice(device);
    // For bridge children the properties screen still keys off the underlying
    // node + the specific bridged endpoint, so we forward both.
    const ep_filter = (device.bridge_cid || device.is_bridge)
        ? device.services?.[0]?.endpoint_cid ?? null
        : null;
    // Groups and kits have no node_cid — navigate by their device_cid instead.
    const group_cid = (device.is_group || device.is_kit) ? device.device_cid : null;
    // Some devices can't be removed from here at all — a bridged child, or a
    // protocol that doesn't own its own pairing. Swiping one explains why
    // instead of walking it through a confirm dialog that would then fail.
    const blocked = removeBlockReason(device);

    // The gestures are HANDED TO the card rather than wrapped around it: which
    // region means the device and which means one service depends on the card's
    // shape, and only cardDevice.jsx knows that shape. Wrapping from out here
    // would either re-derive its container/bridge/single rules (a second copy of
    // the rule, free to drift) or put one gesture over the whole card and lose
    // the distinction entirely.
    const swipe = {
        onDelete: blocked
            ? () => showToast?.(t(blocked, { protocol: device.protocol }))
            : () => onRemove(device),
        // Both levels flip through the same command; the cid decides which.
        onToggleDevice: () => send(COMMANDS.DEVICE_TOGGLE, {
            node_cid: device.node_cid, enabled: device.enabled === 0 ? 1 : 0,
        }).catch(() => {}),
        onToggleService: (svc) => send(COMMANDS.DEVICE_TOGGLE, {
            endpoint_cid: svc.endpoint_cid, enabled: svc.enabled === 0 ? 1 : 0,
        }).catch(() => {}),
        // Slide-left on a SERVICE row. A service is not a thing that can be
        // removed — only the device it belongs to is — but refusing to move was
        // read as the gesture being broken rather than the action being wrong,
        // and now that a row has to be HELD before it slides, the user has
        // already been told the row is live. So it slides, and spends the commit
        // saying where the real action lives. Same shape as `blocked` above.
        onDeleteServiceBlocked: () => showToast?.(t('devices.service_not_removable')),
        // Slide-right on a GROUP or KIT header. There is no collective out-of-
        // service flag to set — members carry their own — so the slide spends
        // itself naming where that flag lives, rather than refusing to move.
        onDisableContainerBlocked: () => showToast?.(
            t(device.is_kit ? 'devices.kit_not_disablable' : 'devices.group_not_disablable')),
    };

    return (
        <div className="card" data-severity={level || undefined}>
            <DeviceSummary
                device={device}
                send={send}
                locations={locations}
                swipe={swipe}
                onControl={() => onControl(device.node_cid, ep_filter, group_cid)}
                onProperties={() => onProperties(device.node_cid, ep_filter, group_cid)}
                onOpenService={(svc) => onControl(nodeCidOf(svc.endpoint_cid), svc.endpoint_cid, null)}
                favorites={favorites}
                onToggleFavorite={onToggleFavorite}
            />
        </div>
    );
}

// ============================================================================
// DeviceTab — ONE tab: its own grid element, its own sort/filter state.
// ============================================================================
// ★ THE MECHANISM. Devices/Groups/Kits used to share a single
// <main className="card-grid"> whose CHILDREN were swapped on every tab change,
// plus one shared set of sort/filter state that a useEffect reloaded from
// storage each time `view` changed. Two different things were being smuggled
// through one set of variables, and the seams showed:
//
//   · The CSS multi-column layer does not fully invalidate when its children
//     change underneath it, so the shorter tabs inherited stale column
//     fragments — the previous tab's content scrolling in the vacated area, a
//     phantom right-edge column, an intermittent scrollbar. `key={view}` was
//     added to force a remount, which is a workaround admitting the element
//     should never have been shared in the first place.
//   · Tab state round-tripped through localStorage on every switch, so a tab's
//     sort and filters were only as good as that reload.
//
// Now each tab OWNS an element that no other tab ever touches, and owns its
// state for the lifetime of the page. Inactive tabs are `hidden` rather than
// unmounted: display:none destroys the layout box entirely, so becoming visible
// computes a fresh one — a stronger guarantee than a React remount, which
// reuses the same position in the tree. It also keeps each tab's scroll
// position and filter selections alive without persisting them on every switch.
//
// ⚠ Do not "optimise" this back to one grid with swapped children. That is the
// shape the bug lives in.
function DeviceTab({
    view, active, open, devices, locations, send, settings, updateSetting,
    favorites, onToggleFavorite, onControl, onProperties, onRemove, showToast,
    discovered, onAddDiscovered, onDismissDiscovered,
}) {
    const { t } = useT();
    const sortLabel = (opt) => t(`devices.sort_${opt}`);

    // ── Per-tab state ────────────────────────────────────────────────────────
    // Seeded ONCE from storage. There is no reload-on-switch effect any more,
    // because nothing about this tab is ever handed to another one.
    const savedSort = view === 'devices' ? (settings?.devices_sort ?? 'name') : loadString(_GROUPS_SORT_KEY, 'name');
    const [sortBy,     setSortBy]     = useState(savedSort);
    const [sortOpen,   setSortOpen]   = useState(false);
    const [filterOpen, setFilterOpen] = useState(false);
    const [selectedLocations, setSelectedLocations] = useState(
        () => new Set(loadFilters(_filtersKey(view)).filter(v => v.startsWith('loc:')).map(v => v.slice(4))));
    const [selectedTypes,     setSelectedTypes]     = useState(
        () => new Set(loadFilters(_filtersKey(view)).filter(v => v.startsWith('typ:')).map(v => v.slice(4))));
    // Status = online/offline. Stored as the _STATUS_BUCKETS keys, not display
    // text, so a language change can't orphan a persisted selection the way the
    // location/type names (which ARE the data) legitimately can.
    const [selectedStatuses,  setSelectedStatuses]  = useState(
        () => new Set(loadFilters(_filtersKey(view)).filter(v => v.startsWith('sts:')).map(v => v.slice(4))));

    // Persist the chosen sort: Devices syncs to the server setting (cross-device),
    // Groups/Kits keep a local-only one so the two never clobber each other.
    function changeSort(opt) {
        setSortBy(opt);
        setSortOpen(false);
        if (view === 'devices') {
            if (updateSetting && opt !== settings?.devices_sort) updateSetting('devices_sort', opt).catch(() => {});
        } else {
            saveString(_GROUPS_SORT_KEY, opt);
        }
    }

    // ── Filter categories ────────────────────────────────────────────────────
    // Every filter category, keyed by its storage prefix. ONE place that knows
    // what the categories are: persistence, the selected-value list, the count
    // and the toggle all read this map, so a fourth category is a line here
    // (plus its options and its line in the filter predicate) rather than an
    // edit to four near-identical functions.
    const categories = {
        loc: [selectedLocations, setSelectedLocations],
        typ: [selectedTypes,     setSelectedTypes],
        sts: [selectedStatuses,  setSelectedStatuses],
    };

    // Selected values, prefix-encoded — the form the bottom sheet and
    // localStorage both use. Prefixes are 3 chars + ':'.
    const filterValues = Object.entries(categories)
        .flatMap(([kind, [selected]]) => [...selected].map(n => `${kind}:${n}`));

    const activeFilterCount = filterValues.length;

    const filterFlashing = useFilterFlash(open && active, activeFilterCount > 0);

    // Location/Bridged sorts only apply to the Devices tab. If that's the saved
    // default while this is Groups/Kits, fall back to name so the toolbar label
    // and section headers never reference an option the sheet doesn't offer.
    const effectiveSort = (view !== 'devices' && (sortBy === 'location' || sortBy === 'bridged')) ? 'name' : sortBy;

    // -------------------------------------------------------------------------
    // Sort + filter helpers
    // -------------------------------------------------------------------------

    const getLocationPath = location_id => {
        const parts = [];
        let current = locations?.find(l => l.location_id === location_id);
        while (current) {
            parts.unshift(current.name);
            current = locations?.find(l => l.location_id === current.parent_id);
        }
        return parts.length > 0 ? parts.join('.') : '￿';
    };

    const getLocationName = device => getLocationPath(device.location_id);

    // Section grouping for the "Bridged" sort. A bridge device and its children
    // share one section keyed by the bridge's name; everything else is "Not Bridged".
    const getBridgeName = device => {
        if (device.is_bridge) return deviceLabel(device);
        if (device.bridge_cid) {
            const bridge = devices.find(d => d.device_cid === device.bridge_cid);
            return bridge ? deviceLabel(bridge) : t('devices.bridge_fallback');
        }
        return null;  // not bridged
    };
    // Sort key — push "Not Bridged" devices to the end (same convention as location).
    const getBridgeSortKey = device => getBridgeName(device) ?? '￿';

    // Collect unique locations and types from all devices (before filtering)
    const availableLocations = [...new Map(
        devices
            .map(d => ({ name: getLocationName(d) }))
            .filter(d => d.name !== '￿')
            .map(d => [d.name, d.name])
    ).values()].sort((a, b) => a.localeCompare(b));

    const availableTypes = [...new Set(
        devices.map(deviceTypeName).filter(Boolean)
    )].sort((a, b) => a.localeCompare(b));

    // A bucket is offered only when this tab actually holds one — the same rule
    // location and type follow. Offering "Offline" when everything is online
    // would only ever empty the grid.
    const statusOf = device => isOffline(device) ? 'offline' : 'online';
    const availableStatuses = _STATUS_BUCKETS.filter(b => devices.some(d => statusOf(d) === b.key));

    // Sort
    const sortedDevices = [...devices].sort((a, b) => {
        if (effectiveSort === 'location') {
            const loc = getLocationName(a).localeCompare(getLocationName(b));
            if (loc !== 0) return loc;
        } else if (effectiveSort === 'type') {
            const type = deviceTypeName(a).localeCompare(deviceTypeName(b));
            if (type !== 0) return type;
        } else if (effectiveSort === 'bridged') {
            // A bridge is itself a device, so its key is a device label and can
            // carry the auto marker — compareLabels, not a raw compare.
            const bridge = compareLabels(getBridgeSortKey(a), getBridgeSortKey(b));
            if (bridge !== 0) return bridge;
            // Within a bridge group, the bridge device sorts ahead of its children.
            if (a.is_bridge !== b.is_bridge) return a.is_bridge ? -1 : 1;
        }
        return compareLabels(deviceLabel(a), deviceLabel(b));
    });

    // Filter — AND between categories, OR within each category
    const filteredDevices = sortedDevices.filter(device => {
        if (selectedLocations.size > 0 && !selectedLocations.has(getLocationName(device))) return false;
        if (selectedTypes.size > 0     && !selectedTypes.has(deviceTypeName(device)))      return false;
        if (selectedStatuses.size > 0  && !selectedStatuses.has(statusOf(device)))         return false;
        return true;
    });

    // Persist every category as one flat prefix-encoded array — the same
    // encoding filterValues uses for the bottom sheet. `overrides` carries the
    // set a toggle just built, since its state hasn't landed yet.
    function persistFilters(overrides = {}) {
        saveFilters(_filtersKey(view), Object.entries(categories).flatMap(
            ([kind, [selected]]) => [...(overrides[kind] ?? selected)].map(n => `${kind}:${n}`)));
    }

    function toggleFilter(kind, name) {
        const setter = categories[kind]?.[1];
        if (!setter) return;
        setter(prev => {
            const next = new Set(prev);
            next.has(name) ? next.delete(name) : next.add(name);
            persistFilters({ [kind]: next });
            return next;
        });
    }

    function clearFilters() {
        for (const [, setter] of Object.values(categories)) setter(new Set());
        saveFilters(_filtersKey(view), []);
    }

    // ── Filter bottom-sheet model ────────────────────────────────────────────
    // One flat multi-select list with category headers (Status / Type /
    // Location) and a Clear Filters action at the top. Values are prefix-encoded
    // so a single onSelect can route a tap to the right category. A container
    // carries no location of its own, so the Location section simply has no
    // options on the Groups/Kits tabs and drops out.
    const filterOptions = [
        ...clearFiltersOption(activeFilterCount > 0),
        ...(availableStatuses.length  ? [{ header: true, label: t('devices.filter_status')   }, ...availableStatuses.map(b => ({ value: `sts:${b.key}`, label: t(b.labelKey) }))] : []),
        ...(availableTypes.length     ? [{ header: true, label: t('devices.filter_type')     }, ...availableTypes.map(n => ({ value: `typ:${n}`, label: n }))]     : []),
        ...(availableLocations.length ? [{ header: true, label: t('devices.filter_location') }, ...availableLocations.map(n => ({ value: `loc:${n}`, label: n }))] : []),
    ];

    function handleFilterSelect(val) {
        if (val === CLEAR_FILTERS_VALUE) { clearFilters(); return; }
        toggleFilter(val.slice(0, 3), val.slice(4));
    }

    // -------------------------------------------------------------------------
    // Render list — flat list of device cards, with section headers injected
    // when sorting by Location, Type or Bridged.
    // -------------------------------------------------------------------------
    let renderItems = filteredDevices.map(d => ({ type: 'card', key: d.device_cid, device: d }));

    if (effectiveSort !== 'name') {
        const getSectionLabel = (item) => {
            if (effectiveSort === 'location') {
                return locations?.find(l => l.location_id === item.device.location_id)?.name ?? t('devices.unassigned');
            }
            if (effectiveSort === 'bridged') {
                return getBridgeName(item.device) ?? t('devices.not_bridged');
            }
            return deviceTypeName(item.device) || t('devices.unknown');
        };
        const sectioned = [];
        let lastLabel = null;
        for (const item of renderItems) {
            const label = getSectionLabel(item);
            if (label !== lastLabel) {
                sectioned.push({ type: 'header', key: `header-${label}`, label });
                lastLabel = label;
            }
            sectioned.push(item);
        }
        renderItems = sectioned;
    }

    const emptyTitle = view === 'groups' ? t('devices.empty_groups') : view === 'kits' ? t('devices.empty_kits') : t('devices.empty_title');
    const emptyHint  = view === 'groups' ? t('devices.empty_groups_hint') : view === 'kits' ? t('devices.empty_kits_hint') : t('devices.empty_hint');

    return (<>
        {/* ★ This tab's grid, and no other tab's. `hidden` (display:none) rather
            than unmounting: the layout box is destroyed while hidden and rebuilt
            on show, so the multi-column layer never carries state across a
            switch — and the tab keeps its scroll position. */}
        <main className="card-grid" hidden={!active}>
            {view !== 'kits' && (
            <div className="grid-toolbar">
                <button
                    className="drawer-toggle"
                    onClick={() => { setSortOpen(true); setFilterOpen(false); }}
                    title={t('devices.sort')}
                >
                    <SortIcon />{` = ${sortLabel(effectiveSort)}`}
                </button>

                <FilterButton
                    count={activeFilterCount}
                    flashing={filterFlashing}
                    className={`drawer-toggle${activeFilterCount > 0 ? ' active' : ''}`}
                    onClick={() => { setFilterOpen(true); setSortOpen(false); }}
                />
            </div>
            )}

            {/* New Devices — waiting to be added — at the top of the Devices
                list (design/Discovery_Design.md §4.1). Devices tab only: a
                commissionable node is a device, not a group or kit. */}
            {view === 'devices' && (
                <DiscoverySection
                    devices={discovered}
                    onAdd={onAddDiscovered}
                    onDismiss={onDismissDiscovered}
                />
            )}

            {renderItems.length === 0 ? (
                <div className="empty-state">
                    <h2>{emptyTitle}</h2>
                    <p>{emptyHint}</p>
                </div>
            ) : renderItems.map(item => (
                item.type === 'header'
                    ? <div key={item.key} className="grid-section-header font-lg">{item.label}</div>
                    : <DeviceCardWrapper
                        key={item.key}
                        device={item.device}
                        send={send}
                        locations={locations}
                        favorites={favorites}
                        onToggleFavorite={onToggleFavorite}
                        onControl={onControl}
                        onProperties={onProperties}
                        onRemove={onRemove}
                        showToast={showToast}
                    />
            ))}
        </main>

        {/* Overlays live OUTSIDE the grid. They portal to <body> anyway, so
            nesting them among the cards only ever made them look like grid
            children to the next person reading this. */}
        <BottomSheet
            open={sortOpen}
            title={t('devices.sort_by')}
            options={['name', 'type', ...(view === 'devices' ? ['location', 'bridged'] : [])].map(opt => ({
                value: opt,
                label: sortLabel(opt),
            }))}
            value={effectiveSort}
            onSelect={changeSort}
            onClose={() => setSortOpen(false)}
        />

        <BottomSheet
            open={filterOpen}
            title={t('common.filter')}
            options={filterOptions}
            multiSelect
            values={filterValues}
            onSelect={handleFilterSelect}
            onClose={() => setFilterOpen(false)}
            searchable
            showCancel={false}
        />
    </>);
}

// Registry table → the words the user knows those rows by. A table absent here
// is not listed: this exists to tell the user what they are about to lose, and
// a raw table name does not do that.
const DISCARD_LABELS = {
    cluster_group_member: 'discard.cluster_group_member',
    kit_member:           'discard.kit_member',
    user_favorites:       'discard.user_favorites',
    timer:                'discard.timer',
    service_settings:     'discard.service_settings',
    service_interlock:    'discard.service_interlock',
};

export default function DevicesPage({ open, onClose, devices, connected, onControl, onProperties, send, locations, favorites, onToggleFavorite, onAddDevice, onNewGroup, onNewKit, showToast, discovered, onAddDiscovered, onDismissDiscovered }) {
    if (!open) return null;
    const { settings, updateSetting } = useUser();
    const { t } = useT();
    // Devices and Groups live on separate tabs of this page.
    const [view,              setView]              = useState('devices');

    // The Add (+) button is tab-aware: the active tab already expresses what the
    // user wants to create, so we skip the picklist and invoke the matching
    // handler directly (Devices → commission, Groups → new group, Kits → new kit).
    const addAction = view === 'groups' ? onNewGroup : view === 'kits' ? onNewKit : onAddDevice;

    // ── Device removal (swipe-to-remove + confirm) ──────────────────────────────
    // Probe with force:false to learn which Watches/Routines break, show the same
    // confirm dialog the detail page used, then remove with force:true. Groups go
    // through GROUP_DELETE; real devices/bridges through NODE_REMOVE. The list
    // refreshes itself on the resulting DEVICE_REMOVED / DEVICE_LIST_CHANGED event.
    const [removeTarget,      setRemoveTarget]      = useState(null);
    const [removeImpacts,     setRemoveImpacts]     = useState({ watches: [], routines: [], discards: [], superseded_by: null });
    const [removeProbing,     setRemoveProbing]     = useState(false);
    const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);

    async function requestRemove(device) {
        if (!device || removeProbing) return;
        setRemoveTarget(device);
        setRemoveProbing(true);
        try {
            const result = device.is_group
                ? await send(COMMANDS.GROUP_DELETE, { cluster_group_cid: device.device_cid, force: false })
                : device.is_kit
                ? await send(COMMANDS.KIT_DELETE,   { kit_cid: device.device_cid, force: false })
                : await send(COMMANDS.NODE_REMOVE,  { node_cid: device.node_cid, force: false });
            setRemoveImpacts({
                watches:       result.watches  || [],
                routines:      result.routines || [],
                // What removal DELETES, as opposed to what it merely flags. The
                // probe used to report only the survivors.
                discards:      result.discards || [],
                superseded_by: result.superseded_by || null,
            });
        } catch {
            setRemoveImpacts({ watches: [], routines: [], discards: [], superseded_by: null });
        } finally {
            setRemoveProbing(false);
            setRemoveConfirmOpen(true);
        }
    }

    async function confirmRemove() {
        setRemoveConfirmOpen(false);
        const device = removeTarget;
        if (!device) return;
        try {
            if (device.is_group) {
                await send(COMMANDS.GROUP_DELETE, { cluster_group_cid: device.device_cid, force: true });
            } else if (device.is_kit) {
                await send(COMMANDS.KIT_DELETE,   { kit_cid: device.device_cid, force: true });
            } else {
                await send(COMMANDS.NODE_REMOVE,  { node_cid: device.node_cid, force: true });
            }
            showToast?.(t('devices.removed', { name: deviceLabel(device) }));
        } catch (err) {
            showToast?.(t('devices.remove_failed', { error: err.message }));
        } finally {
            setRemoveTarget(null);
        }
    }

    // Devices, Groups, and Kits are mutually exclusive tabs. Split the source
    // list ONCE, here, and hand each tab only its own slice — the distinction is
    // carried by device.is_group / device.is_kit (synthetic containers vs real
    // devices). Every tab is rendered; DeviceTab hides the inactive ones.
    const fullList = devices || [];
    const listFor  = {
        devices: fullList.filter(d => !d.is_group && !d.is_kit),
        groups:  fullList.filter(d =>  d.is_group),
        kits:    fullList.filter(d =>  d.is_kit),
    };

    // Tab bar — shown on every render branch (mirrors the event-card tabs).
    function renderTabs() {
        return (
            <div className="tab-bar" role="tablist">
                {_TABS.map(k => {
                    const Icon = _TAB_ICONS[k];
                    return (
                        <button
                            key={k}
                            role="tab"
                            aria-selected={view === k}
                            className={`tab tab-lg ${view === k ? 'tab-active' : ''}`}
                            onClick={() => setView(k)}
                        >
                            {/* A row inside the button, because .tab itself is a
                                COLUMN — the service tabs on the device page stack
                                a name over a caption in it. Without the wrapper
                                the glyph lands above the word instead of beside
                                it. */}
                            <span className="row gap-xs">
                                <Icon size={ICON_SIZE_SM} />
                                {t(`devices.tab_${k}`)}
                            </span>
                        </button>
                    );
                })}
            </div>
        );
    }

    if (fullList.length === 0) {
        return (
            <div className="drawer-container--fullscreen">
                <Header title={t('devices.title')} onClose={onClose} onAdd={addAction ? () => addAction() : undefined} />
                {renderTabs()}
                <main className="card-grid">
                    <div className="empty-state">
                        {connected
                            ? <><h2>{t('devices.empty_title')}</h2><p>{t('devices.empty_hint')}</p></>
                            : <h2>{t('devices.not_connected')}</h2>
                        }
                    </div>
                </main>
            </div>
        );
    }

    return (
        <div className="drawer-container--fullscreen">
        <Header title={t('devices.title')} onClose={onClose} onAdd={addAction ? () => addAction() : undefined} />
        {renderTabs()}

        {/* ★ One grid element per tab, each owned by that tab for the life of the
            page — never shared, never handed to another tab's content. DeviceTab
            hides the inactive ones with `hidden`. This replaced a single <main>
            whose children were swapped on every switch plus a `key={view}` to
            force it to re-lay-out; see the note on DeviceTab for why that shape
            kept producing stale column fragments. */}
        {_TABS.map(v => (
            <DeviceTab
                key={v}
                view={v}
                active={view === v}
                open={open}
                devices={listFor[v]}
                locations={locations}
                send={send}
                settings={settings}
                updateSetting={updateSetting}
                favorites={favorites}
                onToggleFavorite={onToggleFavorite}
                onControl={onControl}
                onProperties={onProperties}
                onRemove={requestRemove}
                showToast={showToast}
                discovered={discovered}
                onAddDiscovered={onAddDiscovered}
                onDismissDiscovered={onDismissDiscovered}
            />
        ))}


        {/* Remove confirmation — same wording/dialog the detail page used. */}
        <ModalConfirm
            open={removeConfirmOpen}
            title={removeTarget?.is_group ? t('devices.delete_group_title') : removeTarget?.is_kit ? t('devices.delete_kit_title') : t('devices.remove_device_title')}
            body={(() => {
                const tgt = removeTarget;
                if (!tgt) return '';
                const impactStyle = { marginTop: 'var(--space-md)', fontSize: 'var(--font-size-md)', color: 'var(--text-muted)' };
                const memberCount = tgt.services?.length ?? 0;
                return (
                    <>
                        {tgt.is_group ? (
                            <p>
                                {t('devices.delete_group_q1')}<strong>{tgt.name}</strong>
                                {memberCount > 0 ? ' ' + t('devices.group_members', { count: memberCount }) : ''}
                                {t('devices.delete_group_q2')}
                            </p>
                        ) : tgt.is_kit ? (
                            <p>
                                {t('devices.delete_kit_q1')}<strong>{deviceLabel(tgt)}</strong>
                                {t('devices.delete_kit_q2')}
                            </p>
                        ) : (
                            <p>
                                {t('devices.remove_device_q1')}<strong>{deviceLabel(tgt)}</strong>{t('devices.remove_device_q2')}
                            </p>
                        )}
                        {removeImpacts.watches?.length > 0 && (
                            <div style={impactStyle}>
                                <p><strong>{t('devices.watches_break')}</strong></p>
                                <ul>{removeImpacts.watches.map(x => <li key={x.watch_cid}>{x.name}</li>)}</ul>
                            </div>
                        )}
                        {removeImpacts.routines?.length > 0 && (
                            <div style={impactStyle}>
                                <p><strong>{t('devices.routines_break')}</strong></p>
                                <ul>{removeImpacts.routines.map(x => <li key={x.routine_cid}>{x.name}</li>)}</ul>
                            </div>
                        )}
                        {/* ★ What removal DELETES. Watches and routines above are
                            only flagged and can be re-pointed; everything here is
                            gone for good, and the dialog used to be silent about
                            all of it. Tables with no name of their own are left
                            out — a line reading "watch_source: 2" tells nobody
                            anything. */}
                        {removeImpacts.discards?.length > 0 && (
                            <div style={impactStyle}>
                                <p><strong>{t('devices.remove_discards')}</strong></p>
                                <ul>
                                    {removeImpacts.discards
                                        .filter(d => DISCARD_LABELS[d.table])
                                        .map(d => <li key={d.table}>{t(DISCARD_LABELS[d.table])}</li>)}
                                </ul>
                            </div>
                        )}
                        {/* The alternative, offered where the loss is described:
                            if this device's identity is already on a live node,
                            Remove is almost certainly the wrong button. */}
                        {removeImpacts.superseded_by && (
                            <div style={impactStyle}>
                                <p>{t('devices.remove_superseded', { name: removeImpacts.superseded_by.name || '' })}</p>
                            </div>
                        )}
                    </>
                );
            })()}
            confirmLabel={(removeTarget?.is_group || removeTarget?.is_kit) ? t('common.delete') : t('devices.remove')}
            danger
            onConfirm={confirmRemove}
            onCancel={() => { setRemoveConfirmOpen(false); setRemoveTarget(null); }}
        />
        </div>
    );
}