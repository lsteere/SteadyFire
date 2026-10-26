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
 * A switch whose records exist before anyone builds one: are they SHOWN, and
 * may one be CREATED?
 *
 * ★ Modes (a fresh install is seeded with Home, Away and Sleep) and Ranges
 * (every install ships with starter Ranges, migration 3083): "show what exists"
 * would never hide anything, so off, they show only while something uses one —
 * the server answers `in_use` (Mode.inUse, Range.getAll).
 *
 * Plain so App can ask it outside a component (the hamburger's Ranges row).
 *
 * @param {object}  features - settings.features
 * @param {string}  key
 * @param {boolean} in_use
 * @returns {{ shown: boolean, create: boolean }}
 */
export function featureOffer(features, key, in_use) {
    const on = featureOn(features, key);
    return { shown: on || !!in_use, create: on };
}

/** Modes, with the Modes switch — `in_use` from MODE_GET_ALL. */
export function useModesOffer(in_use) {
    const { settings } = useUser();
    return featureOffer(settings?.features, 'modes', in_use);
}

/** Does anything use one of these Ranges? The list carries the answer. */
export function rangesInUse(ranges) {
    return (ranges ?? []).some(R_ => R_.in_use);
}

/** Ranges, with the Ranges switch — `in_use` read off the Range list. */
export function useRangesOffer(ranges) {
    const { settings } = useUser();
    return featureOffer(settings?.features, 'ranges', rangesInUse(ranges));
}
