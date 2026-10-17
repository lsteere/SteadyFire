// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { ENTITY, parseId } from '../../../../shared/cid.js';
import { PLACEMENTS } from '../../../../shared/Placements.js';

// ============================================================================
// PLACEMENT HANDLERS — where a reading shows on a service or kit
// ============================================================================
// One command: put an item under the picture, as a chip, hidden, or back to
// its default (null). Applied at once, like putting a Range on a reading — the
// Readings sheet has no Save.

export function placementHandlers(app) {
    return {

        [COMMANDS.READING_SET_PLACEMENT]: async (params, _user) => {
            requireParams(params, ['host_cid', 'item_key']);
            const { host_cid, item_key } = params;
            const placement = params.placement ?? null;
            if (placement != null && !PLACEMENTS.includes(placement)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, `Unknown placement: ${placement}`);
            }

            const is_kit = parseId(host_cid).type_id === ENTITY.KIT;
            const exists = is_kit
                ? !!app.Kit?.getKit(host_cid)
                : !!(await app.Database.get(`SELECT 1 FROM device_service WHERE endpoint_cid = ?`, [host_cid]));
            if (!exists) throw new CommandError(ERRORS.NOT_FOUND, `No such service or kit: ${host_cid}`);
            if (!app.Placement.belongsTo(host_cid, item_key)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, `${item_key} is not an attribute of ${host_cid}`);
            }

            return { host_cid, placements: await app.Placement.set(host_cid, item_key, placement) };
        },

    };
}
