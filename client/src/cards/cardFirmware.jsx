// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardFirmware.jsx — the System Monitor's Firmware card
// ============================================================================
// Every device whose maker has published a newer version, and the button that
// installs it. One card for the whole house.
//
// ★ THIS REPLACED A CARD ON EVERY DEVICE PAGE, and the reason is worth keeping:
// nobody opens a working lock's page. Firmware is the one device fact a person
// has no prompt to go looking for, so a surface that waits to be visited is a
// surface that never reports. It is a maintenance question about the server, and
// it belongs where the other house-level maintenance questions are answered.
//
// The list is NOT fetched here. It rides the SYSTEM_STATUS poll the Monitor
// already runs, filled by the server's daily sweep (App.Firmware) — so opening
// this card costs nothing and never reaches a vendor ledger. Only the per-device
// progress read below talks to the server on its own, and only while an install
// is actually running.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { useUser } from '../context/UserContext.js';
import { formatTime } from '../utils/display.js';
import CollapseCard from '../parts/cardCollapse.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import styles from './cardFirmware.module.css';

// Re-read cadence while an install runs. A firmware transfer takes minutes, so
// this is about the row not looking frozen — not about catching every percent.
const POLL_MS = 5000;

// States that mean something is happening, from the ProtocolAdapter contract.
const RUNNING = new Set(['checking', 'downloading', 'applying']);

export default function FirmwareCard({ firmware, send, onOpenCid, t }) {
    const { user, settings } = useUser();
    const canInstall = canRun(user, COMMANDS.NODE_UPDATE_FIRMWARE);

    // node_cid → this card's own reading of an install, from its 5s poll or
    // the install reply. Every status row also carries one (`Row_.live`), on
    // the slower 12s tick; the NEWER of the two by the server's `as_of` wins
    // (see liveOf). Only running rows are polled — polling every listed
    // device would put a read loop behind a card that is usually just a list.
    const [live,    setLive]    = useState({});
    const [confirm,  setConfirm]  = useState(null);   // the row awaiting confirmation
    const [busy,     setBusy]     = useState(null);   // node_cid mid-request
    const [error,    setError]    = useState(null);
    const [sweeping, setSweeping] = useState(false);
    // The sweep's own result, which supersedes the polled one until the next
    // poll catches up. Without this the card would redraw from a SYSTEM_STATUS
    // response that predates the sweep the user just watched finish, and a
    // Check Now that finds something new would appear to have found nothing.
    const [swept,    setSwept]    = useState(null);

    // The sweep's reply stands only until a status poll carries that sweep
    // too. Kept for good, it hid every later change — including a device
    // dropping off the list once its update installed.
    const sweptIsNewer = swept && (!firmware?.checked_at || swept.checked_at > firmware.checked_at);
    const Shown_    = sweptIsNewer ? swept : firmware;
    const Devices_  = Shown_?.devices ?? [];
    const Unmanaged = Shown_?.unmanaged ?? [];

    // ★ The newer reading, never "ours if we have one". The card's copy used to
    // be the only one, seeded by the tap and dropped the moment a poll read
    // Idle — which a device does between retries — so the row put Install back
    // mid-update, and a reopened card never knew an update was running at all.
    const liveOf = (Row_) => {
        const Mine = live[Row_.node_cid], Theirs = Row_.live;
        if (!Mine)   return Theirs;
        if (!Theirs) return Mine;
        return (Mine.as_of ?? '') > (Theirs.as_of ?? '') ? Mine : Theirs;
    };
    const watching = Devices_.filter(Row_ => RUNNING.has(liveOf(Row_)?.state)).map(Row_ => Row_.node_cid);

    const aliveRef = useRef(true);
    useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);

    useEffect(() => {
        if (watching.length === 0) return;
        const tick = () => {
            for (const node_cid of watching) {
                send(COMMANDS.NODE_GET_FIRMWARE, { node_cid })
                    .then(res => {
                        if (!aliveRef.current) return;
                        setLive(L => ({ ...L, [node_cid]: res }));
                    })
                    .catch(() => { /* a missed read is not a state change */ });
            }
        };
        const id = setInterval(tick, POLL_MS);
        return () => clearInterval(id);
    }, [watching.join(','), send]);   // eslint-disable-line react-hooks/exhaustive-deps

    async function install(Row_) {
        setConfirm(null);
        setBusy(Row_.node_cid);
        setError(null);
        try {
            // The version the user was SHOWN, never "whatever is newest now" —
            // a sweep between the render and the tap must not change what gets
            // installed.
            const res = await send(COMMANDS.NODE_UPDATE_FIRMWARE, {
                node_cid: Row_.node_cid,
                version:  Row_.available.version,
            });
            // The server's first reading, so the poll above starts at once.
            if (res?.live) setLive(L => ({ ...L, [Row_.node_cid]: res.live }));
        } catch (err) {
            setError(t('firmware.update_failed', { error: err.message }));
        } finally {
            setBusy(null);
        }
    }

    // Ask the server to run the sweep now rather than wait for the daily one.
    // Whole house, same pass the timer runs — see SYSTEM_FIRMWARE_SWEEP.
    async function checkNow() {
        if (sweeping) return;
        setSweeping(true);
        setError(null);
        try {
            setSwept(await send(COMMANDS.SYSTEM_FIRMWARE_SWEEP, {}));
        } catch (err) {
            // ⚠ A FAILED SWEEP IS NOT "UP TO DATE". Say so, and leave the last
            // known list standing rather than blanking it into a clean bill of
            // health nobody earned.
            setError(t('firmware.check_failed', { error: err.message }));
        } finally {
            setSweeping(false);
        }
    }

    return (
        <>
        <CollapseCard
            title={t('firmware.title')}
            persistKey="monitor-firmware"
            summaryBelow
            summary={
                <span className="row-inline gap-lg wrap">
                    <span className="dim font-sm">{t('firmware.summary')}</span>
                    <span className="count-badge">{Shown_?.count ?? 0}</span>
                </span>
            }
            help={
                <HelpButton title={t('help.firmware.title')}>
                    <HelpBody lead={t('help.firmware.lead')}>
                        <HelpItem term={t('firmware.install')}  desc={t('help.firmware.install')} />
                        <HelpItem term={t('firmware.check_now')} desc={t('help.firmware.check_now')} />
                        <HelpItem term={t('firmware.sweep')}     desc={t('help.firmware.sweep')} />
                    </HelpBody>
                </HelpButton>
            }
        >
            {error && <div className="text-warning font-sm">{error}</div>}

            {/* ⚠ "None waiting" and "not looked yet" are DIFFERENT SENTENCES.
                The server ships `checked` precisely so a count of zero cannot be
                read as a clean bill of health minutes after a restart, before
                the first sweep has run. */}
            {Devices_.length === 0 && (
                <span className="dim font-sm">
                    {Shown_?.checked ? t('firmware.none_waiting') : t('firmware.not_checked_yet')}
                </span>
            )}

            {Devices_.map(Row_ => {
                const Live_    = liveOf(Row_);
                const running  = RUNNING.has(Live_?.state);
                const failed   = Live_?.state === 'failed';
                // Installed, and the status poll has not dropped the row yet.
                const installed = !running && Live_?.version != null
                               && Live_.version >= Row_.available.version;

                return (
                    <div key={Row_.node_cid} className={styles.row}>
                        <div className="row-inline gap-sm wrap">
                            <span
                                className="grow font-md"
                                role={onOpenCid ? 'button' : undefined}
                                tabIndex={onOpenCid ? 0 : undefined}
                                onClick={onOpenCid ? () => onOpenCid(Row_.node_cid) : undefined}
                                onKeyDown={onOpenCid ? (e => {
                                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenCid(Row_.node_cid); }
                                }) : undefined}
                                style={{ cursor: onOpenCid ? 'pointer' : 'default' }}
                            >
                                {Row_.name}
                            </span>
                            {installed && (
                                <span className="font-sm shrink-0">
                                    {t('firmware.installed', {
                                        version: Row_.available.version_string || String(Row_.available.version),
                                    })}
                                </span>
                            )}
                            {/* A stalled run offers Install again: if the
                                middleware gave up, that is the only way on, and
                                if it has not, it refuses with its own words. */}
                            {(!running || Live_.stalled) && !installed && canInstall && (
                                <button
                                    className="btn btn-secondary shrink-0"
                                    disabled={busy === Row_.node_cid}
                                    onClick={() => setConfirm(Row_)}
                                >
                                    {t('firmware.install')}
                                </button>
                            )}
                        </div>

                        <span className="dim font-sm">
                            {t('firmware.version_move', {
                                from: Row_.version_string || String(Row_.version ?? '—'),
                                to:   Row_.available.version_string || String(Row_.available.version),
                            })}
                        </span>

                        {/* The URL comes from the vendor's DCL entry, and React
                            would render a javascript: href as given. */}
                        {/^https:\/\//i.test(Row_.available.release_notes_url ?? '') && (
                            <a className="text-accent font-sm"
                               href={Row_.available.release_notes_url}
                               target="_blank" rel="noreferrer">
                                {t('firmware.release_notes')}
                            </a>
                        )}

                        {/* ⚠ Still polled while stalled: a device that comes
                            back resumes reporting and the row picks it up. */}
                        {running && Live_.stalled && (
                            <span className="text-warning font-sm">
                                {t('firmware.state_stalled', {
                                    when:     formatTime(Live_.reported_at, settings),
                                    progress: Live_.progress ?? 0,
                                })}
                            </span>
                        )}

                        {running && !Live_.stalled && (
                            <>
                            <span className="font-sm">{t(`firmware.state_${Live_.state}`)}</span>
                            {/* Only from the second: a first attempt is just an
                                update. From then on it is the line that tells a
                                looping download from a slow one. */}
                            {Live_.attempt > 1 && (
                                <span className="text-warning font-sm">
                                    {t('firmware.attempt', { n: Live_.attempt })}
                                </span>
                            )}
                            {/* A bar only when the device says how far along it
                                is. Downloading with no percentage gets the word
                                alone — a bar pinned at zero would claim the
                                transfer had stalled. */}
                            {Live_.progress != null && (
                                <div className={styles.track} role="progressbar"
                                     aria-valuenow={Live_.progress} aria-valuemin={0} aria-valuemax={100}>
                                    <div className={styles.fill} style={{ width: `${Live_.progress}%` }} />
                                </div>
                            )}
                            {/* Power matters only once it INSTALLS: until then
                                the new image sits in a spare slot and the old
                                firmware keeps running. */}
                            <span className="dim font-sm">
                                {t(Live_.state === 'applying' ? 'firmware.running_note' : 'firmware.downloading_note')}
                            </span>
                            </>
                        )}

                        {/* Stated in words, not color — see the red/green note
                            in the palette rules. */}
                        {failed && <span className="text-warning font-sm">{t('firmware.state_failed')}</span>}
                    </div>
                );
            })}

            {/* ⚠ NAMING WHAT WE CANNOT SPEAK FOR. A YoLink device never appears
                in the sweep at all, so on a half-YoLink house this card silently
                omits half of it — which reads exactly like saying those devices
                are fine. This line is the difference between "nothing to do" and
                "not ours to do".

                DERIVED server-side from the adapters and the live index, so a
                protocol that gains the ability later drops off it by answering
                true, and one nobody owns a device on is never mentioned. */}
            {Unmanaged.length > 0 && (
                <div className={styles.footnote}>
                    <span className="dim font-sm">
                        {t('firmware.vendor_managed', { protocols: Unmanaged.join(', ') })}
                    </span>
                </div>
            )}

            {/* Check Now sits at the BOTTOM, under the list it refreshes, and is
                secondary: the daily sweep is the real mechanism and this is the
                escape hatch for somebody who just heard about a patch and does
                not want to wait up to a day for it. */}
            {canInstall && (
                <div className={styles.footnote}>
                    <button className="btn btn-secondary" disabled={sweeping} onClick={checkNow}>
                        {sweeping ? t('firmware.checking') : t('firmware.check_now')}
                    </button>
                    {Shown_?.checked_at && !sweeping && (
                        <span className="dim font-sm">
                            {t('firmware.last_checked', { when: new Date(Shown_.checked_at).toLocaleString() })}
                        </span>
                    )}
                </div>
            )}
        </CollapseCard>

        {/* The cost is the part a person needs before agreeing: minutes offline
            and a reboot they must not interrupt. Not `danger` — this is
            maintenance, and a dialog that shouts at everything stops being read
            at the one that destroys a configuration. */}
        <ModalConfirm
            open={!!confirm}
            title={t('firmware.confirm_title')}
            body={
                <>
                <p>{t('firmware.confirm_body', {
                    name:    confirm?.name ?? '',
                    version: confirm ? (confirm.available.version_string || String(confirm.available.version)) : '',
                })}</p>
                <p>{t('firmware.confirm_warning')}</p>
                </>
            }
            confirmLabel={t('firmware.install')}
            danger={false}
            onConfirm={() => install(confirm)}
            onCancel={() => setConfirm(null)}
        />
        </>
    );
}
