// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SERVER UPDATE HANDLERS — installing the latest release of this server
// ============================================================================
// Thin: every decision is App.ServerUpdate's (server/classes/host/ServerUpdate.js).
// ============================================================================

import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { CommandError } from './_shared.js';

export function serverUpdateHandlers(app) {
    const update = () => {
        if (!app.ServerUpdate) throw new CommandError(ERRORS.COMMAND_FAILED, 'Server updates are not running');
        return app.ServerUpdate;
    };

    return {
        [COMMANDS.SYSTEM_SERVER_UPDATE_STATUS]:      async () => update().getStatus(),

        // Starts a run and answers at once; the run restarts the server.
        [COMMANDS.SYSTEM_SERVER_UPDATE_NOW]:         async (_params, user) => update().runNow(user),

        [COMMANDS.SYSTEM_SERVER_UPDATE_FAILURE_LOG]: async () => ({ log: await update().failureLog() }),
    };
}
