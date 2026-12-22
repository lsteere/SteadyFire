// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, discardsIfDeleted, actingPerson } from './_shared.js';
import { danglingIfDeleted } from '../../storage/CidReferences.js';
import { COMMANDS, ERRORS, EVENTS } from '../../../../shared/Shared.js';
import { buildCid } from '../../../../shared/Utils.js';
import { ENTITY } from '../../../../shared/cid.js';
import { KitProblem } from '../../managers/Kit.js';

// A refusal from the kit-type rule arrives as its i18n key (shared/KitTypes.js).
async function _refusable(fn) {
    try { return await fn(); }
    catch (error) {
        if (error instanceof KitProblem) throw new CommandError(ERRORS.INVALID_REQUEST, error.i18n_key);
        throw error;
    }
}

// A service may join this kit: it exists, and it is in no OTHER kit. ONE KIT
// PER SERVICE (migration 3040's unique index): a member's card is absorbed
// into its kit, so a second kit would be a second home. Refused here in
// words, before the index refuses it in SQL.
function _requireJoinable(app, endpoint_cid, kit_cid = null) {
    if (!app.DeviceService.getEndpoint(endpoint_cid)) {
        throw new CommandError(ERRORS.NOT_FOUND, `Endpoint not found: ${endpoint_cid}`);
    }
    const other = app.Kit.containing(endpoint_cid).find(k => k.kit_cid !== kit_cid);
    if (other) {
        throw new CommandError(ERRORS.CONFLICT, `That service is already part of the kit "${other.name}"`);
    }
}

// A member's card is absorbed into its kit's, so its favourites go too.
async function _moveFavorites(app, endpoint_cid, kit_cid) {
    return await app.Favorites?.transfer(endpoint_cid, kit_cid) ?? 0;
}

// ============================================================================
// KIT HANDLERS — services combined into one virtual service (Kit.js).
// Mirrors the group member-management contract, but members are ENDPOINTS
// (endpoint_cid), a service sits in one kit, and which services may join is
// the kit's TYPE's to say (design/Kit_Types_Design.md).
// ============================================================================
export function kitHandlers(app) {
    return {

        // The kit types and their roles — what the kit editor offers.
        [COMMANDS.KIT_GET_TYPES]: async () => {
            return { types: app.Dictionaries.kitTypes() };
        },

        // The kit's one toggle when it can only be pressed — a garage door:
        // the opener pressed, guarded by and proven on the door sensor.
        [COMMANDS.KIT_OPERATE]: async (params, user) => {
            requireParams(params, ['kit_cid']);
            if (!app.Kit.getKit(params.kit_cid)) {
                throw new CommandError(ERRORS.NOT_FOUND, `Kit not found: ${params.kit_cid}`);
            }
            const result = await _refusable(() =>
                app.Kit.operate(params.kit_cid, 'client', { by: actingPerson(user) }));
            return { kit_cid: params.kit_cid, ...result };
        },

        // A kit is made WHOLE, its members with it, in one call — never a
        // create and then adds (Kit.create). `members` is endpoint_cids in
        // display order; the type's rule decides whether they are enough.
        [COMMANDS.KIT_CREATE]: async (params, user) => {
            requireParams(params, ['name', 'endpoint_type_id', 'members']);
            if (!Array.isArray(params.members)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'members must be a list of services');
            }
            const members = [...new Set(params.members)];
            for (const endpoint_cid of members) _requireJoinable(app, endpoint_cid);

            const cid = buildCid(ENTITY.KIT);
            const kit = await _refusable(() => app.Kit.createKit(cid, params.name, params.endpoint_type_id, members));
            let favorites_moved = 0;
            for (const endpoint_cid of members) favorites_moved += await _moveFavorites(app, endpoint_cid, cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, favorites_moved ? { favorites: true } : {});
            return { kit, favorites_moved };
        },

        // Any of: name, location_id. An absent field is left alone; null resets
        // it to its default. The type never changes. What the kit shows under
        // its picture is a placement (reading.setPlacement).
        [COMMANDS.KIT_UPDATE]: async (params, user) => {
            requireParams(params, ['kit_cid']);
            if (!app.Kit.getKit(params.kit_cid)) {
                throw new CommandError(ERRORS.NOT_FOUND, `Kit not found: ${params.kit_cid}`);
            }
            const { name, location_id } = params;
            const kit = await app.Kit.updateKit(params.kit_cid, { name, location_id });
            // A rebuild, even for a rename: every member service carries its
            // kit's name (its "part of …" line), which an in-place patch of the
            // kit alone would leave stale.
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit };
        },

        [COMMANDS.KIT_DELETE]: async (params, user) => {
            requireParams(params, ['kit_cid']);
            const force = params.force ?? true;

            // A kit is a routine target (Open / Close), so a delete leaves those
            // steps aiming at nothing — named here, as a group's delete names
            // its own. (A watch on a kit stores its MEMBER's cid, so none
            // dangle, and the watch half answers empty.) `discards` is what the sweep behind the
            // confirm drops: the member list and any favourite (KIT_DELETE is
            // in SWEEP_AFTER). Exact match, never a prefix — a kit cid names
            // its row directly.
            if (!force) {
                const [{ watches, routines }, discards] = await Promise.all([
                    danglingIfDeleted(app, params.kit_cid),
                    discardsIfDeleted(app, params.kit_cid),
                ]);
                return {
                    confirm_required: watches.length > 0 || routines.length > 0 || discards.length > 0,
                    watches,
                    routines,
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
            _requireJoinable(app, params.endpoint_cid, params.kit_cid);

            await _refusable(() => app.Kit.addMember(params.kit_cid, params.endpoint_cid));
            const favorites_moved = await _moveFavorites(app, params.endpoint_cid, params.kit_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, favorites_moved ? { favorites: true } : {});
            return { kit: app.Kit.getKit(params.kit_cid), favorites_moved };
        },

        [COMMANDS.KIT_REMOVE_MEMBER]: async (params, user) => {
            requireParams(params, ['kit_cid', 'endpoint_cid']);

            // A kit's calculated attributes follow its members: one that read
            // this member goes with it (Kit.syncCalcs), its history kept.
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
