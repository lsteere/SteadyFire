// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardOsUpdates.jsx — System Settings → Operating System Updates
// ============================================================================
// One thing on one card, as Backup is on the Monitor: the switch and the time,
// and how the updates are going. The switch and the time are part of the
// page's DRAFT (`draft`, kept by its header Save); Update now is an action and
// happens at once (design/Save_Rules_Design.md rule 6). Everything else is a
// view of App.OsUpdates (server/classes/host/OsUpdates.js).
//
// ★ THE TIME IS SHOWN ONLY WHILE NO BACKUP IS SCHEDULED. With one, the updates
// follow each scheduled backup (user decision, 2026-11-25), and the row says
// when that next is; the time comes back on its own when backups stop.
//
// Props:
//   open, send, focus
//   draft    — { enabled, spec, mask } | null (null until the config loads)
//   saved    — config.os_updates as last saved; a Save changes it, and the
//              status (when the next run is) is read again
//   onDraft  — called with the fields that changed
// ============================================================================

import { useState, useEffect, useCallback } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useUser }  from '../context/UserContext.js';
import { useT }     from '../context/I18nContext.jsx';
import CollapseCard   from '../parts/cardCollapse.jsx';
import ModalConfirm   from '../parts/modalConfirm.jsx';
import Gate           from '../parts/gate.jsx';
import { SectionError, SectionHeading, ToggleRow } from '../parts/configComponents.jsx';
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

export default function OsUpdatesCard({ open, send, focus, draft, saved, onDraft }) {
    const { t }        = useT();
    const { settings } = useUser();

    const [status,     setStatus]     = useState(null);
    const [error,      setError]      = useState('');
    const [confirming, setConfirming] = useState(false);

    const loadStatus = useCallback(() =>
        send(COMMANDS.SYSTEM_OS_UPDATES_STATUS)
            .then(Status_ => { setStatus(Status_); setError(''); })
            .catch(e => setError(e.message)),
        [send]);

    useEffect(() => { if (open) loadStatus(); }, [open, loadStatus, saved]);

    // A run takes minutes; follow it while the page is open.
    useEffect(() => {
        if (!open || !status?.running) return;
        const id = setInterval(loadStatus, _POLL_MS);
        return () => clearInterval(id);
    }, [open, status?.running, loadStatus]);

    async function updateNow() {
        setConfirming(false);
        setError('');
        try {
            await send(COMMANDS.SYSTEM_OS_UPDATES_NOW);
            await loadStatus();
        } catch (e) {
            // sudo said no: the tool is there but this server's rule predates it.
            setError(e?.message === 'PERMISSION_DENIED' ? t('serverconfig.os_updates_permission') : e.message);
        }
    }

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
            )}>
            <div className="drawer-item font-md dim">{t('serverconfig.os_updates_hint')}</div>

            {status && !status.available && (
                <div className="drawer-item font-md">{t('serverconfig.os_updates_unavailable')}</div>
            )}

            {status?.available && (
                <>
                    {/* ── The setting (the page's draft) ───────────────────── */}
                    {draft && (
                        <ToggleRow labelKey="serverconfig.os_updates_auto" descKey="serverconfig.help_os_updates_auto"
                            checked={draft.enabled}
                            onChange={e => onDraft({ enabled: e.target.checked })} />
                    )}

                    {draft?.enabled && (status.follows_backup ? (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-md">{t('serverconfig.os_updates_after_backup')}</span>
                            <span className="font-md dim">{t('serverconfig.os_updates_after_backup_hint')}</span>
                        </div>
                    ) : (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-sm">{t('serverconfig.os_updates_schedule')}</span>
                            <TimeSpecField value={draft.spec} settings={settings}
                                onChange={spec => spec && onDraft({ spec })} />
                            <DayChips value={draft.mask}
                                onToggle={bit => onDraft({ mask: draft.mask ^ bit })} />
                            {draft.mask === 0 && (
                                <span className="font-md text-warning">{t('serverconfig.os_updates_unscheduled')}</span>
                            )}
                        </div>
                    ))}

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

            <SectionError msg={error} />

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
