// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetBackupDisk.jsx — one backup disk: what it is, its name, its own backups
// ============================================================================
// Opened by tapping the disk on the Backup page, whose rows carry no buttons of
// their own (user, 2026-12-27).
//
// Props:
//   open      — whether the sheet is up
//   disk      — the disk, as App.Backup.getStatus() has it
//   status    — that status: the runs, and whether one is in progress
//   send      — WebSocket send
//   onChanged — asks for the status again
//   onClose   — the sheet was dismissed, or the disk taken off the list
// ============================================================================

import { useState } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useUser }  from '../context/UserContext.js';
import { useT }     from '../context/I18nContext.jsx';
import Sheet        from './sheet.jsx';
import Gate         from './gate.jsx';
import ModalConfirm from './modalConfirm.jsx';
import { SectionError } from './configComponents.jsx';
import { BackupRuns }   from './statusBackup.jsx';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';
import { formatDateTime } from '../utils/display.js';
import { backupDiskState, backupDiskFacts } from '../utils/backupDisk.js';

const _NAME_MAX = 40;   // as App.Backup has it

export default function BackupDiskSheet({ open, disk, status, send, onChanged, onClose }) {
    const { t }        = useT();
    const { settings } = useUser();
    const [name,       setName]       = useState(null);   // being typed, or null
    const [removing,   setRemoving]   = useState(false);  // the confirm is up
    const [error,      setError]      = useState('');
    if (!disk) return null;

    function close() { setName(null); setError(''); onClose(); }

    // A refusal (the name is taken) keeps what was typed, with the reason.
    async function rename() {
        if (!name.trim()) return;
        setError('');
        try {
            await send(COMMANDS.SYSTEM_BACKUP_RENAME, { id: disk.id, name: name.trim() });
            await onChanged();
            setName(null);
        } catch (e) { setError(e?.message || t('common.save_failed')); }
    }

    async function remove() {
        setRemoving(false);
        setError('');
        try {
            await send(COMMANDS.SYSTEM_BACKUP_FORGET, { id: disk.id });
            close();
            await onChanged();
        } catch (e) { setError(e?.message || t('serverconfig.backup_failed')); }
    }

    const typing = name !== null;
    const stop   = () => { setName(null); setError(''); };
    const runs   = (status.history ?? []).filter(Row => Row.disk_id === disk.id);
    const others = status.disks.length > 1;

    return (
        <>
            {/* A confirmation draws under a sheet, so the sheet steps aside. */}
            <Sheet open={open && !removing} title={typing ? t('serverconfig.backup_rename') : disk.name}
                showCancel={!typing} onClose={typing ? stop : close}
                headerActions={typing && <>
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={stop}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.save')} disabled={!name.trim()} onClick={rename}><SaveIcon /></button>
                </>}>
                <div className="col gap-md pt-sm px-lg pb-md">
                    {typing ? <>
                        <span className="font-md dim">{t('serverconfig.backup_name_hint')}</span>
                        <input type="text" value={name} maxLength={_NAME_MAX} autoFocus autoComplete="off"
                            onChange={e => setName(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') rename(); }} />
                        <SectionError msg={error} />
                    </> : <>
                        <div className="col gap-xs">
                            <span className="font-md">{backupDiskState(disk, t)}</span>
                            <span className="font-md">
                                {disk.last_good_at
                                    ? t('serverconfig.backup_last_good', { when: formatDateTime(disk.last_good_at, settings) })
                                    : t('serverconfig.backup_never')}
                            </span>
                            <span className="font-md dim">{backupDiskFacts(disk, t)}</span>
                        </div>
                        {runs.length > 0 && (
                            <div className="col gap-xs">
                                <span className="font-sm dim">{t('serverconfig.backup_history')}</span>
                                <BackupRuns runs={runs} />
                            </div>
                        )}
                        <SectionError msg={error} />
                        <div className="row wrap gap-sm">
                            <Gate run={COMMANDS.SYSTEM_BACKUP_RENAME}>
                                <button className="btn btn-secondary font-md py-xs px-lg"
                                    onClick={() => { setError(''); setName(disk.name); }}>
                                    {t('serverconfig.backup_rename_button')}
                                </button>
                            </Gate>
                            <Gate run={COMMANDS.SYSTEM_BACKUP_FORGET}>
                                <button className="btn btn-secondary font-md py-xs px-lg"
                                    disabled={status.running} onClick={() => setRemoving(true)}>
                                    {t('serverconfig.backup_forget')}
                                </button>
                            </Gate>
                        </div>
                    </>}
                </div>
            </Sheet>

            <ModalConfirm
                open={open && removing}
                title={t('serverconfig.backup_forget_title', { disk: disk.name })}
                body={t(others ? 'serverconfig.backup_forget_body_several' : 'serverconfig.backup_forget_body')}
                confirmLabel={t('serverconfig.backup_forget')}
                danger={false}
                onConfirm={remove}
                onCancel={() => setRemoving(false)}
            />
        </>
    );
}
