// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DEVICE CARD GESTURES
// ============================================================================
// Which slide gestures a device card's HEADER offers. Pure, so the test suite
// can load it — cardDevice.jsx beside it owns the SwipeRows and nothing else.
// ============================================================================

import { disableTarget, isContainer } from './helpers.js';
import { isEnabled } from '../../../shared/Utils.js';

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
 * ⚠ WHICH FLAG IS NOT DECIDED HERE ANY MORE. `disableTarget` in helpers.js owns
 * it, because the detail page's footer has to reach the same answer: it read
 * `device.enabled` directly and so offered a bridged child a Disable that wrote
 * the BRIDGE's flag — the very thing the ★ above forbids — and left that button
 * standing beside the Enable banner of a service already switched off. This
 * function is now only about which GESTURE carries the answer.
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

    const isMemberContainer = isContainer(device);
    const isBridgeChild     = !!device.bridge_cid && !device.is_bridge;
    const target            = disableTarget(device, sole_svc);

    // ★ A CONTAINER STILL ANSWERS THE RIGHT-SLIDE, it just answers "no". It has
    // no collective on/off — its members carry their own flags, on their own
    // rows — but a card that refuses to move reads as broken, not as an answer,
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
        if (target?.level === 'service' && swipe.onToggleService) {
            const flip = () => swipe.onToggleService(target.svc);
            return {
                onDelete:  swipe.onDelete,
                onDisable: target.enabled ? flip : undefined,
                onEnable:  target.enabled ? undefined : flip,
                open:      !target.enabled,
            };
        }
        return { onDelete: swipe.onDelete };
    }

    const flip = target && swipe.onToggleDevice ? swipe.onToggleDevice : null;
    return {
        onDelete:  swipe.onDelete,
        onDisable: flip &&  target.enabled ? flip : undefined,
        onEnable:  flip && !target.enabled ? flip : undefined,
        open:      !!target && !target.enabled,
    };
}

/**
 * The slide on ONE service pulled out of its device as a card of its own (a
 * Home favourite). It switches exactly the flag the same thing switches on the
 * Devices page, so a card behaves the same on both screens:
 *   · the device's ONLY service → what the header would switch there
 *     (`disableTarget`: the node's flag, or the service's on a bridged child);
 *   · one service of several → that service's own flag, as its row would.
 *
 * ★ HELD BY THE DEVICE. When the flag switched here is the service's but the
 * NODE's is off (the device, or a bridged child's bridge), the service is dead
 * whatever its own flag says. The card rests disabled, and sliding it back
 * explains instead of enabling — writing the service's flag would not bring it
 * back, and the node's is not this card's to write.
 *
 * Slide-left never deletes: a favourite is a service, and a service is not a
 * thing that can be removed. The slide says where deleting the device lives.
 *
 * @param {object}  device - device POJO the service belongs to
 * @param {object}  svc    - the service shown
 * @param {?object} swipe  - handlers from useDeviceSwipe
 * @param {boolean} sole   - svc is this device's only (typed) service
 */
export function standaloneSwipeFor(device, svc, swipe, sole) {
    if (!device || !svc?.endpoint_cid || !swipe || isContainer(device)) return null;

    const target = sole
        ? disableTarget(device, svc)
        : { level: 'service', svc, enabled: isEnabled(svc.enabled) };
    const onDelete = swipe.onDeleteStandaloneBlocked;

    if (target.level !== 'node' && !isEnabled(device.enabled)) {
        return { onDelete, onBlockedEnable: swipe.onEnableHeldByDevice, open: true };
    }

    const flip = target.level === 'node'
        ? swipe.onToggleDevice
        : () => swipe.onToggleService(target.svc);
    return {
        onDelete,
        onDisable: target.enabled ? flip : undefined,
        onEnable:  target.enabled ? undefined : flip,
        open:      !target.enabled,
    };
}

/**
 * The slide on one MEMBER row of a group or kit card. Each direction acts on
 * what the row stands for, and the two stand for DIFFERENT SCOPES:
 *   · right — the SERVICE's own flag, which is the same flag everywhere: the
 *     service goes out of service in every routine, watch and container, not
 *     just this one. The handler says so as it fires (onDisableMember).
 *   · left  — the MEMBERSHIP: out of this group or kit, nothing else touched.
 *     The header's slide-left is the one that deletes the container.
 *
 * ★ HELD BY THE DEVICE. A member whose device (`device_enabled`, which the
 * server puts on every member) is off rests disabled whatever its own flag
 * says, and sliding it back explains rather than enabling — same as a
 * standalone card, see standaloneSwipeFor.
 *
 * @param {object}  svc   - member service POJO
 * @param {?object} swipe - handlers from useDeviceSwipe
 */
export function memberSwipeFor(svc, swipe) {
    if (!svc?.endpoint_cid || !swipe) return null;
    const onDelete = () => swipe.onRemoveMember(svc);

    if (!isEnabled(svc.device_enabled)) {
        return { onDelete, onBlockedEnable: swipe.onEnableHeldByDevice, open: true };
    }

    const on = isEnabled(svc.enabled);
    return {
        onDelete,
        onDisable: on ? () => swipe.onDisableMember(svc) : undefined,
        onEnable:  on ? undefined : () => swipe.onToggleService(svc),
        open:      !on,
    };
}
