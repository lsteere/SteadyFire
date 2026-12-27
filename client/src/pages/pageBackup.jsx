// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageBackup.jsx — bootable backups to removable disks
// ============================================================================
// design/Backup_Design.md §6, §14. Opened from its card on System Maintenance
// and from the Backup icon of the System Monitor. A view of App.Backup; every
// rule that protects a disk lives in the root script, not here.
//
// ★ IN THE ORDER A PERSON ASKS (user, 2026-12-27): am I protected, where are my
// backups, when do they run, what happened before. A server that cannot do
// backups, or has no backup disk yet, shows only that.
//
// ★★ SEVERAL DISKS, SWAPPED OR ALL LEFT IN: each run goes to one that is plugged
// in, the server picks which (App.Backup._nextDisk), and the page only says so.
//
// A page with no Save: everything is kept as it changes (Save_Rules_Design.md).
//
// Props:
//   open    — whether the page is visible
//   active  — it is the top of the stack (gates the poll)
//   send    — WebSocket send
//   onClose — called when the page is dismissed
// ============================================================================

import { useState, useEffect, useCallback } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useUser }  from '../context/UserContext.js';
import { useT }     from '../context/I18nContext.jsx';
import { useBackupStatus } from '../hooks/useBackupStatus.js';
import { useTimeSchedule } from '../hooks/useTimeSchedule.js';
import { connectionLost }  from '../hooks/useWebSocket.js';
import Page           from '../parts/page.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import ModalConfirm   from '../parts/modalConfirm.jsx';
import Sheet          from '../parts/sheet.jsx';
import Gate           from '../parts/gate.jsx';
import SectionHeader  from '../parts/sectionHeader.jsx';
import BackupDiskSheet from '../parts/sheetBackupDisk.jsx';
import BackupStatusLines, { BackupRuns } from '../parts/statusBackup.jsx';
import { SectionError, CommandFixBox } from '../parts/configComponents.jsx';
import { TimeSpecField, DayChips } from '../parts/timeSpec.jsx';
import { ChevyRightIcon } from '../utils/Icons.jsx';
import { formatBytes, formatDateTime } from '../utils/display.js';
import { backupDiskState, backupDiskFacts } from '../utils/backupDisk.js';

const _ERASE_WAIT_MS = 90_000;

// What the root script calls the transport, in the words a person uses.
function diskName(Disk, t) {
    const kind = Disk.tran === 'mmc' ? t('serverconfig.backup_kind_sd')
               : Disk.tran === 'usb' ? t('serverconfig.backup_kind_usb')
               : t('serverconfig.backup_kind_disk');
    return [kind, Disk.model].filter(Boolean).join(' · ');
}

// Is there anything on a disk that could be chosen? A disk with a system on it is
// only "not empty": every backup disk has one, so naming it tells nothing apart.
function contentsText(Disk, t) {
    if (Disk.contents === 'blank') return t('serverconfig.backup_contents_blank');
    return Disk.contents === 'data' && Disk.labels
        ? t('serverconfig.backup_contents_labels', { labels: Disk.labels })
        : t('serverconfig.backup_contents_not_empty');
}

export default function BackupPage({ open, active, send, onClose }) {
    const { t }        = useT();
    const { settings } = useUser();

    const [probe,    setProbe]    = useState(null);    // { host, disks } | null
    const [probing,  setProbing]  = useState(false);
    const [error,    setError]    = useState('');
    const [permErr,  setPermErr]  = useState(false);
    const [schedError, setSchedError] = useState('');
    const [adding,   setAdding]   = useState(false);   // the Add a Disk sheet is up
    const [adopting, setAdopting] = useState(null);    // the disk awaiting the typed word
    const [addedName, setAddedName] = useState(null);  // the name a disk was just given
    const [erasing,  setErasing]  = useState(null);    // the dev being erased, or null
    const [diskId,   setDiskId]   = useState(null);    // the disk whose sheet is up, kept as it slides away
    const [diskOpen, setDiskOpen] = useState(false);
    const [confirmSetUp, setConfirmSetUp] = useState(false);
    // The server may not start the setup itself (its own sudoers rule is gone or
    // older than the setup), so the page hands over the command instead.
    const [setUpRefused, setSetUpRefused] = useState(false);

    // Not set up and not permitted are ONE answer: the setup installs the tool
    // and writes its sudoers file, so running it again repairs either.
    // A reply lost with the connection says nothing about what was asked; the
    // status asked for when the server is back does.
    const fail = useCallback((e) => {
        if (connectionLost(e)) return;
        if (e?.code === 'BACKUP_NOT_SET_UP' || e?.message === 'PERMISSION_DENIED') setPermErr(true);
        else setError(e?.message || t('serverconfig.backup_failed'));
    }, [t]);

    const { status, loadStatus, loadError } = useBackupStatus(send, open && active);
    useEffect(() => { if (loadError) fail(loadError); }, [loadError, fail]);

    const { schedule, editSchedule, canSchedule } = useTimeSchedule(send, {
        config_key: 'backup', time_spec: status?.time_spec, loadStatus,
        onSaving: () => setSchedError(''),
        onError:  e => { if (!connectionLost(e)) setSchedError(e?.message || t('common.save_failed')); },
    });

    const lookForDisks = useCallback(() => {
        setProbing(true); setError(''); setPermErr(false);
        return send(COMMANDS.SYSTEM_BACKUP_DISKS)
            .then(setProbe).catch(fail).finally(() => setProbing(false));
    }, [send, fail]);

    // Could this server ever do bootable backups: a Raspberry Pi, on SQLite.
    const usable    = !!status?.supported && !!status.db_supported;
    const settingUp = !!status?.setting_up;
    const running   = !!status?.running;
    const restored  = !!status?.restored;
    const Disks_    = status?.disks ?? [];
    const plugged   = Disks_.some(Disk => Disk.plugged_in);
    // The disk's name goes on a run only where there is more than one it could be.
    const several   = Disks_.length > 1;

    function closeAdd() { setAdding(false); setAddedName(null); setError(''); setPermErr(false); setProbe(null); }

    const choosing = adding && usable && !settingUp && !running && !restored && !addedName;
    // Not after a look that failed: that waits for Look Again, with its reason shown.
    const canLook = !probe && !probing && !error && !permErr;
    useEffect(() => {
        if (open && choosing && status.set_up && canLook) lookForDisks();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- canLook is read, never a trigger:
    // a look lost with the connection would otherwise ask again at once, for ever
    }, [open, choosing, status, probe, lookForDisks]);

    async function start(command, params) {
        setError(''); setPermErr(false);
        try {
            await send(command, params);
            await loadStatus();
        } catch (e) { fail(e); }
    }

    // Erases the disk and adds it to the backup disks. No backup starts: that is
    // Back Up Now or the schedule. The server gives the erase a minute.
    async function adopt(Disk) {
        setAdopting(null);
        setErasing(Disk.dev);
        setError(''); setPermErr(false);
        try {
            const { name } = await send(COMMANDS.SYSTEM_BACKUP_ADOPT, {
                dev: Disk.dev, serial: Disk.serial, size: Disk.size, print: Disk.print,
                label: diskName(Disk, t),
            }, { timeout_ms: _ERASE_WAIT_MS });
            // The sheet says the name, also if it was closed during the erase.
            setAddedName(name);
            setAdding(true);
            setProbe(null);
        } catch (e) { fail(e); }   // the list stays, so the reason does too
        await loadStatus();
        setErasing(null);
    }

    // Installs the tool, or puts back a permission that has gone.
    async function setUp() {
        setConfirmSetUp(false);
        setProbe(null);
        setError(''); setPermErr(false);
        try {
            await send(COMMANDS.SYSTEM_BACKUP_SET_UP);
            await loadStatus();
        } catch (e) {
            if (e?.message === 'PERMISSION_DENIED') { setPermErr(true); setSetUpRefused(true); }
            else fail(e);
        }
    }

    // Opt-in (deploy/setup-backup.sh): until it has run, the page's whole job
    // is to offer it — a button, or the command where the server cannot start it.
    const needsSetup = usable && !settingUp
                    && (!status.set_up || permErr || (probe && !probe.host?.tools_ready));
    const canSetUp   = !!status?.can_set_up && !setUpRefused;
    // Set up, but by an older release: "one-time setup" would read as a mistake.
    const outdated   = !!probe?.host?.outdated && !permErr;
    // Until the disks have been read, which the tool working proves.
    const setUpFailed = !!status?.setup_error && !settingUp && !probe;
    async function checkAgain() {
        setPermErr(false); setProbe(null); setSetUpRefused(false);
        await loadStatus();
    }

    // Plugged in first; otherwise in the order they were added.
    const Listed_ = [...Disks_].sort((a, b) => Number(b.plugged_in) - Number(a.plugged_in));
    const Found_  = (probe?.disks ?? []).filter(Disk => Disk.verdict !== 'adopted');

    // What went wrong and what to do about it, drawn beside what was pressed.
    const Trouble_ = (error || needsSetup || setUpFailed) && (
        <div className="col gap-sm">
            <SectionError msg={error} />
            {setUpFailed && (
                <SectionError msg={t('serverconfig.backup_setup_failed', { message: status.setup_error })} />
            )}
            {needsSetup && canSetUp && (
                <Gate run={COMMANDS.SYSTEM_BACKUP_SET_UP}>
                    <span className="font-md">{t(outdated ? 'serverconfig.backup_outdated_offer' : 'serverconfig.backup_setup_offer')}</span>
                    <button className="btn btn-secondary font-md py-xs px-lg" style={{ alignSelf: 'flex-start' }}
                        onClick={() => setConfirmSetUp(true)}>
                        {t('serverconfig.backup_setup_button')}
                    </button>
                </Gate>
            )}
            {needsSetup && !canSetUp && (
                <>
                    <CommandFixBox msg={t(outdated ? 'serverconfig.backup_outdated' : 'serverconfig.backup_setup_needed')} commands={[status?.setup_command]} />
                    <button className="btn btn-secondary font-md py-xs px-lg" style={{ alignSelf: 'flex-start' }}
                        onClick={checkAgain}>
                        {t('serverconfig.backup_look_again')}
                    </button>
                </>
            )}
        </div>
    );

    const AddButton_ = !restored && (
        <Gate run={COMMANDS.SYSTEM_BACKUP_ADOPT}>
            <button className="btn btn-secondary font-md py-xs px-lg" style={{ alignSelf: 'flex-start' }}
                disabled={running} onClick={() => { closeAdd(); setAdding(true); }}>
                {t('serverconfig.backup_add')}
            </button>
        </Gate>
    );

    return (
        <Page open={open} title={t('serverconfig.backup')} onClose={onClose} needsServer
            actions={
                <HelpButton title={t('serverconfig.backup')}>
                    <HelpBody lead={t('serverconfig.backup_hint')}>
                        <HelpItem term={t('serverconfig.backup_several')} desc={t('serverconfig.backup_several_help')} />
                        <HelpItem term={t('serverconfig.backup_secrets')} desc={t('serverconfig.backup_secrets_help')} />
                        <HelpItem term={t('serverconfig.backup_testing')} desc={t('serverconfig.backup_not_boot_tested')} />
                    </HelpBody>
                </HelpButton>
            }>
            <main className="card-grid">
                {!status && (error
                    ? <div className="card"><SectionError msg={error} /></div>
                    : <p className="status-loading">{t('common.loading')}</p>)}

                {/* ── No backup disk yet, or none possible ──────────────── */}
                {status && Disks_.length === 0 && (
                    <div className="card">
                        {usable && <span className="font-md">{t('serverconfig.backup_hint')}</span>}
                        {(!usable || settingUp) && <BackupStatusLines status={status} />}
                        {!adding && Trouble_}
                        {usable && status.set_up && !settingUp && AddButton_}
                    </div>
                )}

                {Disks_.length > 0 && <>
                    {/* ── Status ────────────────────────────────────────── */}
                    <div className="card">
                        <SectionHeader title={t('serverconfig.backup_status')} />
                        <BackupStatusLines status={status} />
                        {!restored && (
                            <Gate run={COMMANDS.SYSTEM_BACKUP_NOW}>
                                <button className="btn btn-secondary font-md py-xs px-lg" style={{ alignSelf: 'flex-start' }}
                                    disabled={running || !plugged}
                                    onClick={() => start(COMMANDS.SYSTEM_BACKUP_NOW)}>
                                    {t('serverconfig.backup_now')}
                                </button>
                            </Gate>
                        )}
                        {!adding && Trouble_}
                    </div>

                    {/* ── Backup disks ──────────────────────────────────── */}
                    <div className="card">
                        <SectionHeader title={t('serverconfig.backup_disks')} />
                        <div>
                            {Listed_.map(Disk => (
                                <div key={Disk.id} className="list-row" role="button"
                                    onClick={() => { setDiskId(Disk.id); setDiskOpen(true); }}>
                                    <div className="col gap-xs grow">
                                        <span className="font-md">
                                            <span className="font-lg">{Disk.name}</span>
                                            {' - '}
                                            {backupDiskState(Disk, t)}
                                        </span>
                                        <span className="font-md">
                                            {Disk.last_good_at
                                                ? t('serverconfig.backup_last_good', { when: formatDateTime(Disk.last_good_at, settings) })
                                                : t('serverconfig.backup_never')}
                                        </span>
                                        <span className="font-sm dim">{backupDiskFacts(Disk, t)}</span>
                                    </div>
                                    <ChevyRightIcon />
                                </div>
                            ))}
                        </div>
                        {AddButton_}
                    </div>

                    {/* ── Schedule ──────────────────────────────────────── */}
                    {schedule && canSchedule && (
                        <div className="card">
                            <SectionHeader title={t('serverconfig.backup_schedule')} />
                            <TimeSpecField value={schedule.spec} settings={settings}
                                onChange={spec => spec && editSchedule({ spec })} />
                            <DayChips value={schedule.mask}
                                onToggle={bit => editSchedule({ mask: schedule.mask ^ bit })} />
                            {schedule.mask === 0 && (
                                <span className="font-md">{t('serverconfig.backup_paused')}</span>
                            )}
                            <SectionError msg={schedError} />
                        </div>
                    )}

                    {/* ── Recent backups ────────────────────────────────── */}
                    {status.history?.length > 0 && (
                        <div className="card">
                            <SectionHeader title={t('serverconfig.backup_history')} />
                            <BackupRuns runs={status.history} named={several} />
                        </div>
                    )}
                </>}
            </main>

            <BackupDiskSheet open={diskOpen} disk={Disks_.find(Disk => Disk.id === diskId)} status={status}
                send={send} onChanged={loadStatus} onClose={() => setDiskOpen(false)} />

            {/* ── Add a Disk ────────────────────────────────────────────── */}
            {/* ★ A sheet, not more rows on the page: below the fold, the list and
                any reason there is none opened off the screen (user, 2026-12-27).
                A confirmation draws under a sheet, so the sheet steps aside for
                one and comes back if it is cancelled. */}
            <Sheet open={adding && !adopting && !confirmSetUp} title={t('serverconfig.backup_add')} onClose={closeAdd}>
                <div className="col gap-md pt-sm px-lg pb-md">
                    {addedName && <>
                        <span className="font-lg">{t('serverconfig.backup_added', { name: addedName })}</span>
                        <span className="font-md">{t('serverconfig.backup_added_write')}</span>
                        <span className="font-md">{t('serverconfig.backup_use_body')}</span>
                    </>}
                    {(settingUp || running) && <BackupStatusLines status={status} />}
                    {choosing && !needsSetup && <>
                        {probe?.host && (
                            <span className="font-md dim">
                                {t('serverconfig.backup_needs', { size: formatBytes(probe.host.needed_bytes) })}
                            </span>
                        )}
                        {probe && Found_.length === 0 && (
                            <span className="font-md">
                                {t(Disks_.length ? 'serverconfig.backup_no_other_disks' : 'serverconfig.backup_no_disks')}
                            </span>
                        )}
                        {Found_.map(Disk => (
                            <div key={Disk.dev} className="col gap-xs">
                                <span className="font-md">{diskName(Disk, t)} · {formatBytes(Disk.size)}</span>
                                {Disk.contents && Disk.verdict !== 'unreadable' && <span className="font-md dim">{contentsText(Disk, t)}</span>}
                                {Disk.verdict === 'eligible' ? (
                                    <button className="btn btn-secondary font-md py-xs px-lg" style={{ alignSelf: 'flex-start' }}
                                        disabled={!probe.host?.tools_ready || !!erasing}
                                        onClick={() => setAdopting(Disk)}>
                                        {t(erasing === Disk.dev ? 'serverconfig.backup_erasing' : 'serverconfig.backup_use')}
                                    </button>
                                ) : (
                                    <span className="font-md dim">{t(`serverconfig.backup_verdict_${Disk.verdict}`)}</span>
                                )}
                            </div>
                        ))}
                        <button className="btn btn-secondary font-md py-xs px-lg" style={{ alignSelf: 'flex-start' }}
                            disabled={probing || !!erasing} onClick={lookForDisks}>
                            {probing ? t('serverconfig.backup_looking') : t('serverconfig.backup_look_again')}
                        </button>
                    </>}
                    {Trouble_}
                </div>
            </Sheet>

            {/* Adopting ERASES the disk: the typed word, the Shutdown precedent. */}
            <ModalConfirm
                open={!!adopting}
                title={t('serverconfig.backup_use_title')}
                body={adopting ? (
                    <div className="col gap-md">
                        <strong className="text-danger">
                            ⚠ {t(adopting.contents === 'blank' ? 'serverconfig.backup_use_blank' : 'serverconfig.backup_use_not_empty',
                                { disk: `${diskName(adopting, t)} · ${formatBytes(adopting.size)}` })}
                        </strong>
                        <span>{t('serverconfig.backup_use_body')}</span>
                    </div>
                ) : ''}
                confirmLabel={t('serverconfig.backup_use')}
                danger
                confirmWord={t('serverconfig.backup_erase_word')}
                onConfirm={() => adopt(adopting)}
                onCancel={() => setAdopting(null)}
            />

            <ModalConfirm
                open={confirmSetUp}
                title={t('serverconfig.backup_setup_title')}
                body={t('serverconfig.backup_setup_body')}
                confirmLabel={t('serverconfig.backup_setup_button')}
                danger={false}
                onConfirm={setUp}
                onCancel={() => setConfirmSetUp(false)}
            />
        </Page>
    );
}
