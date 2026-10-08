// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, discardsIfDeleted } from './_shared.js';
import { COMMANDS, ERRORS, EVENTS } from '../../../../shared/Shared.js';
import { buildCid } from '../../../../shared/Utils.js';
import { ENTITY } from '../../../../shared/cid.js';

// ============================================================================
// KIT HANDLERS — services combined into one virtual service (Kit.js).
// Mirrors the group member-management contract, but members are ENDPOINTS
// (endpoint_cid), any combination is allowed, and a service sits in one kit.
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

        // Any of: name, location_id, look_like ({ protocol, type_id } or null),
        // headline_cid (or null), labels ({ endpoint_cid: label|null }). An
        // absent field is left alone; null resets it to its default.
        [COMMANDS.KIT_UPDATE]: async (params, user) => {
            requireParams(params, ['kit_cid']);
            if (!app.Kit.getKit(params.kit_cid)) {
                throw new CommandError(ERRORS.NOT_FOUND, `Kit not found: ${params.kit_cid}`);
            }
            const { name, location_id, look_like, headline_cid, labels } = params;
            const kit = await app.Kit.updateKit(params.kit_cid,
                { name, location_id, look_like, headline_cid, labels });
            // A rebuild, even for a rename: every member service carries its
            // kit's name (its "Part of …" line), which an in-place patch of the
            // kit alone would leave stale.
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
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

            // ONE KIT PER SERVICE (migration 3040's unique index): a member's
            // card is absorbed into its kit, so a second kit would be a second
            // home. Refused here in words, before the index refuses it in SQL.
            const other = app.Kit.containing(params.endpoint_cid).find(k => k.kit_cid !== params.kit_cid);
            if (other) {
                throw new CommandError(ERRORS.CONFLICT,
                    `That service is already part of the kit "${other.name}"`);
            }

            await app.Kit.addMember(params.kit_cid, params.endpoint_cid);
            // Its card is absorbed into the kit's, so its favourites go too.
            const favorites_moved = await app.Favorites?.transfer(params.endpoint_cid, params.kit_cid) ?? 0;
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, favorites_moved ? { favorites: true } : {});
            return { kit: app.Kit.getKit(params.kit_cid), favorites_moved };
        },

        [COMMANDS.KIT_REMOVE_MEMBER]: async (params, user) => {
            requireParams(params, ['kit_cid', 'endpoint_cid']);

            // A calculated reading on the kit that reads this member would be
            // left reading a service its host no longer has. Named and refused
            // rather than deleted quietly: the reading has history.
            const reading = (app.Calc?.forHost(params.kit_cid) ?? []).find(c =>
                c.inputs.some(i => i.source_cid.startsWith(params.endpoint_cid + '.')));
            if (reading) {
                throw new CommandError(ERRORS.CONFLICT,
                    `"${reading.name}" is calculated from this service. Delete it first.`);
            }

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
