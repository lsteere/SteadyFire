// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardBackup.jsx — System Maintenance → Backup
// ============================================================================
// How backups are going, and the way to the page where everything about them is
// (pageBackup.jsx). No controls here, so nothing lives in two places.
//
// ★★ ALWAYS SHOWN, with no Features switch (user decision, 2026-12-20): setting
// the tool up and choosing a disk are the approval, and unpicking every day is
// the pause.
//
// Props:
//   open    — the page it is on is visible
//   send    — WebSocket send
//   onOpen  — opens the Backup page
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';
import { useT }     from '../context/I18nContext.jsx';
import { useBackupStatus } from '../hooks/useBackupStatus.js';
import BackupStatusLines from '../parts/statusBackup.jsx';
import Gate from '../parts/gate.jsx';
import { ChevyRightIcon } from '../utils/Icons.jsx';

export default function BackupCard({ open, send, onOpen }) {
    const { t }      = useT();
    const { status } = useBackupStatus(send, open);
    return (
        <Gate run={COMMANDS.SYSTEM_BACKUP_STATUS}>
            <div className="card pointer" onClick={onOpen}>
                <div className="row">
                    <span className="font-lg dim grow">{t('serverconfig.backup')}</span>
                    <ChevyRightIcon />
                </div>
                <BackupStatusLines status={status} />
            </div>
        </Gate>
    );
}
