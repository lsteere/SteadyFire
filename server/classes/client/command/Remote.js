// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// REMOTE ACCESS HANDLERS — Server Config › Remote Access
// ============================================================================
// Thin: every decision is App.Remote's (tunnel/RemoteAccess.js). See
// design/Remote_Access_Design.md §4.5. STATUS is a read; the rest are actions
// that act at once (Save rules, rule 6).
// ============================================================================

import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { CommandError, requireParams } from './_shared.js';

export function remoteHandlers(app) {
    // RemoteAccess says what went wrong in a sentence meant for the admin.
    const act = async (work) => {
        if (!app.Remote) throw new CommandError(ERRORS.COMMAND_FAILED, 'Remote access is not running');
        try {
            return await work(app.Remote);
        } catch (err) {
            if (err instanceof CommandError) throw err;
            throw new CommandError(ERRORS.COMMAND_FAILED, err.message);
        }
    };

    return {
        [COMMANDS.SYSTEM_REMOTE_STATUS]:      async () => act(remote => remote.status()),

        [COMMANDS.SYSTEM_REMOTE_REDEEM]:      async (params) => {
            requireParams(params, ['code']);
            return act(remote => remote.redeem(params.code));
        },

        [COMMANDS.SYSTEM_REMOTE_CONNECT]:     async () => act(remote => remote.connect()),
        [COMMANDS.SYSTEM_REMOTE_DISCONNECT]:  async () => act(remote => remote.disconnect()),
        [COMMANDS.SYSTEM_REMOTE_ROTATE]:      async () => act(remote => remote.rotate()),
        [COMMANDS.SYSTEM_REMOTE_ACCEPT_NAME]: async () => act(remote => remote.acceptName()),
        [COMMANDS.SYSTEM_REMOTE_REMOVE]:      async () => act(remote => remote.remove()),
    };
}
