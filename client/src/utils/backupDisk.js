// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// backupDisk.js — a backup disk in words, for its row and its sheet
// ============================================================================

import { ymdOf } from '../../../shared/DateRules.js';
import { formatBytes, formatWallDate } from './display.js';

/** Plugged in, away, or being written to now. */
export function backupDiskState(Disk, t) {
    return t(Disk.in_use     ? 'serverconfig.backup_disk_in_use'
           : Disk.plugged_in ? 'serverconfig.backup_disk_plugged_in'
           : 'serverconfig.backup_disk_away');
}

/** "SD card · SM128 · 119.2 GB · added Dec 22", with the year once it is not this one. */
export function backupDiskFacts(Disk, t) {
    const added = Disk.chosen_at
        && formatWallDate(ymdOf(new Date(Disk.chosen_at)), ymdOf(new Date()), { weekday: false });
    return [Disk.label, formatBytes(Disk.size), added && t('serverconfig.backup_added_on', { when: added })]
        .filter(Boolean).join(' · ');
}
