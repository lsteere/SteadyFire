// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardRemoteAccess.jsx — Server Config: reach this server from anywhere
// ============================================================================
// design/Remote_Access_Design.md §4.6. Everything here is a view of App.Remote
// (server/classes/client/tunnel/RemoteAccess.js); every decision is made there.
//
// Props:
//   open   — the page is visible (loads and polls while open)
//   send   — WebSocket send
//   focus  — deep-link token (the Remote access pip on the System Monitor)
//
// ★ NO SAVE HERE (Save rules, rule 6): Connect, Disconnect, Remove, Replace
// credential, Accept and Open are actions, acted on at once, even on a page whose
// header Save holds the other cards' drafts.
//
// ★ Status is words and a glyph, never colour alone.
//
// ★ POLL WHILE OPEN, the Backup card's precedent: state moves on its own
// (connecting, a certificate arriving once the DNS record is in), and a
// 5-second read of in-memory status costs nothing.
// ============================================================================

import { useState, useEffect, useCallback } from 'react';
import { COMMANDS, ERRORS } from '../../../shared/Shared.js';
import { useUser }  from '../context/UserContext.js';
import { useT }     from '../context/I18nContext.jsx';
import CollapseCard from '../parts/cardCollapse.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import Gate         from '../parts/gate.jsx';
import { SectionError } from '../parts/configComponents.jsx';
import { formatDate } from '../utils/display.js';
import { openRemote, isRemoteOrigin } from '../utils/remoteHandoff.js';

const _POLL_MS = 5000;
const _LE_AGREEMENT_URL = 'https://letsencrypt.org/repository/';

// The state as a person reads it: a glyph and a word, so nothing rests on colour.
const _STATE_GLYPH = { connected: '✓', connecting: '…', backoff: '↻', refused: '✕', stopped: '⏸', off: '–' };

export default function RemoteAccessCard({ open, send, focus }) {
    const { t, tError } = useT();
    const { settings }  = useUser();

    const [status,   setStatus]   = useState(null);
    const [code,     setCode]     = useState('');
    const [busy,     setBusy]     = useState(false);
    const [error,    setError]    = useState('');
    const [removing, setRemoving] = useState(false);

    const load = useCallback(() =>
        send(COMMANDS.SYSTEM_REMOTE_STATUS).then(setStatus).catch(e => setError(e?.message ?? '')), [send]);

    useEffect(() => {
        if (!open) return;
        setError('');
        load();
        const timer = setInterval(load, _POLL_MS);
        return () => clearInterval(timer);
    }, [open, load]);

    async function act(command, params) {
        setBusy(true);
        setError('');
        try {
            setStatus(await send(command, params));
            return true;
        } catch (e) {
            setError(e?.message || t('remote.failed'));
            return false;
        } finally {
            setBusy(false);
        }
    }

    async function redeem() {
        if (await act(COMMANDS.SYSTEM_REMOTE_REDEEM, { code: code.trim() })) setCode('');
    }

    // The handoff: this person, signed in, at the remote address (§4.4).
    async function handOff() {
        setError('');
        try { await openRemote(send); }
        catch (e) { setError(e?.code === ERRORS.INVALID_OPERATION ? t('remote.handoff_unavailable') : tError(e)); }
    }

    const registered = !!status?.registered;
    const state      = status?.state ?? 'off';
    const address    = status?.hostname ? `https://${status.hostname}` : null;
    const caa        = status?.caa;
    // A handoff lands only while the relay is connected and a certificate is held.
    const serving    = state === 'connected' && !!status?.certificate;
    const needs_caa  = registered && caa?.record && (caa.state === 'missing' || caa.state === 'wrong');

    const summary = registered ? (
        <span>{`${_STATE_GLYPH[state] ?? ''} ${t(`remote.state_${state}`)}`}</span>
    ) : null;

    return (
        <Gate run={COMMANDS.SYSTEM_REMOTE_STATUS}>
        <CollapseCard title={t('remote.title')} persistKey="serverconfig.remote" focus={focus}
            summaryBelow summaryOpen summary={summary}>

            {!status && !error && <div className="drawer-item dim font-sm">{t('common.loading')}</div>}

            {status && !registered && (
                <>
                    <div className="drawer-item drawer-item--stack">
                        <span>{t('remote.explain')}</span>
                        <span className="dim font-sm">{t('remote.explain_code')}</span>
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('remote.code')}</span>
                        <input
                            type="text"
                            value={code}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={e => setCode(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter' && code.trim()) redeem(); }}
                        />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">
                            {t('remote.terms_before')}
                            <a href={_LE_AGREEMENT_URL} target="_blank" rel="noopener noreferrer">{t('remote.terms_link')}</a>
                            {t('remote.terms_after')}
                        </span>
                        <span className="dim font-sm">{t('remote.relay', { relay: status.relay })}</span>
                    </div>
                    <div className="drawer-item">
                        <Gate run={COMMANDS.SYSTEM_REMOTE_REDEEM}>
                            <button className="btn btn-primary" disabled={busy || !code.trim()} onClick={redeem}>
                                {busy ? '…' : t('remote.connect')}
                            </button>
                        </Gate>
                    </div>
                </>
            )}

            {status && registered && (
                <>
                    {/* The state is the card's headline, so it rides the header
                        (summaryOpen) rather than this body — the Backup card's rule. */}
                    {status.reason && (
                        <div className="drawer-item dim font-sm">{status.reason}</div>
                    )}

                    {address && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="dim font-sm">{t('remote.address')}</span>
                            <span style={{ overflowWrap: 'anywhere' }}>{address}</span>
                            {!isRemoteOrigin(address) && (
                                <Gate run={COMMANDS.SESSION_HANDOFF}>
                                    <button className="btn btn-secondary font-md py-xs px-md"
                                        disabled={busy || !serving} onClick={handOff}>
                                        {t('remote.open')}
                                    </button>
                                </Gate>
                            )}
                        </div>
                    )}

                    {status.pending_name && (
                        <div className="drawer-item drawer-item--stack">
                            <span>{t('remote.rename', { name: status.pending_name })}</span>
                            <span className="dim font-sm">{t('remote.rename_explain')}</span>
                            <Gate run={COMMANDS.SYSTEM_REMOTE_ACCEPT_NAME}>
                                <button className="btn btn-secondary font-md py-xs px-md" disabled={busy}
                                    onClick={() => act(COMMANDS.SYSTEM_REMOTE_ACCEPT_NAME)}>
                                    {t('remote.accept')}
                                </button>
                            </Gate>
                        </div>
                    )}

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('remote.certificate')}</span>
                        <span>
                            {status.certificate
                                ? t('remote.cert_renews', { date: formatDate(status.renews_at ?? status.certificate.expires_at, settings) })
                                : needs_caa ? t('remote.cert_waiting_caa') : t('remote.cert_none')}
                        </span>
                        {status.certificate?.staging && <span className="dim font-sm">{t('remote.cert_staging')}</span>}
                        {status.certificate_error && <span className="dim font-sm" style={{ overflowWrap: 'anywhere' }}>{`⚠ ${status.certificate_error}`}</span>}
                    </div>

                    {needs_caa && (
                        <div className="drawer-item drawer-item--stack">
                            <span>{t(caa.state === 'wrong' ? 'remote.caa_wrong' : 'remote.caa_missing')}</span>
                            <span className="dim font-sm">{t('remote.caa_name', { name: caa.name })}</span>
                            <span className="dim font-sm">{t('remote.caa_type')}</span>
                            <code style={{ overflowWrap: 'anywhere' }}>{caa.record}</code>
                        </div>
                    )}

                    <div className="drawer-divider" />
                    <div className="drawer-item row gap-md wrap">
                        {state === 'stopped' || state === 'refused' ? (
                            <Gate run={COMMANDS.SYSTEM_REMOTE_CONNECT}>
                                <button className="btn btn-primary" disabled={busy} onClick={() => act(COMMANDS.SYSTEM_REMOTE_CONNECT)}>
                                    {t('remote.connect')}
                                </button>
                            </Gate>
                        ) : (
                            <Gate run={COMMANDS.SYSTEM_REMOTE_DISCONNECT}>
                                <button className="btn btn-secondary" disabled={busy} onClick={() => act(COMMANDS.SYSTEM_REMOTE_DISCONNECT)}>
                                    {t('remote.disconnect')}
                                </button>
                            </Gate>
                        )}
                        {state === 'connected' && (
                            <Gate run={COMMANDS.SYSTEM_REMOTE_ROTATE}>
                                <button className="btn btn-secondary" disabled={busy} onClick={() => act(COMMANDS.SYSTEM_REMOTE_ROTATE)}>
                                    {t('remote.rotate')}
                                </button>
                            </Gate>
                        )}
                        <Gate run={COMMANDS.SYSTEM_REMOTE_REMOVE}>
                            <button className="btn btn-secondary" disabled={busy} onClick={() => setRemoving(true)}>
                                {t('remote.remove')}
                            </button>
                        </Gate>
                    </div>
                </>
            )}

            {error && <SectionError msg={error} />}

            <ModalConfirm
                open={removing}
                title={t('remote.remove_title')}
                body={t('remote.remove_body', { name: status?.hostname ?? '' })}
                confirmLabel={t('remote.remove')}
                onConfirm={async () => { await act(COMMANDS.SYSTEM_REMOTE_REMOVE); setRemoving(false); }}
                onCancel={() => setRemoving(false)}
            />
        </CollapseCard>
        </Gate>
    );
}
