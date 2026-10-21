// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// kitTypes.js — kit types in words (design/Kit_Types_Design.md)
// ============================================================================
// The rule is shared/KitTypes.js; this only says it: a role and how many
// services fill it, "Opener · 1", "Measurement · 2 or more".
// ============================================================================

/** A role and its count, in words. */
export function kitRoleLabel(R_, t) {
    const role  = t(`kit.role_${R_.role}`);
    const count = R_.max_count == null ? t('kit.count_or_more', { count: R_.min_count })
        : R_.min_count === R_.max_count ? String(R_.min_count)
        : t('kit.count_between', { min: R_.min_count, max: R_.max_count });
    return `${role} · ${count}`;
}
