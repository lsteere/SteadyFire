// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useFeature.js
// ============================================================================
// Is this advanced feature OFFERED in the editors? (System Settings › User Interface › Features)
//
// ★ It answers whether to OFFER, never whether to SHOW. Each caller still shows
// a record already using the feature — see FEATURES in shared/Shared.js.
// ============================================================================

import { useUser }    from '../context/UserContext.js';
import { featureOn }  from '../../../shared/Shared.js';

export function useFeature(key) {
    const { settings } = useUser();
    return featureOn(settings?.features, key);
}

/**
 * Modes, with the Modes switch: are they SHOWN, and may one be CREATED?
 *
 * ★ The one switch whose records exist before anyone builds one — a fresh
 * install is seeded with Home, Away and Sleep — so "show what exists" would
 * never hide anything. Off, modes show only while something uses one (the
 * server's `in_use` on MODE_GET_ALL, Mode.inUse).
 *
 * @param {boolean} in_use
 * @returns {{ shown: boolean, create: boolean }}
 */
export function useModesOffer(in_use) {
    const on = useFeature('modes');
    return { shown: on || !!in_use, create: on };
}
