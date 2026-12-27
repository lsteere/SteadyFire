// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useBackupStatus.js
// ============================================================================
// App.Backup's status, for the Backup page and its card on System Maintenance.
//
// ★ POLL WHILE SOMETHING IS MOVING, the status strip's precedent: a copy takes
// minutes and its stage changes a few times, and a 3-second poll of an in-memory
// status is cheaper than a broadcast the rest of the app never reads. With no
// backup disk plugged in, one is about to be, so that is watched for too.
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';
import { useCardStatus } from './useCardStatus.js';

const _POLL_MS = 3000;

const _moving = Status_ => Status_.running || Status_.setting_up
    || (Status_.disks.length > 0 && !Status_.disks.some(Disk => Disk.plugged_in));

export function useBackupStatus(send, on) {
    return useCardStatus(send, COMMANDS.SYSTEM_BACKUP_STATUS, { on, poll_ms: _POLL_MS, poll: _moving });
}
