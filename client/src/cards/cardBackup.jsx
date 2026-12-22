// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardBackup.jsx — System Monitor: bootable backups to a removable disk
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
// ============================================================================

import { useState, useEffect, useCallback, useRef } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { useUser }  from '../context/UserContext.js';
import { useT }     from '../context/I18nContext.jsx';
import { useCardStatus }  from '../hooks/useCardStatus.js';
import { connectionLost } from '../hooks/useWebSocket.js';
import CollapseCard   from '../parts/cardCollapse.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import ModalConfirm   from '../parts/modalConfirm.jsx';
import Gate           from '../parts/gate.jsx';
import { SectionError, CommandFixBox } from '../parts/configComponents.jsx';
import { TimeSpecField, DayChips } from '../parts/timeSpec.jsx';
import { maskToDays, daysToMask } from '../parts/scheduleDoRow.js';
import { formatBytes, formatDateTime } from '../utils/display.js';

const _POLL_MS       = 3000;
const _ERASE_WAIT_MS = 90_000;

// What the root script calls the transport, in the words a person uses.
function diskName(Disk, t) {
    const kind = Disk.tran === 'mmc' ? t('serverconfig.backup_kind_sd')
               : Disk.tran === 'usb' ? t('serverconfig.backup_kind_usb')
               : t('serverconfig.backup_kind_disk');
    return [kind, Disk.model].filter(Boolean).join(' · ');
}

function duration(ms, t) {
    const s = Math.round((ms ?? 0) / 1000);
    return s < 60
        ? t('serverconfig.backup_duration_s', { s })
        : t('serverconfig.backup_duration_ms', { m: Math.floor(s / 60), s: s % 60 });
}

export default function BackupCard({ open, send, focus }) {
    const { t }        = useT();
    const { settings, user } = useUser();

    const [probe,    setProbe]    = useState(null);    // { host, disks } | null
    const [probing,  setProbing]  = useState(false);
    const [error,    setError]    = useState('');
    const [permErr,  setPermErr]  = useState(false);
    const [adopting, setAdopting] = useState(null);    // the disk awaiting the typed word
    const [erasing,  setErasing]  = useState(null);    // the dev being erased, or null
    const [forgetting, setForgetting] = useState(false);
    const [confirmSetUp, setConfirmSetUp] = useState(false);
    // The server may not start the setup itself (its own sudoers rule is gone or
    // older than the setup), so the card hands over the command instead.
    const [setUpRefused, setSetUpRefused] = useState(false);

    // The schedule being edited: the time spec without its days, and the days
    // as the chips' bitmask. A lit chip is a day it runs, literally — no days
    // stored (the default) lights all seven, and none lit saves as none.
    const [schedule, setSchedule] = useState(null);   // { spec, mask } | null
    // An edit not yet on the server — waiting for a time, or in flight.
    const [schedDirty,  setSchedDirty]  = useState(false);
    const inFlight = useRef(0);
    // The schedule is a config key, so changing it is SYSTEM_CONFIG_SET's
    // capability, not the card's.
    const canSchedule = canRun(user, COMMANDS.SYSTEM_CONFIG_SET);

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
        { on: open, poll: Status_ => Status_.running || Status_.setting_up, poll_ms: _POLL_MS });
    useEffect(() => { if (loadError) fail(loadError); }, [loadError, fail]);

    const lookForDisks = useCallback(() => {
        setProbing(true); setError(''); setPermErr(false);
        return send(COMMANDS.SYSTEM_BACKUP_DISKS)
            .then(setProbe).catch(fail).finally(() => setProbing(false));
    }, [send, fail]);

    useEffect(() => {
        if (!open) return;
        setError(''); setPermErr(false); setProbe(null); setSetUpRefused(false);
    }, [open]);

    // Could this server ever do bootable backups: a Raspberry Pi, on SQLite.
    const usable    = !!status?.supported && !!status.db_supported;
    const settingUp = !!status?.setting_up;

    // The disk list is only needed while there is no backup disk.
    useEffect(() => {
        if (open && usable && status.set_up && !settingUp
            && !status.target && !status.running && !probe) lookForDisks();
    }, [open, usable, settingUp, status, probe, lookForDisks]);

    // Seed the editor from what the server arms — unless it is mid-edit, so a
    // poll during a run cannot overwrite what the person is typing.
    useEffect(() => {
        if (!status?.time_spec || schedDirty) return;
        const { days, ...spec } = status.time_spec;
        setSchedule({ spec, mask: days ? daysToMask(days) : 0x7F });
    }, [status?.time_spec, schedDirty]);

    // ★ Kept as it changes (design/Save_Rules_Design.md rule 1): this card
    // has no Save. A clock time with no time picked yet would never fire, so
    // that one waits until a time is chosen.
    function editSchedule(patch) {
        const next = { ...schedule, ...patch };
        setSchedule(next);
        setSchedDirty(true);
        if (next.spec.type === 'fixed' && !next.spec.time) return;
        saveSchedule(next);
    }

    // Changes made in quick succession each go up; the editor waits for the
    // last before it takes the server's word again. A refusal puts it back
    // (the reseed above) and says why.
    async function saveSchedule(next) {
        setError('');
        inFlight.current++;
        const time_spec = { ...next.spec, days: maskToDays(next.mask) };
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { backup: { time_spec } } });
        } catch (e) { fail(e); }
        if (--inFlight.current > 0) return;
        await loadStatus();
        setSchedDirty(false);
    }

    async function start(command, params) {
        setError(''); setPermErr(false);
        try {
            await send(command, params);
            await loadStatus();
        } catch (e) { fail(e); }
    }

    // Erases the disk and makes it the backup disk. No backup starts: that is
    // Back Up Now or the schedule. The server gives the erase a minute.
    async function adopt(Disk) {
        setAdopting(null);
        setErasing(Disk.dev);
        setError(''); setPermErr(false);
        try {
            await send(COMMANDS.SYSTEM_BACKUP_ADOPT, {
                dev: Disk.dev, serial: Disk.serial, size: Disk.size, label: diskName(Disk, t),
            }, { timeout_ms: _ERASE_WAIT_MS });
        } catch (e) { fail(e); }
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
        setForgetting(false);
        setProbe(null);
        await start(COMMANDS.SYSTEM_BACKUP_FORGET);
    }

    // Opt-in (deploy/setup-backup.sh): until it has run, the card's whole job
    // is to offer it — a button, or the command where the server cannot start it.
    const needsSetup = usable && !settingUp
                    && (!status.set_up || permErr || (probe && !probe.host?.tools_ready));
    const canSetUp   = !!status?.can_set_up && !setUpRefused;
    async function checkAgain() {
        setPermErr(false); setProbe(null); setSetUpRefused(false);
        await loadStatus();
    }

    const Target_  = status?.target;
    const Last_    = status?.last;
    const running  = !!status?.running;

    return (
        <Gate run={COMMANDS.SYSTEM_BACKUP_STATUS}>
        <CollapseCard title={t('serverconfig.backup')} persistKey="serverconfig.backup" focus={focus}
            summaryBelow summaryOpen summary={Target_ && (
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
                    <HelpBody lead={t('serverconfig.backup_hint')} />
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

            {/* ── The adopted disk ──────────────────────────────────────── */}
            {Target_ && (
                <>
                    <div className="drawer-item drawer-item--stack">
                        <span className="font-md">{Target_.label}</span>
                        <span className="font-md dim">{formatBytes(Target_.size)}</span>
                    </div>

                    {/* Last good and next run are the card's headline, so they
                        ride its header (summaryOpen) rather than this body. */}
                    <div className="drawer-item drawer-item--stack">
                        {/* A missed run is named by when it was DUE: its row is stamped
                            when the miss was noticed, at startup (Backup._noteMissed). */}
                        {Last_ && !Last_.ok && (
                            <span className="font-md text-danger">
                                {Last_.due_at
                                    ? t('serverconfig.backup_last_missed', { when: formatDateTime(Last_.due_at, settings) })
                                    : t('serverconfig.backup_last_failed', {
                                        when: formatDateTime(Last_.at, settings), message: Last_.message ?? '',
                                    })}
                            </span>
                        )}
                        <span className="font-md dim">{t('serverconfig.backup_not_boot_tested')}</span>
                    </div>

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
                                disabled={running}
                                onClick={() => start(COMMANDS.SYSTEM_BACKUP_NOW)}>
                                {t('serverconfig.backup_now')}
                            </button>
                        </Gate>}
                        <Gate run={COMMANDS.SYSTEM_BACKUP_FORGET}>
                            <button className="btn btn-secondary font-md py-xs px-lg"
                                disabled={running}
                                onClick={() => setForgetting(true)}>
                                {t('serverconfig.backup_forget')}
                            </button>
                        </Gate>
                    </div>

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
                                    {Row.ok ? t('serverconfig.backup_row_ok') : t('serverconfig.backup_row_failed')}
                                    {Row.duration_ms != null && <span className="dim">{` (${duration(Row.duration_ms, t)})`}</span>}
                                    {!Row.ok && Row.message && <span className="dim">{`: ${Row.message}`}</span>}
                                </span>
                            ))}
                        </div>
                    )}
                </>
            )}

            {/* ── No disk yet: what the server can see ──────────────────── */}
            {usable && !Target_ && !running && !settingUp && !needsSetup && (
                <>
                    {probe?.host && (
                        <div className="drawer-item font-md dim">
                            {t('serverconfig.backup_needs', { size: formatBytes(probe.host.needed_bytes) })}
                        </div>
                    )}
                    {probe && probe.disks.length === 0 && (
                        <div className="drawer-item font-md">{t('serverconfig.backup_no_disks')}</div>
                    )}
                    {probe?.disks.map(Disk => (
                        <div key={Disk.dev} className="drawer-item drawer-item--stack">
                            <span className="font-md">{diskName(Disk, t)} · {formatBytes(Disk.size)}</span>
                            {Disk.verdict === 'eligible' ? (
                                <Gate run={COMMANDS.SYSTEM_BACKUP_ADOPT}>
                                    <button className="btn btn-secondary font-md py-xs px-lg"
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
            )}

            <div className="col py-md px-lg">
                <SectionError msg={error} />
                {/* Until the disks have been read, which the tool working proves. */}
                {status?.setup_error && !settingUp && !probe && (
                    <SectionError msg={t('serverconfig.backup_setup_failed', { message: status.setup_error })} />
                )}
                {needsSetup && canSetUp && (
                    <Gate run={COMMANDS.SYSTEM_BACKUP_SET_UP}>
                        <span className="font-md">{t('serverconfig.backup_setup_offer')}</span>
                        <button className="btn btn-secondary font-md py-xs px-lg" style={{ alignSelf: 'flex-start' }}
                            onClick={() => setConfirmSetUp(true)}>
                            {t('serverconfig.backup_setup_button')}
                        </button>
                    </Gate>
                )}
                {needsSetup && !canSetUp && (
                    <>
                        <CommandFixBox msg={t('serverconfig.backup_setup_needed')} commands={[status?.setup_command]} />
                        <button className="btn btn-secondary font-md py-xs px-lg" style={{ alignSelf: 'flex-start' }}
                            onClick={checkAgain}>
                            {t('serverconfig.backup_look_again')}
                        </button>
                    </>
                )}
            </div>

            {/* Adopting ERASES the disk: the typed word, the Shutdown precedent. */}
            <ModalConfirm
                open={!!adopting}
                title={t('serverconfig.backup_use_title')}
                body={adopting ? (
                    <div className="col gap-md">
                        <span>{t('serverconfig.backup_use_body', { disk: `${diskName(adopting, t)} · ${formatBytes(adopting.size)}` })}</span>
                        <span>{t('serverconfig.backup_use_secrets')}</span>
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

            <ModalConfirm
                open={forgetting}
                title={t('serverconfig.backup_forget_title')}
                body={t('serverconfig.backup_forget_body')}
                confirmLabel={t('serverconfig.backup_forget')}
                danger={false}
                onConfirm={forget}
                onCancel={() => setForgetting(false)}
            />
        </CollapseCard>
        </Gate>
    );
}
