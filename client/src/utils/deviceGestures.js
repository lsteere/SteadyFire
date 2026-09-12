import { isEnabled } from '../../../shared/Utils.js';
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
 * ★ NEITHER HEADER CARRIES THE DEVICE'S OWN out-of-service flag, for the same
 * reason said twice. A bridged child's belongs to the BRIDGE, shared with every
 * sibling; a group/kit has no such flag at all. Both can still be removed, and
 * the group/kit still ANSWERS the slide — see ★ in the branch below.
 *
 * ★★ BUT A BRIDGED CHILD WITH ONE SERVICE CARRIES THE SERVICE'S. This is not an
 * exception to the rule above — it is the SAME rule the sole-service collapse in
 * cardDevice.jsx already states: with one service, "the device" and "the
 * service" are the same object to the person looking at it, and the two flags
 * silence the same single thing. The old arrangement put delete on the header
 * and out-of-service on the row, which meant a card with one row answered to two
 * different gestures in two different places for one physical thing — and made a
 * one-service BRIDGED device behave unlike a one-service ordinary one, which is
 * a distinction the user has no way to see and no reason to learn. The flag we
 * hand up is the SERVICE's, never the node's; that part of the rule is intact.
 *
 * @param {object}  device   - device POJO (is_group / is_kit / bridge_cid / enabled)
 * @param {?object} swipe    - handlers from the page: onDelete, onToggleDevice,
 *                             onToggleService
 * @param {?object} sole_svc - this device's ONLY service, when it has exactly one
 *                             (cardDevice owns that count — it filters out the
 *                             untyped services first, and re-deriving it here
 *                             would be a second copy of that rule)
 * @returns {?{onDelete?: function, onDisable?: function, onEnable?: function,
 *             onBlockedDisable?: function, open?: boolean}}
 */
export function headerSwipeFor(device, swipe, sole_svc = null) {
    if (!device || !swipe) return null;

    const isMemberContainer = !!(device.is_group || device.is_kit);
    const isBridgeChild     = !!device.bridge_cid && !device.is_bridge;

    // ★ A CONTAINER STILL ANSWERS THE RIGHT-SLIDE, it just answers "no". It has
    // no collective on/off — its members carry their own flags on their own
    // cards — but a card that refuses to move reads as broken, not as an answer,
    // and whoever slid it has already held it for 350ms to be told it is live.
    // So the gutter opens and names where the flag actually lives.
    //
    // ⚠ NOT the same shape as a bridged child, which is why the two no longer
    // share a body: a bridged child's flag EXISTS and is reachable — on its rows,
    // or on this header when it has one service — so there is nothing to explain
    // and no blocked handler to give it.
    if (isMemberContainer) {
        return swipe.onDelete
            ? { onDelete: swipe.onDelete, onBlockedDisable: swipe.onDisableContainerBlocked }
            : null;
    }

    if (isBridgeChild) {
        if (!swipe.onDelete) return null;
        // The sole service's flag rides up to the header — see ★★ above.
        if (sole_svc && swipe.onToggleService) {
            const off = !isEnabled(sole_svc.enabled);
            return {
                onDelete:  swipe.onDelete,
                onDisable: off ? undefined : () => swipe.onToggleService(sole_svc),
                onEnable:  off ? () => swipe.onToggleService(sole_svc) : undefined,
                open:      off,
            };
        }
        return { onDelete: swipe.onDelete };
    }

    return {
        onDelete:  swipe.onDelete,
        onDisable: swipe.onToggleDevice && isEnabled(device.enabled) ? swipe.onToggleDevice : undefined,
        onEnable:  swipe.onToggleDevice && !isEnabled(device.enabled) ? swipe.onToggleDevice : undefined,
        open:      !isEnabled(device.enabled),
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
