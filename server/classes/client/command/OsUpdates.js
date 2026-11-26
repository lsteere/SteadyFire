// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// OS UPDATE HANDLERS — the operating system's own updates
// ============================================================================
// Thin: every decision is App.OsUpdates's (server/classes/host/OsUpdates.js).
// The switch and the time are config keys, saved with the rest of System
// Settings by system.config.set.
// ============================================================================

import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { CommandError } from './_shared.js';

export function osUpdatesHandlers(app) {
    const updates = () => {
        if (!app.OsUpdates) throw new CommandError(ERRORS.COMMAND_FAILED, 'Operating system updates are not running');
        return app.OsUpdates;
    };

    return {
        [COMMANDS.SYSTEM_OS_UPDATES_STATUS]: async () => updates().getStatus(),

        // Starts a run and answers at once; it may end in a reboot.
        [COMMANDS.SYSTEM_OS_UPDATES_NOW]:    async (_params, user) => updates().runNow(user),
    };
}
