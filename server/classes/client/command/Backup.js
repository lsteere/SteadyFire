// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BACKUP HANDLERS — bootable backups to a removable disk
// ============================================================================
// Thin: every decision is App.Backup's (server/classes/host/Backup.js), and
// every check that protects a disk is the root script's. See
// design/Backup_Design.md.
// ============================================================================

import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { CommandError, requireParams } from './_shared.js';

export function backupHandlers(app) {
    const backup = () => {
        if (!app.Backup) throw new CommandError(ERRORS.COMMAND_FAILED, 'Backups are not running');
        return app.Backup;
    };

    return {
        [COMMANDS.SYSTEM_BACKUP_STATUS]: async () => backup().getStatus(),

        // Installs the root tool and its permission; nothing is copied or erased.
        [COMMANDS.SYSTEM_BACKUP_SET_UP]: async (_params, user) => backup().setUp(user),

        [COMMANDS.SYSTEM_BACKUP_DISKS]:  async () => backup().listDisks(),

        // Erases params.dev. serial and size are what the person was shown;
        // the script refuses a device that no longer matches them.
        [COMMANDS.SYSTEM_BACKUP_ADOPT]:  async (params, user) => {
            requireParams(params, ['dev', 'size']);
            return backup().adopt(params, user);
        },

        [COMMANDS.SYSTEM_BACKUP_FORGET]: async () => backup().forget(),

        [COMMANDS.SYSTEM_BACKUP_NOW]:    async (_params, user) => backup().runNow(user),
    };
}
