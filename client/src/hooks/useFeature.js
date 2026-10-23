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
