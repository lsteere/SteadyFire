// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DEVICE CARD GESTURES
// ============================================================================
// Which slide gestures a device card's HEADER offers. Pure, so the test suite
// can load it — cardDevice.jsx beside it owns the SwipeRows and nothing else.
// ============================================================================

/**
 * The header's slide gestures, or null when the header offers none.
 *
 * ⚠ DELETE AND OUT-OF-SERVICE ARE NOT THE SAME QUESTION, and collapsing them is
 * what broke groups and kits. A container has no collective on/off — that much
 * is true, and it is why its members carry their own flags on their own cards —
 * but "no on/off" was implemented as "no gesture at all", which took delete with
 * it. Nothing else can stand in: removing a member is not removing the
 * container, so a member's card cannot offer it. The whole is_group/is_kit
 * branch of pageDevices' requestRemove was unreachable.
 *
 * ★ TWO HEADERS GET DELETE ALONE, for the same reason said twice. A bridged
 * child's out-of-service flag belongs to the BRIDGE, shared with every sibling,
 * so it lives on its service row instead; a group/kit has no such flag to place
 * anywhere. Neither can disable from the header; both can still be removed.
 *
 * @param {object}  device - device POJO (is_group / is_kit / bridge_cid / enabled)
 * @param {?object} swipe  - handlers from the page: onDelete, onToggleDevice
 * @returns {?{onDelete?: function, onDisable?: function, onEnable?: function, open?: boolean}}
 */
export function headerSwipeFor(device, swipe) {
    if (!device || !swipe) return null;

    const isMemberContainer = !!(device.is_group || device.is_kit);
    const isBridgeChild     = !!device.bridge_cid && !device.is_bridge;

    if (isMemberContainer || isBridgeChild) {
        return swipe.onDelete ? { onDelete: swipe.onDelete } : null;
    }

    return {
        onDelete:  swipe.onDelete,
        onDisable: swipe.onToggleDevice && device.enabled !== 0 ? swipe.onToggleDevice : undefined,
        onEnable:  swipe.onToggleDevice && device.enabled === 0 ? swipe.onToggleDevice : undefined,
        open:      device.enabled === 0,
    };
}

/**
 * Do the rows INSIDE this card slide?
 *
 * A group/kit's rows are foreign service leaves borrowed from other cards, and
 * a leaf's out-of-service flag belongs where the leaf lives. Muting one from
 * inside a view of it would put the same flag in two places.
 *
 * Separate from headerSwipeFor deliberately: this is the half of the container
 * rule that IS true, and keeping them apart is what stops the false half
 * (see above) growing back.
 */
export function rowsSlideWithin(device) {
    return !(device?.is_group || device?.is_kit);
}
