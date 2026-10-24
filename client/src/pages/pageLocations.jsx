// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageLocations.jsx
// ============================================================================
// Full-screen overlay for managing the location hierarchy.
// Each root location gets its own card with an inline editor (cardLocation).
// The move overlay lives here since it needs the full location list.

import { useState, useEffect, useCallback } from 'react';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import Page           from '../parts/page.jsx';
import BottomSheet    from '../parts/bottomSheet.jsx';
import CardLocation from '../cards/cardLocation.jsx';
import { ServiceOptionIcon } from '../parts/deviceComponents.jsx';
import { serviceImageKey } from '../utils/Icons.jsx';
import { deviceLabel, compareLabels, qualifyLabel } from '../utils/labels.js';
import { isContainer } from '../utils/helpers.js';
import { useT } from '../context/I18nContext.jsx';
import { useFeature } from '../hooks/useFeature.js';

export default function LocationManagerPage({
    open, locations, devices = [], onClose, onCreate, onUpdate, onDelete, onMove, onSetDeviceLocation,
    active, navGuardRef,
}) {
    const { t } = useT();

    // Every change here is kept as it is made — except a typed name, kept only
    // by ✓ or Enter. Each card says whether it holds one not yet kept, and
    // leaving the page with one asks first (design/Save_Rules_Design.md rule 5).
    const [unconfirmed, setUnconfirmed] = useState({});
    const onUnconfirmed = useCallback((key, typed) =>
        setUnconfirmed(prev => (!!prev[key] === typed ? prev : { ...prev, [key]: typed })), []);
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, onClose,
        isDirty: Object.values(unconfirmed).some(Boolean),
        bodyKey: 'common.unconfirmed_body',
    });
    const [isAddingRoot,   setIsAddingRoot]   = useState(false);
    const [movingId,       setMovingId]       = useState(null);
    const [devicesForLocId, setDevicesForLocId] = useState(null);
    const [error,          setError]          = useState(null);

    useEffect(() => {
        if (!open) {
            setIsAddingRoot(false);
            setMovingId(null);
            setDevicesForLocId(null);
            setError(null);
        }
    }, [open]);

    const rootLocations = locations
        .filter(l => l.parent_id === null)
        .sort((a, b) => a.name.localeCompare(b.name));

    // Sub-location count per location (number of direct child locations) —
    // shown as a pill beside each location name.
    const subLocationCounts = {};
    for (const l of locations) {
        if (l.parent_id == null) continue;
        subLocationCounts[l.parent_id] = (subLocationCounts[l.parent_id] || 0) + 1;
    }

    // Sub-locations switched off: a move can only take a location OUT to Root,
    // never under another (the card hides Move where Root is all there is).
    const nests       = useFeature('nested_locations');
    const movingLoc   = movingId != null ? locations.find(l => l.location_id === movingId) : null;
    const moveTargets = nests ? locations.filter(l => l.location_id !== movingId) : [];

    function getFullPath(location_id) {
        const parts = [];
        let id = location_id;
        while (id != null) {
            const loc = locations.find(l => l.location_id === id);
            if (!loc) break;
            parts.unshift(loc.name);
            id = loc.parent_id;
        }
        return parts.join(' > ');
    }

    async function handleMove(new_parent_id) {
        setError(null);
        try {
            await onMove(movingId, new_parent_id);
        } catch (e) {
            setError(e.message);
        }
    }

    // ── Devices-in-location picker ──────────────────────────────────────────
    // Multi-select of every (non-group) device. The selected set IS the set of
    // devices assigned to this location; toggling a device on moves it here,
    // toggling off unassigns it. Applied live per tap — the App's device store
    // refreshes from the DEVICE_UPDATED broadcast, flipping the checkmark.
    const devicesLoc = devicesForLocId != null
        ? locations.find(l => l.location_id === devicesForLocId)
        : null;

    const deviceOptions = devices
        .filter(d => !isContainer(d))
        .map(d => {
            const elsewhere = d.location_id != null && d.location_id !== devicesForLocId;
            return {
                value: d.device_cid,
                // Surface a device's current home so toggling it on (which pulls
                // it out of that location) isn't a silent surprise.
                label: qualifyLabel(deviceLabel(d), elsewhere ? getFullPath(d.location_id) : null),
                icon: <ServiceOptionIcon image_key={serviceImageKey(d.services?.[0])} />,
            };
        })
        .sort((a, b) => compareLabels(a.label, b.label));

    const devicesHereCids = devices
        .filter(d => !isContainer(d) && d.location_id === devicesForLocId)
        .map(d => d.device_cid);

    function handleDeviceToggle(device_cid) {
        const dev = devices.find(d => d.device_cid === device_cid);
        if (!dev) return;
        const next = dev.location_id === devicesForLocId ? null : devicesForLocId;
        onSetDeviceLocation?.(device_cid, next);
    }

    return (
        <Page open={open} title={t('nav.locations')} onClose={onClose} onAdd={() => setIsAddingRoot(true)}>
            <main className="card-grid">
                {error && <p className="status-error">{error}</p>}

                {rootLocations.length === 0 && !isAddingRoot && (
                    <p className="status-loading">{t('locations.none')}</p>
                )}

                {/* CardLocation owns its .card wrapper — the whole card face is
                    the drawer's tap target, which only it can wire up. */}
                {rootLocations.map(loc => (
                    <CardLocation
                        key={loc.location_id}
                        loc={loc}
                        locations={locations}
                        subLocationCounts={subLocationCounts}
                        onCreate={onCreate}
                        onUpdate={onUpdate}
                        onDelete={onDelete}
                        onMoveRequest={setMovingId}
                        onDevicesRequest={setDevicesForLocId}
                        onUnconfirmed={onUnconfirmed}
                    />
                ))}

                {isAddingRoot && (
                    <CardLocation
                        loc={{ location_id: null, name: '', parent_id: null }}
                        locations={locations}
                        onCreate={onCreate}
                        onUpdate={onUpdate}
                        onDelete={onDelete}
                        onMoveRequest={setMovingId}
                        onDevicesRequest={setDevicesForLocId}
                        onUnconfirmed={onUnconfirmed}
                        onDismiss={() => setIsAddingRoot(false)}
                    />
                )}
            </main>

            <BottomSheet
                open={movingId != null}
                title={`Move "${movingLoc?.name}" to…`}
                options={[
                    ...(movingLoc?.parent_id != null ? [{ value: null, label: '↑ Root (no parent)' }] : []),
                    ...moveTargets
                        .filter(t => t.location_id !== movingLoc?.parent_id)
                        .map(t => ({ value: t.location_id, label: getFullPath(t.location_id) }))
                        .sort((a, b) => a.label.localeCompare(b.label)),
                ]}
                onSelect={handleMove}
                onClose={() => setMovingId(null)}
                showCancel
            />

            <BottomSheet
                open={devicesForLocId != null}
                title={`Devices in "${devicesLoc?.name ?? ''}"`}
                multiSelect
                searchable
                options={deviceOptions}
                values={devicesHereCids}
                onSelect={handleDeviceToggle}
                onClose={() => setDevicesForLocId(null)}
                showCancel={false}
            />
            {dirtyModal}
        </Page>
    );
}
