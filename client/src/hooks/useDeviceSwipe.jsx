// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useDeviceSwipe.jsx
// ============================================================================
// The handlers a device card's slides call, plus the delete confirm they open.
// ONE builder for every page that draws device cards (Devices, Home): which
// gesture carries which handler is decided in deviceGestures.js; what each
// handler DOES is decided here, once. Home used to pass none of this, so a
// favourite could neither be disabled nor show that it was.
//
// Usage:
//   const { swipeFor, confirmModal } = useDeviceSwipe({ send, showToast });
//   <DeviceSummary swipe={swipeFor(device)} … />   …   {confirmModal}
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';
import { isEnabled } from '../../../shared/Utils.js';
import { useDeleteConfirm, DeviceImpacts, DeviceDeleteQuestion, deviceDeleteTitleKey } from '../parts/editorFooter.jsx';
import { deviceLabel } from '../utils/labels.js';
import { removeBlockReason, memberCidOf } from '../utils/helpers.js';
import { useT } from '../context/I18nContext.jsx';

export function useDeviceSwipe({ send, showToast }) {
    const { t, tError } = useT();

    // ── Device removal (swipe-to-remove + confirm) ──────────────────────────────
    // Probe with force:false to learn which Watches/Routines break, show the same
    // confirm dialog the detail page uses, then remove with force:true. Groups go
    // through GROUP_DELETE, kits through KIT_DELETE, real devices/bridges through
    // NODE_REMOVE — the command is the ONE thing that varies. The list refreshes
    // itself on the resulting DEVICE_REMOVED / DEVICE_LIST_CHANGED event.
    const { requestDelete: requestRemove, confirmModal } = useDeleteConfirm({
        send,
        resolve: device =>
            device.is_group ? { command: COMMANDS.GROUP_DELETE, idParams: { cluster_group_cid: device.device_cid } } :
            device.is_kit   ? { command: COMMANDS.KIT_DELETE,   idParams: { kit_cid: device.device_cid } } :
                              { command: COMMANDS.NODE_REMOVE,  idParams: { node_cid: device.node_cid } },
        title:    device => t(deviceDeleteTitleKey(device)),
        question: device => <DeviceDeleteQuestion device={device} />,
        // `discards` is what removal DELETES, as opposed to what it merely
        // flags; the probe used to report only the survivors.
        renderImpacts: impacts => <DeviceImpacts impacts={impacts} />,
        onError:   showToast,
        onDeleted: device => showToast?.(t('devices.removed', { name: deviceLabel(device) })),
    });

    const swipeFor = (device) => {
        // A bridged child can't be removed from here at all, so swiping one
        // explains why instead of opening a confirm dialog that would fail. A
        // vendor-paired device is refused by the server's probe, before the
        // dialog, while its vendor still has it.
        const blocked = removeBlockReason(device);
        const isBridgeChild = !!device.bridge_cid && !device.is_bridge;
        return {
            onDelete: blocked
                ? () => showToast?.(t(blocked, { protocol: device.protocol }))
                : () => requestRemove(device),
            // Both levels flip through the same command; the cid decides which.
            onToggleDevice: () => send(COMMANDS.DEVICE_TOGGLE, {
                node_cid: device.node_cid, enabled: isEnabled(device.enabled) ? 0 : 1,
            }).catch(() => {}),
            onToggleService: (svc) => send(COMMANDS.DEVICE_TOGGLE, {
                endpoint_cid: svc.endpoint_cid, enabled: isEnabled(svc.enabled) ? 0 : 1,
            }).catch(() => {}),
            // Slide-left on a SERVICE row. A service is not a thing that can be
            // removed — only the device it belongs to is — but refusing to move
            // was read as the gesture being broken rather than the action being
            // wrong, and now that a row has to be HELD before it slides, the user
            // has already been told the row is live. So it slides, and spends the
            // commit saying where the real action lives. Same shape as `blocked`.
            onDeleteServiceBlocked: () => showToast?.(t('devices.service_not_removable')),
            // The same, on a service shown as a card of its own (a Home
            // favourite), where there is no device header above it to point at.
            onDeleteStandaloneBlocked: () => showToast?.(t('devices.service_not_removable_standalone')),
            // Slide-back on a standalone service held off by its DEVICE's flag
            // (or its bridge's) — see standaloneSwipeFor in deviceGestures.js.
            onEnableHeldByDevice: () => showToast?.(t(isBridgeChild
                ? 'devices.service_held_by_bridge' : 'devices.service_held_by_device')),
            // A MEMBER row of a group or kit (see memberSwipeFor). Disabling
            // one is the service's own flag, so it is off EVERYWHERE — the
            // toast names that scope, because the row sits inside one group
            // and reads as if it acted on that group alone.
            onDisableMember: (svc) => send(COMMANDS.DEVICE_TOGGLE, {
                endpoint_cid: svc.endpoint_cid, enabled: 0,
            }).then(() => showToast?.(t(device.is_kit
                ? 'devices.member_disabled_everywhere_kit'
                : 'devices.member_disabled_everywhere_group'))
            ).catch(() => {}),
            // Slide-left on a member: out of THIS container only. Waits out the
            // cancel window under an UndoBar first (SwipeRow's `undo`).
            onRemoveMember: (svc) => send(device.is_kit ? COMMANDS.KIT_REMOVE_MEMBER : COMMANDS.GROUP_REMOVE_MEMBER,
                device.is_kit
                    ? { kit_cid: device.device_cid, endpoint_cid: memberCidOf(device, svc) }
                    : { cluster_group_cid: device.device_cid, cluster_cid: memberCidOf(device, svc) },
            ).catch(err => showToast?.(err?.code ? tError(err) : t('common.error', { error: err?.message ?? '' }))),
            // Slide-right on a GROUP or KIT header. There is no collective out-of-
            // service flag to set — members carry their own — so the slide spends
            // itself naming where that flag lives, rather than refusing to move.
            onDisableContainerBlocked: () => showToast?.(
                t(device.is_kit ? 'devices.kit_not_disablable' : 'devices.group_not_disablable')),
        };
    };

    return { swipeFor, confirmModal };
}
