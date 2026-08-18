// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams, CommandError } from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { invalidInterlockReason } from '../../../../shared/Interlock.js';

// ============================================================================
// INTERLOCK HANDLERS — the rules that refuse a command
// ============================================================================
// An interlock says: for this operation on this service, permit only if some
// other cid satisfies a condition. Never lock a door that is not closed, never
// open the valve while the leak sensor is wet.
//
// Nothing here knows what a lock is. Both sides are plain cids, so the guarded
// service and the sensor it reads need not share a node, a protocol or a room —
// see shared/Interlock.js for why the rule lives at the command layer at all,
// and migration 2044 for the shape of a row.

export function interlockHandlers(app) {
    return {

        [COMMANDS.INTERLOCK_GET_ALL]: async (params, _user) => {
            requireParams(params, ['endpoint_cid']);
            return { interlocks: await app.DeviceService.getInterlocksFor(params.endpoint_cid) };
        },

        [COMMANDS.INTERLOCK_SET]: async (params, _user) => {
            requireParams(params, ['cluster_cid', 'target_cid']);

            // ⚠ ONE definition of a valid rule, in shared/Interlock.js, so the
            // editor can offer the same answer before the round trip rather
            // than growing a second copy that drifts.
            const invalid = invalidInterlockReason(params);
            if (invalid) throw new CommandError(ERRORS.INVALID_REQUEST, invalid);

            const interlock_cid = await app.DeviceService.saveInterlock({
                ...params,
                guard_kind:          params.guard_kind ?? 'command',
                comparison_operator: params.comparison_operator ?? 'eq',
            });
            return { interlock_cid };
        },

        [COMMANDS.INTERLOCK_DELETE]: async (params, _user) => {
            requireParams(params, ['interlock_cid']);
            await app.DeviceService.deleteInterlock(params.interlock_cid);
            return { interlock_cid: params.interlock_cid };
        },

    };
}
