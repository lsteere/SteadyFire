// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardOsUpdates.jsx — System Maintenance → Operating System Updates
// ============================================================================
// The switch is System Settings → Features (`features.os_updates`), and off
// hides this card; everything else is here, laid out as the Backup card is —
// the time, how the updates are going, and Update now. A view of App.OsUpdates
// (server/classes/host/OsUpdates.js).
//
// The time is kept as it changes: useTimeSchedule, shared with the Backup card.
//
// ★ THE TIME IS SHOWN ONLY WHILE NO BACKUP IS SCHEDULED. With one, the updates
// follow each scheduled backup (user decision, 2026-11-25), and the card says
// when that next is; the time comes back on its own when backups stop.
// ============================================================================

import { useState } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useUser }    from '../context/UserContext.js';
import { useT }       from '../context/I18nContext.jsx';
import { useFeature } from '../hooks/useFeature.js';
import { useCardStatus }  from '../hooks/useCardStatus.js';
import { useTimeSchedule } from '../hooks/useTimeSchedule.js';
import { connectionLost } from '../hooks/useWebSocket.js';
import CollapseCard   from '../parts/cardCollapse.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import ModalConfirm   from '../parts/modalConfirm.jsx';
import Gate           from '../parts/gate.jsx';
import { SectionError, SectionHeading } from '../parts/configComponents.jsx';
import { TimeSpecField, DayChips } from '../parts/timeSpec.jsx';
import { formatDateTime } from '../utils/display.js';

const _POLL_MS = 5000;

// A long run (a kernel update brings dozens) names this many, then counts the rest.
const _PACKAGES_NAMED = 20;

function lastLine(Last_, t, settings) {
    const when = formatDateTime(Last_.finished_at ?? Last_.at, settings);
    if (!Last_.ok) return t('serverconfig.os_updates_last_failed', { when, message: Last_.message ?? '' });
    const count = Last_.packages?.length ?? 0;
    return count === 0
        ? t('serverconfig.os_updates_last_none', { when })
        : t('serverconfig.os_updates_last_ok', { when, count });
}

function packageNames(Packages_, t) {
    const names = Packages_.slice(0, _PACKAGES_NAMED).map(Pkg => Pkg.name).join(', ');
    const more  = Packages_.length - _PACKAGES_NAMED;
    return more > 0 ? t('serverconfig.os_updates_and_more', { names, count: more }) : names;
}

export default function OsUpdatesCard({ open, send, focus }) {
    const { t }              = useT();
    const { settings }       = useUser();
    const on                 = useFeature('os_updates');

    const [error,      setError]      = useState('');
    const [confirming, setConfirming] = useState(false);

    // A run takes minutes; follow it while the page is open.
    const { status, loadStatus, loadError } = useCardStatus(send, COMMANDS.SYSTEM_OS_UPDATES_STATUS,
        { on: open && on, poll: Status_ => Status_.running, poll_ms: _POLL_MS });

    // A reply lost with the connection says nothing about what was asked; the
    // status asked for when the server is back does.
    const fail = (e) => { if (!connectionLost(e)) setError(e.message); };

    const { schedule, editSchedule, schedDirty, canSchedule } = useTimeSchedule(send, {
        config_key: 'os_updates', time_spec: status?.time_spec, loadStatus,
        onSaving: () => setError(''), onError: fail,
    });

    async function updateNow() {
        setConfirming(false);
        setError('');
        try {
            await send(COMMANDS.SYSTEM_OS_UPDATES_NOW);
            await loadStatus();
        } catch (e) {
            // sudo said no: the tool is there but this server's rule predates it.
            if (e?.message === 'PERMISSION_DENIED') setError(t('serverconfig.os_updates_permission'));
            else fail(e);
        }
    }

    if (!on) return null;

    const Last_   = status?.last ?? null;
    const running = !!status?.running;

    return (
        <Gate run={COMMANDS.SYSTEM_OS_UPDATES_STATUS}>
        <CollapseCard title={t('serverconfig.os_updates')} persistKey="serverconfig.os_updates" focus={focus}
            summaryBelow summaryOpen summary={status?.available && (
                <span className="col gap-xs">
                    {Last_ && <span>{lastLine(Last_, t, settings)}</span>}
                    {status.next_at && (
                        <span>{status.follows_backup
                            ? t('serverconfig.os_updates_next_after_backup', { when: formatDateTime(status.next_at, settings) })
                            : t('serverconfig.os_updates_next', { when: formatDateTime(status.next_at, settings) })}</span>
                    )}
                </span>
            )}
            help={
                <HelpButton title={t('serverconfig.os_updates')}>
                    <HelpBody lead={t('serverconfig.os_updates_hint')} />
                </HelpButton>
            }>

            {status && !status.available && (
                <div className="drawer-item font-md">{t('serverconfig.os_updates_unavailable')}</div>
            )}

            {status?.available && (
                <>
                    {/* ── When ──────────────────────────────────────────────── */}
                    {status.follows_backup ? (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-md">{t('serverconfig.os_updates_after_backup')}</span>
                            <span className="font-md dim">{t('serverconfig.os_updates_after_backup_hint')}</span>
                        </div>
                    ) : schedule && canSchedule && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-sm">{t('serverconfig.os_updates_schedule')}</span>
                            <TimeSpecField value={schedule.spec} settings={settings}
                                onChange={spec => spec && editSchedule({ spec })} />
                            <DayChips value={schedule.mask}
                                onToggle={bit => editSchedule({ mask: schedule.mask ^ bit })} />
                            {!status.next_at && !schedDirty && (
                                <span className="font-md text-warning">{t('serverconfig.os_updates_unscheduled')}</span>
                            )}
                        </div>
                    )}

                    {/* ── How it is going ──────────────────────────────────── */}
                    <div className="drawer-divider" />
                    <SectionHeading>{t('serverconfig.os_updates_last')}</SectionHeading>

                    {running ? (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-md text-warning">{t('serverconfig.os_updates_running')}</span>
                            <span className="font-md dim">
                                {t('serverconfig.os_updates_started', { when: formatDateTime(status.started_at, settings) })}
                            </span>
                        </div>
                    ) : Last_ ? (
                        <div className="drawer-item drawer-item--stack">
                            <span className={`font-md${Last_.ok ? '' : ' text-danger'}`}>{lastLine(Last_, t, settings)}</span>
                            {Last_.packages?.length > 0 && (
                                <span className="font-sm dim">{packageNames(Last_.packages, t)}</span>
                            )}
                        </div>
                    ) : (
                        <div className="drawer-item font-md dim">{t('serverconfig.os_updates_never')}</div>
                    )}

                    {status.restart_pending && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-md text-warning">⚠ {t('serverconfig.os_updates_restart_pending')}</span>
                            {Last_?.reboot_error && <span className="font-md dim">{Last_.reboot_error}</span>}
                        </div>
                    )}

                    <Gate run={COMMANDS.SYSTEM_OS_UPDATES_NOW}>
                        <div className="drawer-item">
                            <button className="btn btn-secondary font-md py-xs px-lg"
                                disabled={running} onClick={() => setConfirming(true)}>
                                {t('serverconfig.os_updates_now')}
                            </button>
                        </div>
                    </Gate>
                </>
            )}

            <SectionError msg={error || loadError?.message} />

            <ModalConfirm
                open={confirming}
                title={t('serverconfig.os_updates_now_title')}
                body={t('serverconfig.os_updates_now_body')}
                confirmLabel={t('serverconfig.os_updates_now')}
                danger={false}
                onConfirm={updateNow}
                onCancel={() => setConfirming(false)}
            />
        </CollapseCard>
        </Gate>
    );
}
