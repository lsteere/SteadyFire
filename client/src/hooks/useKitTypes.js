// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useKitTypes — the kit types and their roles (design/Kit_Types_Design.md)
// ============================================================================
// What the kit editor and "Combine into a kit" fit services against, through
// shared/KitTypes.js. Catalog data that changes only with a migration, so it
// is asked once per session and shared by every caller (requestCache).
//
//   const types = useKitTypes(send);   // [] until it arrives
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { createRequestCache } from '../utils/requestCache.js';

const _request = createRequestCache(60 * 60 * 1000);

/** The kit types, once — for a caller outside React. */
export function fetchKitTypes(send) {
    return _request('kit-types', () => send(COMMANDS.KIT_GET_TYPES, {}).then(res => res.types ?? []));
}

export function useKitTypes(send) {
    const [types, setTypes] = useState([]);
    useEffect(() => {
        let live = true;
        fetchKitTypes(send).then(list => { if (live) setTypes(list); }).catch(() => {});
        return () => { live = false; };
    }, [send]);
    return types;
}
