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

import { useState, useEffect } from 'react';
import DeviceSummary from './cardDevice.jsx';
import Header from './_header.jsx';
import DiscoverySection from './_discoverySection.jsx';
import SwipeRow from './_swipeRow.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import BottomSheet, { CLEAR_FILTERS_VALUE, clearFiltersOption } from './_bottomSheet.jsx';
import { COMMANDS, formatPascalCase }   from '../../../shared/Shared.js';
import { deviceLabel, nodeCidOf } from '../utils/helpers.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import { loadFilters, saveFilters, loadString, saveString } from '../utils/localPrefs.js';
import { useUser }            from '../context/UserContext.js';
import { SortIcon } from '../utils/Icons.jsx';
import { useFilterFlash } from '../hooks/useFilterFlash.js';
import FilterButton from './_filterButton.jsx';
import { useT } from '../context/I18nContext.jsx';
// Reuse the event-card tab styling (Devices ⇄ Groups toggle).
import styles from './pageServiceDetail.module.css';

function deviceTypeName(device) {
    return formatPascalCase(device.services?.[0]?.endpoint_type_name) ?? '';
}

// Devices-page filter selections are a purely local UI preference: a JSON array
// of prefix-encoded values (grp:/loc:/typ:) in localStorage. Persisted via the
// shared loadFilters/saveFilters helpers (utils/localPrefs.js) — the same ones
// the notes header filters use. Keyed per tab so Devices/Groups keep independent
// selections (Kits has no toolbar).
const _DEVICE_FILTERS_KEY = 'auto_devices_filters';
const _filtersKey = view => `${_DEVICE_FILTERS_KEY}:${view}`;
// Devices' sort is the server-synced `devices_sort` setting (cross-device);
// Groups keeps its own local-only sort so the two tabs never share/clobber.
const _GROUPS_SORT_KEY = 'auto_groups_sort';

// One device card in the grid. Lives at module scope — defined inside
// DevicesPage it would be a new component type on every render, making React
// unmount/remount every card (and refire each control's mount effects, e.g.
// the temperature sensor's telemetry fetch) on every device-list update.
function DeviceCardWrapper({ device, send, locations, favorites, onToggleFavorite, onControl, onProperties, onRemove, showToast }) {
    const { t } = useT();
    const { forDevice } = useSeverity();
    const { level, kind } = forDevice(device);
    // For bridge children the properties screen still keys off the underlying
    // node + the specific bridged endpoint, so we forward both.
    const ep_filter = (device.bridge_cid || device.is_bridge)
        ? device.services?.[0]?.endpoint_cid ?? null
        : null;
    // Groups and kits have no node_cid — navigate by their device_cid instead.
    const group_cid = (device.is_group || device.is_kit) ? device.device_cid : null;
    // Bridged children can't be removed individually (see BRIDGED_CHILD_MSG);
    // swiping one explains why instead of deleting.
    const isBridgedChild = !!device.bridge_cid && !device.is_bridge;
    return (
        <div className="card" data-severity={level || undefined} data-kind={level ? kind : undefined}>
            <SwipeRow onDelete={isBridgedChild
                ? () => showToast?.(t('devices.bridged_child_msg'))
                : () => onRemove(device)}>
                <DeviceSummary
                    device={device}
                    send={send}
                    locations={locations}
                    onControl={() => onControl(device.node_cid, ep_filter, group_cid)}
                    onProperties={() => onProperties(device.node_cid, ep_filter, group_cid)}
                    onOpenService={(svc) => onControl(nodeCidOf(svc.endpoint_cid), svc.endpoint_cid, null)}
                    favorites={favorites}
                    onToggleFavorite={onToggleFavorite}
                />
            </SwipeRow>
        </div>
    );
}

export default function DevicesPage({ open, onClose, devices, connected, onControl, onProperties, send, locations, favorites, onToggleFavorite, onAddDevice, onNewGroup, onNewKit, showToast, discovered, onAddDiscovered, onDismissDiscovered }) {
    if (!open) return null;
    const { settings, updateSetting } = useUser();
    const { t } = useT();
    // Local sort-label helper: name/location/type/bridged → translated label.
    const sortLabel = (opt) => t(`devices.sort_${opt}`);
    const [sortBy,            setSortBy]            = useState(settings?.devices_sort ?? 'name');
    const [sortOpen,          setSortOpen]          = useState(false);
    const [filterOpen,        setFilterOpen]        = useState(false);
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
    const [removeImpacts,     setRemoveImpacts]     = useState({ watches: [], routines: [] });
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
            setRemoveImpacts({ watches: result.watches || [], routines: result.routines || [] });
        } catch {
            setRemoveImpacts({ watches: [], routines: [] });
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

    // The saved sort for a tab: Devices reads the server-synced default; Groups
    // (and Kits, which has no toolbar) read the local-only Groups sort.
    const savedSortFor = v => v === 'devices' ? (settings?.devices_sort ?? 'name') : loadString(_GROUPS_SORT_KEY, 'name');

    // Persist the chosen sort order for the active tab only.
    function changeSort(opt) {
        setSortBy(opt);
        setSortOpen(false);
        if (view === 'devices') {
            if (updateSetting && opt !== settings?.devices_sort) updateSetting('devices_sort', opt).catch(() => {});
        } else {
            saveString(_GROUPS_SORT_KEY, opt);
        }
    }
    // Recall the saved filter selections for the active tab (prefix-encoded array
    // → location/type Sets). Initial view is always 'devices'.
    const [selectedLocations, setSelectedLocations] = useState(() => new Set(loadFilters(_filtersKey(view)).filter(v => v.startsWith('loc:')).map(v => v.slice(4))));
    const [selectedTypes,     setSelectedTypes]     = useState(() => new Set(loadFilters(_filtersKey(view)).filter(v => v.startsWith('typ:')).map(v => v.slice(4))));

    // On tab switch, reload that tab's own sort + filter selections so each tab
    // shows and persists only its own settings.
    useEffect(() => {
        setSortBy(savedSortFor(view));
        const saved = loadFilters(_filtersKey(view));
        setSelectedLocations(new Set(saved.filter(v => v.startsWith('loc:')).map(v => v.slice(4))));
        setSelectedTypes(new Set(saved.filter(v => v.startsWith('typ:')).map(v => v.slice(4))));
    }, [view]);

    // Flash the filter icon on open when persisted filters are already active.
    const filterFlashing = useFilterFlash(open,
        selectedLocations.size + selectedTypes.size > 0);

    // Devices, Groups, and Kits are mutually exclusive tabs; split the source
    // list and operate on the active tab only. The distinction is carried by
    // device.is_group / device.is_kit (synthetic containers vs real devices).
    const fullList    = devices || [];
    const devicesOnly = fullList.filter(d => !d.is_group && !d.is_kit);
    const groupsOnly  = fullList.filter(d =>  d.is_group);
    const kitsOnly    = fullList.filter(d =>  d.is_kit);
    const deviceList  = view === 'groups' ? groupsOnly : view === 'kits' ? kitsOnly : devicesOnly;

    // Location/Bridged sorts only apply to the Devices tab. If that's the saved
    // default while the Groups/Kits tab is active, fall back to name so the
    // toolbar label and section headers never reference an option the sheet
    // doesn't offer.
    const effectiveSort = (view !== 'devices' && (sortBy === 'location' || sortBy === 'bridged')) ? 'name' : sortBy;

    // Tab bar — shown on every render branch (mirrors the event-card tabs).
    function renderTabs() {
        return (
            <div className={styles.tabBar}>
                <button
                    className={`${styles.tab} ${styles.tabLg} ${view === 'devices' ? 'tab-active' : ''}`}
                    onClick={() => setView('devices')}
                >{t('devices.tab_devices')}</button>
                <button
                    className={`${styles.tab} ${styles.tabLg} ${view === 'groups' ? 'tab-active' : ''}`}
                    onClick={() => setView('groups')}
                >{t('devices.tab_groups')}</button>
                <button
                    className={`${styles.tab} ${styles.tabLg} ${view === 'kits' ? 'tab-active' : ''}`}
                    onClick={() => setView('kits')}
                >{t('devices.tab_kits')}</button>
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
        return parts.length > 0 ? parts.join('.') : '\uffff';
    };

    const getLocationName = device => getLocationPath(device.location_id);

    // Section grouping for the "Bridged" sort. A bridge device and its children
    // share one section keyed by the bridge's name; everything else is "Not Bridged".
    const getBridgeName = device => {
        if (device.is_bridge) return deviceLabel(device);
        if (device.bridge_cid) {
            const bridge = deviceList.find(d => d.device_cid === device.bridge_cid);
            return bridge ? deviceLabel(bridge) : t('devices.bridge_fallback');
        }
        return null;  // not bridged
    };
    // Sort key — push "Not Bridged" devices to the end (same convention as location).
    const getBridgeSortKey = device => getBridgeName(device) ?? '￿';

    // Collect unique locations and types from all devices (before filtering)
    const availableLocations = [...new Map(
        deviceList
            .map(d => ({ name: getLocationName(d) }))
            .filter(d => d.name !== '\uffff')
            .map(d => [d.name, d.name])
    ).values()].sort((a, b) => a.localeCompare(b));

    const availableTypes = [...new Set(
        deviceList.map(deviceTypeName).filter(Boolean)
    )].sort((a, b) => a.localeCompare(b));

    // Sort
    const sortedDevices = [...deviceList].sort((a, b) => {
        if (effectiveSort === 'location') {
            const loc = getLocationName(a).localeCompare(getLocationName(b));
            if (loc !== 0) return loc;
        } else if (effectiveSort === 'type') {
            const type = deviceTypeName(a).localeCompare(deviceTypeName(b));
            if (type !== 0) return type;
        } else if (effectiveSort === 'bridged') {
            const bridge = getBridgeSortKey(a).localeCompare(getBridgeSortKey(b));
            if (bridge !== 0) return bridge;
            // Within a bridge group, the bridge device sorts ahead of its children.
            if (a.is_bridge !== b.is_bridge) return a.is_bridge ? -1 : 1;
        }
        return deviceLabel(a).localeCompare(deviceLabel(b));
    });

    // Filter — AND between categories, OR within each category
    const filteredDevices = sortedDevices.filter(device => {
        if (selectedLocations.size > 0 && !selectedLocations.has(getLocationName(device))) return false;
        if (selectedTypes.size > 0     && !selectedTypes.has(deviceTypeName(device)))      return false;
        return true;
    });

    const activeFilterCount = selectedLocations.size + selectedTypes.size;

    // Persist the filter categories as one prefix-encoded array — the same
    // encoding used by filterValues below for the bottom sheet.
    function persistFilters(locations, types) {
        saveFilters(_filtersKey(view), [
            ...[...locations].map(n => `loc:${n}`),
            ...[...types].map(n => `typ:${n}`),
        ]);
    }

    function toggleLocation(name) {
        setSelectedLocations(prev => {
            const next = new Set(prev);
            next.has(name) ? next.delete(name) : next.add(name);
            persistFilters(next, selectedTypes);
            return next;
        });
    }

    function toggleType(name) {
        setSelectedTypes(prev => {
            const next = new Set(prev);
            next.has(name) ? next.delete(name) : next.add(name);
            persistFilters(selectedLocations, next);
            return next;
        });
    }

    function clearFilters() {
        setSelectedLocations(new Set());
        setSelectedTypes(new Set());
        saveFilters(_filtersKey(view), []);
    }

    // ── Filter bottom-sheet model ────────────────────────────────────────────
    // One flat multi-select list with category headers (Group / Location / Type)
    // and a Clear Filters action at the top. Values are prefix-encoded so a single
    // onSelect can route a tap to the right category. Prefixes are 3 chars + ':'.
    const filterOptions = [
        ...clearFiltersOption(activeFilterCount > 0),
        ...(availableLocations.length ? [{ header: true, label: t('devices.filter_location') }, ...availableLocations.map(n => ({ value: `loc:${n}`, label: n }))] : []),
        ...(availableTypes.length     ? [{ header: true, label: t('devices.filter_type')     }, ...availableTypes.map(n => ({ value: `typ:${n}`, label: n }))]     : []),
    ];

    const filterValues = [
        ...[...selectedLocations].map(n => `loc:${n}`),
        ...[...selectedTypes].map(n => `typ:${n}`),
    ];

    function handleFilterSelect(val) {
        if (val === CLEAR_FILTERS_VALUE) { clearFilters(); return; }
        const kind = val.slice(0, 3);
        const name = val.slice(4);
        if      (kind === 'loc') toggleLocation(name);
        else if (kind === 'typ') toggleType(name);
    }

    // -------------------------------------------------------------------------
    // Render list — flat list of device cards.
    // -------------------------------------------------------------------------

    let renderItems = filteredDevices.map(d => ({ type: 'card', key: d.device_cid, device: d }));

    // -------------------------------------------------------------------------
    // Inject section headers when sorting by Location, Type or Bridged
    // -------------------------------------------------------------------------
    if (effectiveSort !== 'name') {
        function getSectionLabel(item) {
            if (effectiveSort === 'location') {
                return locations?.find(l => l.location_id === item.device.location_id)?.name ?? t('devices.unassigned');
            }
            if (effectiveSort === 'bridged') {
                return getBridgeName(item.device) ?? t('devices.not_bridged');
            }
            return deviceTypeName(item.device) || t('devices.unknown');
        }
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

    return (
        <div className="drawer-container--fullscreen">
        <Header title={t('devices.title')} onClose={onClose} onAdd={addAction ? () => addAction() : undefined} />
        {renderTabs()}
        {/* ⚠ The `key` is load-bearing — do not remove it as a redundant remount.
            Devices/Groups/Kits share this one element, and React reuses it across
            tab switches. The CSS multi-column layer does not fully invalidate when
            its children change underneath it, so the shorter tabs inherit stale
            column fragments: the previous tab's content scrolling in the vacated
            area, plus a phantom right-edge column and its scrollbar. Keying by
            `view` mounts a fresh element per tab and forces a clean layout pass.

            This is a workaround for a browser layout-invalidation bug, not a root
            cause — the root cause is that .card-grid is CSS multi-column at all.
            It was added in 2d3cc11, then reverted in 47b8453 on the theory that a
            card border was the real culprit. It was not: the border has since been
            removed twice (5a76570, 6c31700) and the symptom survived both, with
            `.card` measured at border-width 0px. Restored here. */}
        <main key={view} className="card-grid">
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
                    <h2>{view === 'groups' ? t('devices.empty_groups') : view === 'kits' ? t('devices.empty_kits') : t('devices.empty_title')}</h2>
                    <p>{view === 'groups' ? t('devices.empty_groups_hint') : view === 'kits' ? t('devices.empty_kits_hint') : t('devices.empty_hint')}</p>
                </div>
            ) : renderItems.map(item => {
                if (item.type === 'header') {
                    return (
                        <div key={item.key} className="grid-section-header font-lg">{item.label}</div>
                    );
                }
                return (
                    <DeviceCardWrapper
                        key={item.key}
                        device={item.device}
                        send={send}
                        locations={locations}
                        favorites={favorites}
                        onToggleFavorite={onToggleFavorite}
                        onControl={onControl}
                        onProperties={onProperties}
                        onRemove={requestRemove}
                        showToast={showToast}
                    />
                );
            })}
        </main>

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