// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// firmwareSection.jsx — the DEVICE's own firmware, on its own page
// ============================================================================
// The manufacturer's firmware running on the physical unit. Nothing to do with
// this server's release path: that ships us, this ships them.
//
// ★ NODE-LEVEL, AND THAT IS WHY IT IS NOT ON A SERVICE CARD. One unit runs one
// firmware however many services it presents, so a per-service control would be
// the same button drawn three times, each implying it did something narrower
// than it does.
//
// ★ THREE CALLS, THREE COSTS, and the UI is shaped by that split rather than
// hiding it. The installed version is a local read and is fetched on open. The
// CHECK leaves the house — it resolves against the vendor's distribution
// network — so it only ever runs because someone pressed the button, never on
// render. The INSTALL starts a transfer that ends with the device rebooting
// itself.
//
// ⚠ "No update" AND "could not ask" MUST NOT LOOK THE SAME. A failed lookup is
// shown as a failure; only a successful lookup that found nothing says
// "up to date". Collapsing them would leave a device unpatched while the page
// claimed it was current.
//
// Progress is POLLED, not pushed. The device reports it on its own attributes,
// which the adapter already indexes, so a read every few seconds answers it
// without a new event type — and the poll runs only while something is actually
// running.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';
import CollapseCard from './collapseCard.jsx';
import HelpButton, { HelpBody, HelpItem } from './helpBody.jsx';
import ModalConfirm from './modalConfirm.jsx';
import { SettingsIcon } from '../utils/Icons.jsx';
import styles from './firmwareSection.module.css';

// How often to re-read while a transfer is running. A firmware download takes
// minutes, so this is about the page not looking frozen, not about catching
// every percent — and the read is local to the server, touching no device.
const POLL_MS = 5000;

// The states the adapter contract defines. 'idle' is absent on purpose: it is
// the resting state and gets the version row, not a progress row.
const RUNNING = new Set(['checking', 'downloading', 'applying']);

export default function FirmwareSection({ node_cid, send, connected, showToast, expanded, onToggle }) {
    const { t } = useT();
    const { user } = useUser();

    const [info,    setInfo]    = useState(null);   // { supported, version, version_string, state, progress }
    const [update,  setUpdate]  = useState(null);   // the available update, once checked
    const [checked, setChecked] = useState(false);  // a check COMPLETED — distinguishes "none" from "not asked"
    const [busy,    setBusy]    = useState(false);
    const [confirm, setConfirm] = useState(false);

    const canCheck   = canRun(user, COMMANDS.NODE_CHECK_FIRMWARE);
    const canInstall = canRun(user, COMMANDS.NODE_UPDATE_FIRMWARE);

    // ---- The cheap read, on open and then on a timer while something runs ----
    const liveRef = useRef(true);
    useEffect(() => { liveRef.current = true; return () => { liveRef.current = false; }; }, []);

    async function refresh() {
        if (!node_cid || !connected) return;
        try {
            const res = await send(COMMANDS.NODE_GET_FIRMWARE, { node_cid });
            if (liveRef.current) setInfo(res);
        } catch { /* leave the last known state — a stale version beats a blank card */ }
    }

    useEffect(() => { refresh(); }, [node_cid, connected]);   // eslint-disable-line react-hooks/exhaustive-deps

    const running = RUNNING.has(info?.state);
    useEffect(() => {
        if (!running) return;
        const timer = setInterval(refresh, POLL_MS);
        return () => clearInterval(timer);
    }, [running, node_cid, connected]);   // eslint-disable-line react-hooks/exhaustive-deps

    // An update that finished is an update that no longer exists. Clearing on
    // the way back to idle stops the card offering to install a version the
    // device is now already running.
    useEffect(() => {
        if (info?.state === 'idle' && info?.version != null && update?.version === info.version) {
            setUpdate(null);
            setChecked(false);
        }
    }, [info?.state, info?.version]);   // eslint-disable-line react-hooks/exhaustive-deps

    // ---- The expensive ask --------------------------------------------------
    async function check() {
        if (busy) return;
        setBusy(true);
        try {
            const res = await send(COMMANDS.NODE_CHECK_FIRMWARE, { node_cid });
            setUpdate(res.update ?? null);
            setChecked(true);   // ← only on SUCCESS; a throw leaves this false
        } catch (err) {
            showToast?.(t('firmware.check_failed', { error: err.message }));
        } finally {
            setBusy(false);
        }
    }

    async function install() {
        setConfirm(false);
        if (!update) return;
        setBusy(true);
        try {
            // The version the user was SHOWN, not "whatever is newest now".
            await send(COMMANDS.NODE_UPDATE_FIRMWARE, { node_cid, version: update.version });
            showToast?.(t('firmware.started'));
            await refresh();
        } catch (err) {
            showToast?.(t('firmware.update_failed', { error: err.message }));
        } finally {
            setBusy(false);
        }
    }

    // Nothing known yet, and nothing to say. A device whose protocol reports no
    // version at all gets no card rather than an empty one.
    if (!info || (info.version == null && info.version_string == null && !info.supported)) return null;

    const installed = info.version_string || (info.version != null ? String(info.version) : null);

    return (
        <>
        <CollapseCard
            title={t('firmware.title')}
            titleIcon={<SettingsIcon />}
            expanded={expanded}
            onToggle={onToggle}
            help={
                <HelpButton title={t('help.firmware.title')}>
                    <HelpBody lead={t('help.firmware.lead')}>
                        <HelpItem term={t('firmware.installed')} desc={t('help.firmware.installed')} />
                        <HelpItem term={t('firmware.check')}     desc={t('help.firmware.check')} />
                        <HelpItem term={t('firmware.install')}   desc={t('help.firmware.install')} />
                    </HelpBody>
                </HelpButton>
            }
        >
            <div className="drawer-item drawer-item--spread">
                <span className="dim">{t('firmware.installed')}</span>
                <span className="font-md">{installed ?? t('firmware.unknown')}</span>
            </div>

            {/* Running — the progress row REPLACES the check/install controls,
                because the only useful thing to do during a transfer is wait.
                The bar is drawn only when the device says how far along it is;
                a device that reports Downloading without a percentage gets the
                word and no bar, rather than a bar stuck at zero. */}
            {running && (<>
                <div className="drawer-divider" />
                <div className="drawer-item drawer-item--stack">
                    <span className="font-md">{t(`firmware.state_${info.state}`)}</span>
                    {info.progress != null && (
                        <div className={styles.track} role="progressbar"
                             aria-valuenow={info.progress} aria-valuemin={0} aria-valuemax={100}>
                            <div className={styles.fill} style={{ width: `${info.progress}%` }} />
                        </div>
                    )}
                    {info.progress != null && (
                        <span className="dim">{t('firmware.percent', { n: info.progress })}</span>
                    )}
                    <span className="dim">{t('firmware.running_note')}</span>
                </div>
            </>)}

            {/* A rolled-back update is a FAILURE the device recovered from, and
                it is stated in words. The user is red/green impaired, so this
                never leans on colour to carry it. */}
            {info.state === 'failed' && (<>
                <div className="drawer-divider" />
                <div className="drawer-item">
                    <span className="text-warning">{t('firmware.state_failed')}</span>
                </div>
            </>)}

            {/* Vendor-managed protocols: say so plainly rather than showing a
                button that would only ever refuse. */}
            {!info.supported && (<>
                <div className="drawer-divider" />
                <div className="drawer-item">
                    <span className="dim">{t('firmware.vendor_managed')}</span>
                </div>
            </>)}

            {info.supported && !running && canCheck && (<>
                <div className="drawer-divider" />

                {update && (
                    <div className="drawer-item drawer-item--stack">
                        <span className="font-md">
                            {t('firmware.available', {
                                version: update.version_string || String(update.version),
                            })}
                        </span>
                        {update.release_notes_url && (
                            <a className="text-accent" href={update.release_notes_url}
                               target="_blank" rel="noreferrer">
                                {t('firmware.release_notes')}
                            </a>
                        )}
                    </div>
                )}

                {/* Checked, and there was nothing. Only reachable after a check
                    that actually SUCCEEDED. */}
                {checked && !update && (
                    <div className="drawer-item">
                        <span className="dim">{t('firmware.up_to_date')}</span>
                    </div>
                )}

                <div className="drawer-item row">
                    <button className="btn btn-secondary" disabled={busy || !connected} onClick={check}>
                        {busy ? t('firmware.checking') : t('firmware.check')}
                    </button>
                    {update && canInstall && (
                        <button className="btn btn-primary" disabled={busy || !connected}
                                onClick={() => setConfirm(true)}>
                            {t('firmware.install')}
                        </button>
                    )}
                </div>
            </>)}
        </CollapseCard>

        {/* The confirmation says what a firmware update actually COSTS — minutes
            offline and a reboot — because that is the part a person needs before
            agreeing, and it is not recoverable by tapping again.

            Not `danger`: installing the manufacturer's update is maintenance,
            not destruction, and a dialog that shouts at every consequential
            action stops being read at the one that destroys a configuration.
            The warning line carries the cost instead. */}
        <ModalConfirm
            open={confirm}
            title={t('firmware.confirm_title')}
            body={
                <>
                <p>{t('firmware.confirm_body', {
                    version: update ? (update.version_string || String(update.version)) : '',
                })}</p>
                <p>{t('firmware.confirm_warning')}</p>
                </>
            }
            confirmLabel={t('firmware.install')}
            danger={false}
            onConfirm={install}
            onCancel={() => setConfirm(false)}
        />
        </>
    );
}
