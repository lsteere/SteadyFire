// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useFilterFlash
// ============================================================================
// Flashes a page's filter icon for one second when the page opens with a
// filter already active — persisted filters are easy to forget, and a quietly
// shortened list looks like missing data. Pair the returned boolean with the
// `filter-flash` class (index.css):
//
//   const filterFlashing = useFilterFlash(open, activeFilterCount > 0);
//   <button className={`btn btn-icon${filterFlashing ? ' filter-flash' : ''}`}>
//
// Flashes only on open (or mount, for pages that remount per open) — not when
// the user edits filters mid-session; they just did that themselves.

import { useState, useEffect, useRef } from 'react';

const _FLASH_MS = 1000;

export function useFilterFlash(open, filterActive) {
    const [flashing, setFlashing] = useState(false);

    // Read through a ref so the effect keys on `open` alone — the active state
    // at open time decides, later filter edits don't re-watch.
    const activeRef   = useRef(filterActive);
    activeRef.current = filterActive;

    useEffect(() => {
        if (!open || !activeRef.current) return;
        setFlashing(true);
        const t = setTimeout(() => setFlashing(false), _FLASH_MS);
        return () => { clearTimeout(t); setFlashing(false); };
    }, [open]);

    return flashing;
}
