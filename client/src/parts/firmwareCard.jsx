// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// firmwareCard.jsx — the System Monitor's Firmware card
// ============================================================================
// Every device whose maker has published a newer version, and the button that
// installs it. One card for the whole house.
//
// ★ THIS REPLACED A CARD ON EVERY DEVICE PAGE, and the reason is worth keeping:
// nobody opens a working lock's page. Firmware is the one device fact a person
// has no prompt to go looking for, so a surface that waits to be visited is a
// surface that never reports. It is a maintenance question about the house, and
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
import CollapseCard from './collapseCard.jsx';
import ModalConfirm from './modalConfirm.jsx';
import HelpButton, { HelpBody, HelpItem } from './helpBody.jsx';
import styles from './firmwareCard.module.css';

// Re-read cadence while an install runs. A firmware transfer takes minutes, so
// this is about the row not looking frozen — not about catching every percent.
const POLL_MS = 5000;

// States that mean something is happening, from the ProtocolAdapter contract.
const RUNNING = new Set(['checking', 'downloading', 'applying']);

export default function FirmwareCard({ firmware, send, onOpenCid, t }) {
    const { user } = useUser();
    const canInstall = canRun(user, COMMANDS.NODE_UPDATE_FIRMWARE);

    // node_cid → { state, progress } for devices we have started updating.
    // Only these are polled: the sweep's list is otherwise static between
    // sweeps, and polling every listed device would put a read loop behind a
    // card that is usually just a list.
    const [live,    setLive]    = useState({});
    const [confirm, setConfirm] = useState(null);   // the row awaiting confirmation
    const [busy,    setBusy]    = useState(null);   // node_cid mid-request
    const [error,   setError]   = useState(null);

    const watching = Object.keys(live).filter(cid => RUNNING.has(live[cid]?.state));
    const aliveRef = useRef(true);
    useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);

    useEffect(() => {
        if (watching.length === 0) return;
        const tick = () => {
            for (const node_cid of watching) {
                send(COMMANDS.NODE_GET_FIRMWARE, { node_cid })
                    .then(res => {
                        if (!aliveRef.current) return;
                        setLive(L => ({ ...L, [node_cid]: { state: res.state, progress: res.progress } }));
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
            await send(COMMANDS.NODE_UPDATE_FIRMWARE, {
                node_cid: Row_.node_cid,
                version:  Row_.available.version,
            });
            // Seed the row as running so the poll above starts immediately
            // rather than after the first interval.
            setLive(L => ({ ...L, [Row_.node_cid]: { state: 'downloading', progress: null } }));
        } catch (err) {
            setError(t('firmware.update_failed', { error: err.message }));
        } finally {
            setBusy(null);
        }
    }

    const Devices_ = firmware?.devices ?? [];

    return (
        <>
        <CollapseCard
            title={t('firmware.title')}
            persistKey="monitor-firmware"
            summaryBelow
            summary={
                <span className="row-inline gap-lg wrap">
                    <span className="dim font-sm">{t('firmware.summary')}</span>
                    <span className="count-badge">{firmware?.count ?? 0}</span>
                </span>
            }
            help={
                <HelpButton title={t('help.firmware.title')}>
                    <HelpBody lead={t('help.firmware.lead')}>
                        <HelpItem term={t('firmware.install')}  desc={t('help.firmware.install')} />
                        <HelpItem term={t('firmware.sweep')}    desc={t('help.firmware.sweep')} />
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
                    {firmware?.checked ? t('firmware.none_waiting') : t('firmware.not_checked_yet')}
                </span>
            )}

            {Devices_.map(Row_ => {
                const Live_    = live[Row_.node_cid];
                const running  = RUNNING.has(Live_?.state);
                const failed   = Live_?.state === 'failed';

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
                            {!running && canInstall && (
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

                        {Row_.available.release_notes_url && (
                            <a className="text-accent font-sm"
                               href={Row_.available.release_notes_url}
                               target="_blank" rel="noreferrer">
                                {t('firmware.release_notes')}
                            </a>
                        )}

                        {running && (
                            <>
                            <span className="font-sm">{t(`firmware.state_${Live_.state}`)}</span>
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
                            <span className="dim font-sm">{t('firmware.running_note')}</span>
                            </>
                        )}

                        {/* Stated in words, not colour — see the red/green note
                            in the palette rules. */}
                        {failed && <span className="text-warning font-sm">{t('firmware.state_failed')}</span>}
                    </div>
                );
            })}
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
