// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// REMOVED HANDLERS — what removed records were called (managers/RemovedNames.js)
// ============================================================================

export function removedHandlers(app) {
    return {

        // cid → { name, how, removed_at }. The client's label resolver falls
        // back to it for a reference whose record is gone.
        [COMMANDS.REMOVED_GET_ALL]: async (_params, _user) => {
            return { removed: app.RemovedNames?.getAll() ?? {} };
        },
    };
}
