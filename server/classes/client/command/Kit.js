// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, discardsIfDeleted } from './_shared.js';
import { COMMANDS, ERRORS, EVENTS } from '../../../../shared/Shared.js';
import { buildCid } from '../../../../shared/Utils.js';
import { ENTITY } from '../../../../shared/cid.js';

// ============================================================================
// KIT HANDLERS — co-location viewports of dissimilar services (display only).
// Mirrors the group member-management contract, but members are ENDPOINTS
// (endpoint_cid) and a kit is never a watch/routine target, so there is no
// candidate filter, no homogeneity rule, and no delete impact probe.
// ============================================================================
export function kitHandlers(app) {
    return {

        [COMMANDS.KIT_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const cid = buildCid(ENTITY.KIT);
            const kit = await app.Kit.createKit(cid, params.name);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit };
        },

        [COMMANDS.KIT_UPDATE]: async (params, user) => {
            requireParams(params, ['kit_cid', 'name']);
            const kit = await app.Kit.updateKit(params.kit_cid, { name: params.name });
            // Name-only change — patch the synthetic device in place on clients.
            app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                device_cid: params.kit_cid,
                name:       params.name,
            });
            return { kit };
        },

        [COMMANDS.KIT_DELETE]: async (params, user) => {
            requireParams(params, ['kit_cid']);
            const force = params.force ?? true;

            // A kit is never a watch/routine target — no registry column accepts
            // a 'kit' authority except its own member rows and favourites — so
            // a delete cannot leave a watch or a routine aiming at nothing, and
            // those two lists are empty by derivation rather than by omission.
            //
            // ★ `discards` is NOT empty, and reporting it as such is what this
            // probe got wrong. KIT_DELETE is in SWEEP_AFTER: the sweep behind the
            // confirm drops the kit's member list and any favourite pointing at
            // it. Exact match, never a prefix — a kit cid names its row directly.
            if (!force) {
                const discards = await discardsIfDeleted(app, params.kit_cid);
                return {
                    confirm_required: discards.length > 0,
                    watches:  [],
                    routines: [],
                    discards,
                };
            }

            await app.Kit.deleteKit(params.kit_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit_cid: params.kit_cid };
        },

        [COMMANDS.KIT_ADD_MEMBER]: async (params, user) => {
            requireParams(params, ['kit_cid', 'endpoint_cid']);

            const kit = app.Kit.getKit(params.kit_cid);
            if (!kit) throw new CommandError(ERRORS.NOT_FOUND, `Kit not found: ${params.kit_cid}`);

            if (!app.DeviceService.getEndpoint(params.endpoint_cid)) {
                throw new CommandError(ERRORS.NOT_FOUND, `Endpoint not found: ${params.endpoint_cid}`);
            }

            await app.Kit.addMember(params.kit_cid, params.endpoint_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit: app.Kit.getKit(params.kit_cid) };
        },

        [COMMANDS.KIT_REMOVE_MEMBER]: async (params, user) => {
            requireParams(params, ['kit_cid', 'endpoint_cid']);
            await app.Kit.removeMember(params.kit_cid, params.endpoint_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit: app.Kit.getKit(params.kit_cid) };
        },

        [COMMANDS.KIT_REORDER_MEMBERS]: async (params, user) => {
            requireParams(params, ['kit_cid', 'member_order']);

            const kit = app.Kit.getKit(params.kit_cid);
            if (!kit) throw new CommandError(ERRORS.NOT_FOUND, `Kit not found: ${params.kit_cid}`);

            await app.Kit.reorderMembers(params.kit_cid, params.member_order);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit: app.Kit.getKit(params.kit_cid) };
        },

    };
}
