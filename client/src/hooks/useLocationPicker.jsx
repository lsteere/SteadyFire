// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useLocationPicker — the location sheet a page's location row opens
// ============================================================================
// One picker for every page that places something: a device's, and a kit's.
// It lists every location plus "＋ New location…", which opens the location
// editor; coming back, a location created there is assigned and the sheet
// reopens on it, so making a room and putting the thing in it is one trip.
// Backing out without creating anything reopens the sheet unchanged.
//
//   const Loc_ = useLocationPicker({ active, value, onAssign, … });
//   <div onClick={Loc_.open}>…</div>   …   {Loc_.sheet}
//
// `nullLabel` names the empty choice when it means something other than "No
// location" (a kit's empty choice is its first member's location).
// ============================================================================

import { useState, useRef, useEffect } from 'react';
import BottomSheet, { ADD_LOCATION, locationOptions } from '../parts/bottomSheet.jsx';
import { useT } from '../context/I18nContext.jsx';

/**
 * @param {object}   p
 * @param {boolean}  p.active          - the page is the visible one (returns land here)
 * @param {?string}  p.value           - the current location_id
 * @param {object[]} p.locations
 * @param {Function} p.onAssign        - (location_id|null) → void
 * @param {Function} [p.onAddLocation] - opens the location editor
 * @param {?string}  [p.newLocationId] - the location the editor last created
 * @param {Function} [p.onConsumeNewLocation]
 * @param {string}   [p.nullLabel]
 */
export function useLocationPicker({ active, value, locations, onAssign, onAddLocation,
                                    newLocationId, onConsumeNewLocation, nullLabel }) {
    const { t } = useT();
    const [isOpen,   setOpen]     = useState(false);
    const [awaiting, setAwaiting] = useState(false);
    const baselineRef = useRef(null);

    function select(location_id) {
        // "New location…": the sheet must close here — it portals to <body>, so
        // it would otherwise float on top of the editor. The return reopens it.
        if (location_id === ADD_LOCATION) {
            baselineRef.current = newLocationId ?? null;
            setAwaiting(true);
            setOpen(false);
            onAddLocation?.();
            return;
        }
        setOpen(false);
        onAssign(location_id);
    }

    // Returning from the location editor: assign what it created (if anything
    // newer than the arm-time baseline) and reopen the sheet on it.
    useEffect(() => {
        if (!awaiting || !active) return;
        if (newLocationId != null && newLocationId !== baselineRef.current) {
            onAssign(newLocationId);
            onConsumeNewLocation?.();
        }
        setOpen(true);
        setAwaiting(false);
    }, [awaiting, active, newLocationId]); // eslint-disable-line react-hooks/exhaustive-deps

    const options = locationOptions(locations, t, { addNew: !!onAddLocation })
        .map(o => o.value === null && nullLabel ? { ...o, label: nullLabel } : o);

    const sheet = (
        <BottomSheet
            open={isOpen}
            title={t('detail.location')}
            options={options}
            value={value ?? null}
            onSelect={select}
            onClose={() => setOpen(false)}
            searchable showCancel scrollToActive
        />
    );

    return { open: () => setOpen(true), sheet };
}
