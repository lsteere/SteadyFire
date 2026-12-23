// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardServerUpdate.jsx — System Maintenance → Server Update
// ============================================================================
// Installs GitHub's latest release of this server and shows how it is going. A
// view of App.ServerUpdate (server/classes/host/ServerUpdate.js); the install
// itself is deploy/server-update.sh, run as root by its own unit, which goes
// back to the version before by itself when the new one does not work
// (design/Server_Update_Design.md §13.1).
//
// ★ UPDATE NOW IS OFFERED ONLY WHEN A NEWER RELEASE IS KNOWN (§17 Q5): the
// daily check (App.UpdateCheck) is what knows. With that check off the card
// says so and links to Advanced Features; there is no Check now.
//
// ★ A ONE-PRESS ACTION, so it keeps its words (Save rules rule 6), behind a
// confirm that says the server restarts and may go back.
//
// ★ EACH STEP SAYS WHERE IT IS IN WORDS — done, in progress, to come — never by
// a mark or a colour alone.
//
// ★ THE RUN RESTARTS THE SERVER. While it is away the app's own connection
// notice takes over; the card keeps the last step it was told and does not show
// the failed polls as errors. When the server is back, a version change reloads
// the page (utils/chunkRecovery.js) and the card asks again
// (hooks/useCardStatus.js).
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { REPO }     from '../../../shared/Brand.js';
import { useUser }  from '../context/UserContext.js';
import { useT }     from '../context/I18nContext.jsx';
import { useNav }   from '../context/NavContext.js';
import { useCardStatus }  from '../hooks/useCardStatus.js';
import { connectionLost } from '../hooks/useWebSocket.js';
import CollapseCard from '../parts/cardCollapse.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import Gate         from '../parts/gate.jsx';
import { SectionError } from '../parts/configComponents.jsx';
import { formatDateTime } from '../utils/display.js';
import { pageAllowed }    from '../utils/pageAccess.js';
import { copyText }       from '../utils/clipboard.js';
import { SERVER_UPDATE_STEPS, serverUpdateStep } from '../utils/jobText.js';

const _POLL_MS = 5000;

// Whether the server is still to hear from GitHub: not asked yet (it asks a
// minute after it starts), or no answer the last time.
const awaiting = (Status_) => Status_.check_enabled && (!Status_.latest || !!Status_.check_failed);

// While a run is going, while something is holding Update now back, or until
// GitHub answers: the card picks each change up when it comes.
const moving = (Status_) => Status_.running || !!Status_.blocked || awaiting(Status_);

// What can hold Update now back, each with words of its own; any other (a
// protocol's own reason) is shown as the server words it.
const _BLOCKED_CODES = ['backup_running', 'os_updating', 'border_router_installing',
                        'upkeep_running', 'pairing', 'firmware_updating'];

// "v0.16.0" (a release tag) → "0.16.0", the way the runner writes a version.
const bare = (version) => (version ? String(version).replace(/^v/, '') : version);

// The steps a run shows, each with where it is: 'done' | 'now' | 'next'. Going
// back replaces everything after the last step that finished.
function stepRows(phase, phasesDone) {
    const now = serverUpdateStep(phase) ?? SERVER_UPDATE_STEPS[0];
    if (now === 'going_back') {
        const done = new Set((phasesDone ?? []).map(serverUpdateStep).filter(Boolean));
        return [
            ...SERVER_UPDATE_STEPS.filter(step => done.has(step) && step !== 'going_back')
                .map(step => ({ step, state: 'done' })),
            { step: 'going_back', state: 'now' },
        ];
    }
    const at = SERVER_UPDATE_STEPS.indexOf(now);
    return SERVER_UPDATE_STEPS.map((step, i) => ({ step, state: i < at ? 'done' : i === at ? 'now' : 'next' }));
}

// How the last run ended, in one line.
function lastLine(Last_, t, settings) {
    const when = formatDateTime(Last_.finished_at ?? Last_.at, settings);
    const from = Last_.from_version;
    const to   = Last_.to_version;
    if (Last_.ok)                         return t('serverupdate.last_ok', { from, to, when });
    if (Last_.code === 'rollback_failed') return t('serverupdate.last_rollback_failed', { to: to ?? '?', when });
    if (Last_.rolled_back)                return t('serverupdate.last_rolled_back', { from, to: to ?? '?', when });
    return t('serverupdate.last_failed', { when });
}

// Why the server does not know whether a newer version is out, and when it asks
// again.
function checkFailedLine({ code, status, retry_at }, t, settings) {
    const why = t(`serverupdate.check_${code}`, { status });
    return retry_at ? `${why} ${t('serverupdate.check_again', { when: formatDateTime(retry_at, settings) })}` : why;
}

export default function ServerUpdateCard({ open, send, focus }) {
    const { t }              = useT();
    const { settings, user } = useUser();
    const openSettings       = useNav()?.onServerConfigSection ?? null;
    const canOpenSettings    = !!openSettings && pageAllowed(user, { page: 'server_config' });

    const [error,      setError]      = useState('');
    const [confirming, setConfirming] = useState(false);
    const [log,        setLog]        = useState(null);    // null | '' (none kept) | text
    const [showLog,    setShowLog]    = useState(false);
    const [copied,     setCopied]     = useState(false);

    // Asked only by those who may: the page is open to `read`, and a refusal
    // asked for and dropped on every open is a fault nobody would see.
    const allowed = canRun(user, COMMANDS.SYSTEM_SERVER_UPDATE_STATUS);

    const { status, loadStatus, loadError } = useCardStatus(send, COMMANDS.SYSTEM_SERVER_UPDATE_STATUS,
        { on: open && allowed, poll: moving, poll_ms: _POLL_MS });

    const running = !!status?.running;
    const blocked = !!status?.blocked && !running;

    // What holds Update now back is said from the status, and goes when it does:
    // a refusal naming the same thing would outlive it.
    const blockedCode = status?.blocked?.code ?? null;
    useEffect(() => { setError(''); }, [blockedCode, running]);

    // A newer run's log is not the one on screen.
    const lastId = status?.last?.id ?? null;
    useEffect(() => { setLog(null); setShowLog(false); }, [lastId]);

    // A reply lost with the connection says nothing about what was asked; the
    // status asked for when the server is back does.
    const fail = (e) => { if (!connectionLost(e)) setError(e.message); };

    async function updateNow() {
        setConfirming(false);
        setError('');
        try {
            await send(COMMANDS.SYSTEM_SERVER_UPDATE_NOW);
        } catch (e) { fail(e); }
        await loadStatus();
    }

    async function toggleLog() {
        if (showLog) { setShowLog(false); return; }
        setShowLog(true);
        if (log !== null) return;
        try {
            const Res_ = await send(COMMANDS.SYSTEM_SERVER_UPDATE_FAILURE_LOG);
            setLog(Res_?.log ?? '');
        } catch (e) {
            setShowLog(false);
            fail(e);
        }
    }

    async function copyLog() {
        if (await copyText(log)) {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        }
    }

    const Last_    = status?.last ?? null;
    const latest   = bare(status?.latest);
    const version  = status?.running_version;
    const newer    = !!status?.update_available;
    const wentBack = !!Last_ && !Last_.ok && (Last_.rolled_back || Last_.code === 'rollback_failed');
    const blockedText = status?.blocked && (_BLOCKED_CODES.includes(status.blocked.code)
        ? t(`serverupdate.blocked_${status.blocked.code}`)
        : status.blocked.message);

    // "Up to date" only once GitHub has answered; the version alone until then.
    const versionLine = version && t(status.check_enabled && latest ? 'serverupdate.up_to_date' : 'serverupdate.version', { version });

    const summary = status && (running
        ? t('serverupdate.running', { version: bare(status.to_version) ?? latest ?? '?' })
        : newer
            ? t('serverupdate.available', { version: latest })
            : versionLine);

    return (
        <Gate run={COMMANDS.SYSTEM_SERVER_UPDATE_STATUS}>
        <CollapseCard title={t('serverupdate.title')} persistKey="serverupdate" focus={focus}
            summaryBelow summary={summary}
            help={
                <HelpButton title={t('serverupdate.title')}>
                    <HelpBody lead={t('serverupdate.hint')} />
                </HelpButton>
            }>

            {status && running && (
                // ── In progress ─────────────────────────────────────────────
                <div className="drawer-item drawer-item--stack">
                    <span className="font-md fw-bold">
                        {t('serverupdate.running', { version: bare(status.to_version) ?? latest ?? '?' })}
                    </span>
                    {status.started_at && (
                        <span className="font-md dim">
                            {status.by
                                ? t('serverupdate.started_by', { when: formatDateTime(status.started_at, settings), name: status.by })
                                : t('serverupdate.started', { when: formatDateTime(status.started_at, settings) })}
                        </span>
                    )}
                    <div className="col gap-xs font-md">
                        {stepRows(status.phase, status.phases_done).map(({ step, state }) => (
                            <span key={step} className={state === 'next' ? 'dim' : state === 'now' ? 'fw-bold' : ''}>
                                {t(`serverupdate.step_${step}`)} — {t(`serverupdate.state_${state}`)}
                            </span>
                        ))}
                    </div>
                    <span className="font-md dim">{t('serverupdate.restart_note')}</span>
                </div>
            )}

            {status && !running && (
                <>
                    {/* ── Where this server is ─────────────────────────────── */}
                    <div className="drawer-item drawer-item--stack">
                        {newer ? (
                            <>
                                <span className="font-md fw-bold">{t('serverupdate.available', { version: latest })}</span>
                                <span className="font-md">{t('serverupdate.runs', { version })}</span>
                                <a href={`https://github.com/${REPO}/releases/tag/${status.latest}`}
                                   target="_blank" rel="noopener noreferrer" className="font-md text-accent">
                                    {t('serverupdate.whats_new')}
                                </a>
                            </>
                        ) : (
                            <span className="font-md">{versionLine}</span>
                        )}
                        {awaiting(status) && (
                            <span className="font-md dim">
                                {status.check_failed ? checkFailedLine(status.check_failed, t, settings) : t('serverupdate.not_checked')}
                            </span>
                        )}
                        {!status.check_enabled && (
                            <span className="font-md dim">{t('serverupdate.check_off')}</span>
                        )}
                    </div>
                    {!status.check_enabled && canOpenSettings && (
                        <div className="drawer-item drawer-item--spread" onClick={() => openSettings('features')}>
                            <span className="font-md">{t('serverconfig.features')}</span>
                            <span className="font-lg dim">›</span>
                        </div>
                    )}

                    {/* ── How the last one went ────────────────────────────── */}
                    {Last_ && (
                        <div className="drawer-item drawer-item--stack">
                            <span className={`font-md${wentBack ? ' fw-bold' : ''}`}>{lastLine(Last_, t, settings)}</span>
                            {!Last_.ok && (Last_.cause_message || Last_.message) && (
                                <span className="font-md">
                                    {Last_.code === 'rollback_failed' ? Last_.message : (Last_.cause_message ?? Last_.message)}
                                </span>
                            )}
                            {Last_.failure_log && (
                                <button type="button" className="btn btn-secondary font-md py-xs px-lg" onClick={toggleLog}>
                                    {showLog ? t('serverupdate.details_hide') : t('serverupdate.details')}
                                </button>
                            )}
                            {showLog && log !== null && (log
                                ? (
                                    <>
                                        <pre className="raw-text font-sm">{log}</pre>
                                        <div>
                                            <button type="button" className="btn btn-secondary font-md py-xs px-lg" onClick={copyLog}>
                                                {copied ? t('common.copied') : t('common.copy')}
                                            </button>
                                        </div>
                                    </>
                                )
                                : <span className="font-md dim">{t('serverupdate.no_log')}</span>
                            )}
                        </div>
                    )}

                    {/* ── Why this server is updated another way ───────────── */}
                    {!status.available && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-md">{t(`serverupdate.unavailable_${status.unavailable_reason}`)}</span>
                            {newer && status.unavailable_reason !== 'not_ours' && (
                                <span className="font-md dim" style={{ overflowWrap: 'anywhere' }}>{t('matter.app_update_hint', { prefix: status.install_root })}</span>
                            )}
                        </div>
                    )}

                    {/* ── Update now ───────────────────────────────────────── */}
                    {status.available && newer && (
                        <Gate run={COMMANDS.SYSTEM_SERVER_UPDATE_NOW}>
                            <div className="drawer-item drawer-item--stack">
                                {blockedText && <span className="font-md">{blockedText}</span>}
                                <div>
                                    <button className="btn btn-secondary font-md py-xs px-lg"
                                        disabled={blocked} onClick={() => setConfirming(true)}>
                                        {wentBack ? t('serverupdate.try_again') : t('serverupdate.now')}
                                    </button>
                                </div>
                            </div>
                        </Gate>
                    )}
                </>
            )}

            {/* A status refused while a run is going is the server coming back, not a fault. */}
            <SectionError msg={error || (running ? '' : loadError?.message)} />

            <ModalConfirm
                open={confirming}
                title={t('serverupdate.now_title', { version: latest })}
                body={t('serverupdate.now_body', { version })}
                confirmLabel={t('serverupdate.now')}
                danger={false}
                onConfirm={updateNow}
                onCancel={() => setConfirming(false)}
            />
        </CollapseCard>
        </Gate>
    );
}
