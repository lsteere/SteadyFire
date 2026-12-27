// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardBackup.jsx — System Monitor: bootable backups to removable disks
// ============================================================================
// design/Backup_Design.md §6. Everything here is a view of App.Backup; every
// rule that protects a disk lives in the root script, not in this card.
//
// Props:
//   open          — the page is visible (loads on open)
//   send          — WebSocket send
//   focus         — deep-link token (the Backup pip on the System Monitor)
//
// ★ POLL WHILE A RUN IS IN PROGRESS, the status strip's precedent: a copy takes
// minutes, its stage changes a few times, and a 3-second poll of an in-memory
// status is cheaper than a broadcast channel the rest of the app never reads.
//
// ★★ ALWAYS SHOWN, with no Features switch (user decision, 2026-12-20): setting
// the tool up and choosing a disk are the approval, and unpicking every day is
// the pause. A server that can never do backups says so here, which is also
// where its status icon leads.
//
// ★★ SEVERAL DISKS, SWAPPED OR ALL LEFT IN: each run goes to one that is plugged
// in, the server picks which (App.Backup._nextDisk), and the card only says so.
// Each is given a name to write on it, because two cards of a kind look the same.
// ============================================================================

import { useState, useEffect, useCallback } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { ymdOf }    from '../../../shared/DateRules.js';
import { useUser }  from '../context/UserContext.js';
import { useT }     from '../context/I18nContext.jsx';
import { useCardStatus }  from '../hooks/useCardStatus.js';
import { useTimeSchedule } from '../hooks/useTimeSchedule.js';
import { connectionLost } from '../hooks/useWebSocket.js';
import CollapseCard   from '../parts/cardCollapse.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import ModalConfirm   from '../parts/modalConfirm.jsx';
import Sheet          from '../parts/sheet.jsx';
import Gate           from '../parts/gate.jsx';
import { SectionError, CommandFixBox } from '../parts/configComponents.jsx';
import { TimeSpecField, DayChips } from '../parts/timeSpec.jsx';
import { CancelIcon, DeleteIcon, EditIcon, SaveIcon } from '../utils/Icons.jsx';
import { formatBytes, formatDateTime, formatWallDate } from '../utils/display.js';

const _POLL_MS       = 3000;
const _ERASE_WAIT_MS = 90_000;
const _NAME_MAX      = 40;   // as App.Backup has it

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

// "Dec 22", with the year once that is not this one: how old a card is.
function dayOf(at) {
    return formatWallDate(ymdOf(new Date(at)), ymdOf(new Date()), { weekday: false });
}

function duration(ms, t) {
    const s = Math.round((ms ?? 0) / 1000);
    return s < 60
        ? t('serverconfig.backup_duration_s', { s })
        : t('serverconfig.backup_duration_ms', { m: Math.floor(s / 60), s: s % 60 });
}

export default function BackupCard({ open, send, focus }) {
    const { t }        = useT();
    const { settings } = useUser();

    const [probe,    setProbe]    = useState(null);    // { host, disks } | null
    const [probing,  setProbing]  = useState(false);
    const [error,    setError]    = useState('');
    const [permErr,  setPermErr]  = useState(false);
    const [adding,   setAdding]   = useState(false);   // the Add a Disk sheet is up
    const [adopting, setAdopting] = useState(null);    // the disk awaiting the typed word
    const [addedName, setAddedName] = useState(null);  // the name a disk was just given
    const [erasing,  setErasing]  = useState(null);    // the dev being erased, or null
    const [forgetting, setForgetting] = useState(null);   // the backup disk to take off the list
    const [renaming,   setRenaming]   = useState(null);   // { id, name } | null
    const [confirmSetUp, setConfirmSetUp] = useState(false);
    // The server may not start the setup itself (its own sudoers rule is gone or
    // older than the setup), so the card hands over the command instead.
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

    const { status, loadStatus, loadError } = useCardStatus(send, COMMANDS.SYSTEM_BACKUP_STATUS,
        // With no backup disk plugged in, one is about to be: watch for it.
        { on: open, poll_ms: _POLL_MS,
          poll: Status_ => Status_.running || Status_.setting_up
                        || (Status_.disks.length > 0 && !Status_.disks.some(Disk => Disk.plugged_in)) });
    useEffect(() => { if (loadError) fail(loadError); }, [loadError, fail]);

    const { schedule, editSchedule, schedDirty, canSchedule } = useTimeSchedule(send, {
        config_key: 'backup', time_spec: status?.time_spec, loadStatus,
        onSaving: () => setError(''), onError: fail,
    });

    const lookForDisks = useCallback(() => {
        setProbing(true); setError(''); setPermErr(false);
        return send(COMMANDS.SYSTEM_BACKUP_DISKS)
            .then(setProbe).catch(fail).finally(() => setProbing(false));
    }, [send, fail]);

    function closeSheet() { setAdding(false); setAddedName(null); setError(''); setProbe(null); }

    useEffect(() => {
        if (!open) return;
        setError(''); setPermErr(false); setProbe(null); setSetUpRefused(false); closeSheet();
    }, [open]);

    // Could this server ever do bootable backups: a Raspberry Pi, on SQLite.
    const usable    = !!status?.supported && !!status.db_supported;
    const settingUp = !!status?.setting_up;

    const Disks_    = status?.disks ?? [];
    const running   = !!status?.running;
    // What is plugged in is listed while there is no backup disk, and on Add a Disk.
    const choosing  = usable && !settingUp && !running && !status.restored
                   && !addedName && (adding || Disks_.length === 0);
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
            // The sheet says the name, also after the first disk, chosen on the card.
            setAddedName(name);
            setAdding(true);
            setProbe(null);
        } catch (e) { fail(e); }   // the list stays, so the reason does too
        await loadStatus();
        setErasing(null);
    }

    // Installs the tool, or puts back a permission that has gone; the disks are
    // looked for once the status says it has ended.
    async function setUp() {
        setConfirmSetUp(false);
        setError(''); setPermErr(false); setProbe(null);
        try {
            await send(COMMANDS.SYSTEM_BACKUP_SET_UP);
            await loadStatus();
        } catch (e) {
            if (e?.message === 'PERMISSION_DENIED') { setPermErr(true); setSetUpRefused(true); }
            else fail(e);
        }
    }

    async function forget() {
        const { id } = forgetting;
        setForgetting(null);
        setProbe(null);
        await start(COMMANDS.SYSTEM_BACKUP_FORGET, { id });
    }

    async function rename() {
        const { id, name } = renaming;
        setRenaming(null);
        await start(COMMANDS.SYSTEM_BACKUP_RENAME, { id, name: name.trim() });
    }

    // Opt-in (deploy/setup-backup.sh): until it has run, the card's whole job
    // is to offer it — a button, or the command where the server cannot start it.
    const needsSetup = usable && !settingUp
                    && (!status.set_up || permErr || (probe && !probe.host?.tools_ready));
    const canSetUp   = !!status?.can_set_up && !setUpRefused;
    // Set up, but by an older release: "one-time setup" would read as a mistake.
    const outdated   = !!probe?.host?.outdated && !permErr;
    async function checkAgain() {
        setPermErr(false); setProbe(null); setSetUpRefused(false);
        await loadStatus();
    }

    const Last_    = status?.history?.[0];
    const plugged  = Disks_.some(Disk => Disk.plugged_in);
    // The disk's name goes on a run only where there is more than one it could be.
    const several  = Disks_.length > 1;
    const Found_   = (probe?.disks ?? []).filter(Disk => Disk.verdict !== 'adopted');

    const inSheet  = adding && Disks_.length > 0 && !running;
    // Until the disks have been read, which the tool working proves.
    const setUpFailed = !!status?.setup_error && !settingUp && !probe;

    // What is plugged in, to choose from: on the card while there is no backup
    // disk, on the Add a Disk sheet after that.
    const Chooser_ = choosing && !needsSetup && (
        <>
            {probe?.host && (
                <div className="drawer-item font-md dim">
                    {t('serverconfig.backup_needs', { size: formatBytes(probe.host.needed_bytes) })}
                </div>
            )}
            {probe && Found_.length === 0 && (
                <div className="drawer-item font-md">
                    {t(Disks_.length ? 'serverconfig.backup_no_other_disks' : 'serverconfig.backup_no_disks')}
                </div>
            )}
            {Found_.map(Disk => (
                <div key={Disk.dev} className="drawer-item drawer-item--stack">
                    <span className="font-md">{diskName(Disk, t)} · {formatBytes(Disk.size)}</span>
                    {Disk.contents && Disk.verdict !== 'unreadable' && <span className="font-md dim">{contentsText(Disk, t)}</span>}
                    {Disk.verdict === 'eligible' ? (
                        <Gate run={COMMANDS.SYSTEM_BACKUP_ADOPT}>
                            <button className="btn btn-secondary font-md py-xs px-lg" style={{ alignSelf: 'flex-start' }}
                                disabled={!probe.host?.tools_ready || !!erasing}
                                onClick={() => setAdopting(Disk)}>
                                {t(erasing === Disk.dev ? 'serverconfig.backup_erasing' : 'serverconfig.backup_use')}
                            </button>
                        </Gate>
                    ) : (
                        <span className="font-md dim">{t(`serverconfig.backup_verdict_${Disk.verdict}`)}</span>
                    )}
                </div>
            ))}
            <div className="drawer-item">
                <button className="btn btn-secondary font-md py-xs px-lg"
                    disabled={probing || !!erasing} onClick={lookForDisks}>
                    {probing ? t('serverconfig.backup_looking') : t('serverconfig.backup_look_again')}
                </button>
            </div>
        </>
    );

    // What went wrong and what to do about it, drawn beside what was pressed.
    const Trouble_ = (
        (error || needsSetup || setUpFailed) && <div className="col py-md px-lg">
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

    return (
        <Gate run={COMMANDS.SYSTEM_BACKUP_STATUS}>
        <CollapseCard title={t('serverconfig.backup')} persistKey="serverconfig.backup" focus={focus}
            summaryBelow summaryOpen summary={Disks_.length > 0 && (
                <span className="col gap-xs">
                    <span>
                        {status.last_good_at
                            ? t('serverconfig.backup_last_good', { when: formatDateTime(status.last_good_at, settings) })
                            : t('serverconfig.backup_never')}
                    </span>
                    {status.next_at && (
                        <span>{t('serverconfig.backup_next', { when: formatDateTime(status.next_at, settings) })}</span>
                    )}
                </span>
            )}
            help={
                <HelpButton title={t('serverconfig.backup')}>
                    <HelpBody lead={t('serverconfig.backup_hint')}>
                        <HelpItem term={t('serverconfig.backup_several')} desc={t('serverconfig.backup_several_help')} />
                        <HelpItem term={t('serverconfig.backup_secrets')} desc={t('serverconfig.backup_secrets_help')} />
                        <HelpItem term={t('serverconfig.backup_testing')} desc={t('serverconfig.backup_not_boot_tested')} />
                    </HelpBody>
                </HelpButton>
            }>

            {status && !usable && (
                <div className="drawer-item font-md">
                    {t(status.supported ? 'serverconfig.backup_db_unsupported' : 'serverconfig.backup_not_pi')}
                </div>
            )}
            {settingUp && (
                <div className="drawer-item font-md text-warning">{t('serverconfig.backup_setting_up')}</div>
            )}

            {/* ── A run in progress ─────────────────────────────────────── */}
            {running && (
                <div className="drawer-item drawer-item--stack">
                    <span className="font-md text-warning">
                        {t(`serverconfig.backup_stage_${status.stage}`)}
                    </span>
                    <span className="font-md dim">
                        {t('serverconfig.backup_started', { when: formatDateTime(status.started_at, settings) })}
                    </span>
                </div>
            )}

            {/* ── The backup disks ──────────────────────────────────────── */}
            {Disks_.length > 0 && (
                <>
                    {Disks_.map(Disk => (
                        <div key={Disk.id} className="drawer-item">
                            <div className="col gap-xs grow">
                                <span className="font-md">{Disk.name}</span>
                                <span className="font-md dim">
                                    {[Disk.label, formatBytes(Disk.size),
                                      Disk.chosen_at && t('serverconfig.backup_added_on', { when: dayOf(Disk.chosen_at) }),
                                    ].filter(Boolean).join(' · ')}
                                </span>
                                <span className="font-md">
                                    {t(Disk.in_use ? 'serverconfig.backup_disk_in_use'
                                     : Disk.plugged_in ? 'serverconfig.backup_disk_plugged_in'
                                     : 'serverconfig.backup_disk_away')}
                                </span>
                                {several && (
                                    <span className="font-md dim">
                                        {Disk.last_good_at
                                            ? t('serverconfig.backup_last_good', { when: formatDateTime(Disk.last_good_at, settings) })
                                            : t('serverconfig.backup_never')}
                                    </span>
                                )}
                            </div>
                            <Gate run={COMMANDS.SYSTEM_BACKUP_RENAME}>
                                <button className="btn btn-icon" title={t('serverconfig.backup_rename')}
                                    onClick={() => setRenaming({ id: Disk.id, name: Disk.name })}>
                                    <EditIcon />
                                </button>
                            </Gate>
                            <Gate run={COMMANDS.SYSTEM_BACKUP_FORGET}>
                                <button className="btn btn-icon" title={t('serverconfig.backup_forget')}
                                    disabled={running} onClick={() => setForgetting(Disk)}>
                                    <DeleteIcon />
                                </button>
                            </Gate>
                        </div>
                    ))}

                    {!plugged && !status.restored && (
                        <div className="drawer-item font-md text-danger">
                            {t(several ? 'serverconfig.backup_none_plugged_in' : 'serverconfig.backup_not_plugged_in')}
                        </div>
                    )}

                    {/* Last good and next run are the card's headline, so they
                        ride its header (summaryOpen) rather than this body. */}
                    {/* A missed run is named by when it was DUE: its row is stamped
                        when the miss was noticed, at startup (Backup._noteMissed). */}
                    {Last_ && !Last_.ok && (
                        <div className="drawer-item font-md text-danger">
                            {Last_.due_at
                                ? t('serverconfig.backup_last_missed', { when: formatDateTime(Last_.due_at, settings) })
                                : t('serverconfig.backup_last_failed', {
                                    when: formatDateTime(Last_.at, settings),
                                    message: [several && Last_.disk, Last_.message].filter(Boolean).join(': '),
                                })}
                        </div>
                    )}

                    {schedule && canSchedule && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-sm">{t('serverconfig.backup_schedule')}</span>
                            <TimeSpecField value={schedule.spec} settings={settings}
                                onChange={spec => spec && editSchedule({ spec })} />
                            <DayChips value={schedule.mask}
                                onToggle={bit => editSchedule({ mask: schedule.mask ^ bit })} />
                            {!status.next_at && !schedDirty && !status.restored && (
                                <span className="font-md">{t('serverconfig.backup_unscheduled')}</span>
                            )}
                        </div>
                    )}

                    {/* Running FROM this disk: there is nothing to copy to. Home
                        carries the full banner; this says why the button is gone. */}
                    {status.restored && (
                        <div className="drawer-item font-md text-warning">⚠ {t('serverconfig.backup_restored')}</div>
                    )}

                    <div className="drawer-item">
                        {!status.restored && <Gate run={COMMANDS.SYSTEM_BACKUP_NOW}>
                            <button className="btn btn-secondary font-md py-xs px-lg"
                                disabled={running || !plugged}
                                onClick={() => start(COMMANDS.SYSTEM_BACKUP_NOW)}>
                                {t('serverconfig.backup_now')}
                            </button>
                        </Gate>}
                        {!status.restored && <Gate run={COMMANDS.SYSTEM_BACKUP_ADOPT}>
                            <button className="btn btn-secondary font-md py-xs px-lg"
                                disabled={running}
                                onClick={() => { setError(''); setProbe(null); setAdding(true); }}>
                                {t('serverconfig.backup_add')}
                            </button>
                        </Gate>}
                    </div>
                    {!inSheet && Trouble_}

                    {status.history?.length > 0 && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-sm">{t('serverconfig.backup_history')}</span>
                            {status.history.map(Row => Row.due_at ? (
                                <span key={Row.at} className="font-md">
                                    {formatDateTime(Row.due_at, settings)}
                                    {' — '}
                                    {t('serverconfig.backup_row_missed')}
                                </span>
                            ) : (
                                <span key={Row.at} className="font-md">
                                    {formatDateTime(Row.at, settings)}
                                    {' — '}
                                    {several && Row.disk && `${Row.disk} — `}
                                    {Row.ok ? t('serverconfig.backup_row_ok') : t('serverconfig.backup_row_failed')}
                                    {Row.duration_ms != null && <span className="dim">{` (${duration(Row.duration_ms, t)})`}</span>}
                                    {!Row.ok && Row.message && <span className="dim">{`: ${Row.message}`}</span>}
                                </span>
                            ))}
                        </div>
                    )}
                </>
            )}

            {/* ── No backup disk yet ────────────────────────────────────── */}
            {Disks_.length === 0 && <>{Chooser_}{Trouble_}</>}

            {/* ── Add a Disk ────────────────────────────────────────────── */}
            {/* ★ A sheet, not more rows on the card: below the recent backups the
                list, and any reason there is none, opened off the screen (user,
                2026-12-27). A confirmation draws under a sheet, so the sheet steps
                aside for one and comes back if it is cancelled. */}
            <Sheet open={inSheet && !adopting && !confirmSetUp} title={t('serverconfig.backup_add')}
                onClose={closeSheet}>
                {addedName && (
                    <div className="drawer-item drawer-item--stack">
                        <span className="font-lg">{t('serverconfig.backup_added', { name: addedName })}</span>
                        <span className="font-md">{t('serverconfig.backup_added_write')}</span>
                        <span className="font-md">{t('serverconfig.backup_use_body')}</span>
                    </div>
                )}
                {settingUp && (
                    <div className="drawer-item font-md text-warning">{t('serverconfig.backup_setting_up')}</div>
                )}
                {Chooser_}
                {Trouble_}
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

            <Sheet open={!!renaming} title={t('serverconfig.backup_rename')} showCancel={false}
                onClose={() => setRenaming(null)}
                headerActions={<>
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={() => setRenaming(null)}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.save')} disabled={!renaming?.name.trim()} onClick={rename}><SaveIcon /></button>
                </>}>
                <div className="col gap-md pt-sm px-lg pb-md">
                    <span className="font-md dim">{t('serverconfig.backup_name_hint')}</span>
                    <input type="text" value={renaming?.name ?? ''} maxLength={_NAME_MAX} autoFocus autoComplete="off"
                        onChange={e => setRenaming(R => ({ ...R, name: e.target.value }))}
                        onKeyDown={e => { if (e.key === 'Enter' && renaming?.name.trim()) rename(); }} />
                </div>
            </Sheet>

            <ModalConfirm
                open={!!forgetting}
                title={t('serverconfig.backup_forget_title', { disk: forgetting?.name ?? '' })}
                body={t(several ? 'serverconfig.backup_forget_body_several' : 'serverconfig.backup_forget_body')}
                confirmLabel={t('serverconfig.backup_forget')}
                danger={false}
                onConfirm={forget}
                onCancel={() => setForgetting(null)}
            />
        </CollapseCard>
        </Gate>
    );
}
