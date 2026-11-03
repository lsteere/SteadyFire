// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardThreadNetwork.jsx — which Thread network this server uses
// ============================================================================
// Every Thread network heard in the house, its border routers under it, and
// which one is this server's: the one new devices are paired onto, and the one
// its own border router runs. A NETWORK is chosen, not a router — several
// routers can run one network, and that is the redundancy Thread is built on.
//
//   Join this network  our own border router's: one tap. Another network's:
//                      paste its credentials, copied from the app that runs
//                      that border router (Apple, Google and Amazon do not
//                      share theirs). Choosing one our border router does not
//                      run moves our devices there one at a time, then SWITCHES
//                      our border router. The confirm names who goes first and
//                      who is at risk; the card follows the moves while they run.
//   Copy credentials   our own network's, for another server to join it.
//   Left behind        our devices on another network, each with Move.
//
// Every control here is an ACTION (Save rules, rule 6): it happens at once,
// after a confirm, and is never part of the page's draft.
//
// Props: send, protocol, showToast
// ============================================================================

import { useState, useEffect, useCallback } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import ModalConfirm from '../parts/modalConfirm.jsx';
import MoveNetworkButton from '../parts/buttonMoveNetwork.jsx';
import { SectionError } from '../parts/configComponents.jsx';
import { copyText } from '../utils/clipboard.js';
import { formatTime } from '../utils/display.js';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';

// How often the card asks while devices are moving: a move takes about 2 minutes.
const _JOIN_POLL_MS = 10_000;

export default function ThreadNetworkCard({ send, protocol, showToast, cardRef, className = 'card' }) {
    const { t } = useT();
    const { settings } = useUser() ?? {};

    const [state,    setState]    = useState(null);    // NETWORK_GET_ALL
    const [error,    setError]    = useState('');
    const [loading,  setLoading]  = useState(true);
    const [pasting,  setPasting]  = useState(null);    // network_id whose credentials are being pasted
    const [pasted,   setPasted]   = useState('');
    const [choice,   setChoice]   = useState(null);    // { params, network, moving } awaiting confirm
    const [checking, setChecking] = useState(false);
    const [copied,   setCopied]   = useState(null);    // hex shown when the clipboard refused

    const load = useCallback(async () => {
        setLoading(true);
        try {
            setState(await send(COMMANDS.NETWORK_GET_ALL, { protocol }));
            setError('');
        } catch (e) {
            setError(e.message || t('thread.load_failed'));
        } finally {
            setLoading(false);
        }
    }, [send, protocol]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => { load(); }, [load]);

    const joining = state?.joining?.status === 'moving';
    useEffect(() => {
        if (!joining) return undefined;
        const timer = setInterval(load, _JOIN_POLL_MS);
        return () => clearInterval(timer);
    }, [joining, load]);

    // Ask the server what choosing would do — who moves first, who is at risk,
    // and how long the border router waits — before asking the person.
    async function preview(params) {
        setChecking(true);
        try {
            const Result = await send(COMMANDS.NETWORK_SELECT, { protocol, ...params, dry_run: true });
            setChoice({ params, network: Result.network ?? Result.network_id, moving: Result.moving });
        } catch (e) {
            showToast?.(e.message);
        } finally {
            setChecking(false);
        }
    }

    async function choose() {
        const Choice = choice;
        setChoice(null);
        try {
            await send(COMMANDS.NETWORK_SELECT, { protocol, ...Choice.params });
            showToast?.(t(Choice.moving ? 'thread.join_started' : 'thread.chosen', { network: Choice.network }));
            setPasting(null);
            setPasted('');
            await load();
        } catch (e) {
            showToast?.(e.message);
        }
    }

    // Our own network needs nothing more; another one needs its credentials.
    function pickNetwork(N) {
        if (N.own) {
            preview({ own: true });
            return;
        }
        setPasting(N.network_id);
        setPasted('');
    }

    async function copyCredentials() {
        try {
            const { credentials } = await send(COMMANDS.NETWORK_GET_CREDENTIALS, { protocol });
            if (await copyText(credentials)) {
                setCopied(null);
                showToast?.(t('thread.copied'));
            } else {
                setCopied(credentials);
            }
        } catch (e) {
            showToast?.(e.message);
        }
    }

    const Selected = state?.selected ?? null;
    const target   = Selected ? Selected.network ?? Selected.network_id : null;

    const Joining = state?.joining ?? null;
    const Moving  = choice?.moving ?? null;
    const minutes = Moving ? Math.round(Moving.delay_ms / 60_000) : 0;

    return (
        <div ref={cardRef} className={className}>
            <div className="drawer-section-title">{t('matter.thread_section')}</div>

            {loading && !state && <div className="drawer-item font-md dim">{t('common.loading')}</div>}
            {error && <div className="drawer-item"><SectionError msg={error} /></div>}

            {state?.switching && (
                <div className="drawer-item font-md">
                    {t('thread.switching', {
                        network: state.switching.network ?? state.switching.network_id,
                        time:    formatTime(state.switching.at, settings),
                    })}
                </div>
            )}

            {joining && (
                <div className="drawer-item font-md">
                    {Joining.current_name
                        ? t('thread.joining', { network: Joining.network, done: Joining.done, total: Joining.total, name: Joining.current_name })
                        : t('thread.joining_finishing', { network: Joining.network })}
                </div>
            )}

            {Joining?.status === 'failed' && (
                <div className="drawer-item">
                    <SectionError msg={Joining.failed_name
                        ? t('thread.join_stopped', { network: Joining.network, name: Joining.failed_name, error: Joining.error, done: Joining.done })
                        : t('thread.join_stopped_switch', { network: Joining.network, error: Joining.error, done: Joining.done })} />
                </div>
            )}

            {state && state.networks.length === 0 && (
                <div className="drawer-item font-md dim">{t('thread.none_heard')}</div>
            )}

            {state?.networks.map(N => (
                <div key={N.network_id} className="drawer-item drawer-item--stack">
                    <div className="row items-center gap-md w-full">
                        <span className="font-md grow">
                            <strong>{N.network ?? N.network_id}</strong>
                            {N.selected && <span className="dim"> · {t('thread.in_use')}</span>}
                        </span>
                        {!N.selected && (
                            <button className="btn btn-secondary font-md py-xs px-md shrink-0"
                                    disabled={checking || !!state.switching || joining}
                                    onClick={() => pickNetwork(N)}>
                                {t('thread.join')}
                            </button>
                        )}
                    </div>
                    {N.border_routers.length === 0 && (
                        <span className="font-sm dim">{t('thread.no_router_heard')}</span>
                    )}
                    {N.border_routers.map(BR => (
                        <span key={`${BR.address}-${BR.name}`} className="font-sm dim">
                            {[BR.name, BR.address].filter(Boolean).join(' · ')}
                            {BR.here && ` · ${t('thread.this_server')}`}
                        </span>
                    ))}
                    {pasting === N.network_id && (
                        <div className="col gap-sm w-full">
                            <input type="text" className="mono" autoFocus value={pasted}
                                   placeholder={t('thread.paste_placeholder')}
                                   onChange={e => setPasted(e.target.value)} />
                            <span className="font-sm dim">{t('thread.paste_hint')}</span>
                            <div className="row gap-md">
                                <button className="btn btn-secondary font-md py-xs px-md"
                                        onClick={() => { setPasting(null); setPasted(''); }}>
                                    {t('common.cancel')}
                                </button>
                                <button className="btn btn-primary font-md py-xs px-md"
                                        disabled={!pasted.trim() || checking}
                                        onClick={() => preview({ credentials: pasted.trim() })}>
                                    {t('thread.join')}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            ))}

            {state && !state.border_router && (
                <div className="drawer-item font-md dim">
                    {t(Selected ? 'thread.no_border_router' : 'thread.no_border_router_none_chosen')}
                </div>
            )}

            {state?.border_router && (
                <div className="drawer-item drawer-item--stack">
                    <div className="col items-start">
                        <button className="btn btn-secondary font-md py-xs px-md" onClick={copyCredentials}>
                            {t('thread.copy')}
                        </button>
                    </div>
                    <span className="font-sm dim">{t('thread.copy_hint')}</span>
                    {copied && <input type="text" className="mono" readOnly value={copied}
                                      onFocus={e => e.target.select()} autoFocus />}
                </div>
            )}

            {state?.elsewhere.length > 0 && (
                <div className="drawer-item drawer-item--stack">
                    <span className="dim font-sm">{t('thread.elsewhere_title', { count: state.elsewhere.length })}</span>
                    {state.elsewhere.map(D => (
                        <div key={D.node_cid} className="row items-center gap-md w-full">
                            <span className="font-md grow">
                                {D.name}<span className="dim"> · {D.network ?? D.network_id}</span>
                            </span>
                            <MoveNetworkButton send={send} node_cid={D.node_cid} name={D.name} target={target}
                                               moving={D.moving} showToast={showToast} onMoved={load} />
                        </div>
                    ))}
                </div>
            )}

            <div className="drawer-item font-md dim">{t('matter.thread_hint')}</div>

            <ModalConfirm
                open={!!choice}
                title={t('thread.join_title', { network: choice?.network })}
                body={Moving
                    ? <div className="col gap-sm">
                        {!Moving.target_heard && <span>{t('thread.join_no_router', { network: choice.network })}</span>}
                        {Moving.first.length > 0 && (
                            <span>{t('thread.join_first', { network: choice.network, names: Moving.first.join(', ') })}</span>
                        )}
                        {Moving.left_behind.length > 0 && (
                            <span>{t('thread.join_left_behind', { names: Moving.left_behind.join(', ') })}</span>
                        )}
                        {Moving.others > 0 && (
                            <span>{t('thread.join_others', { count: Moving.others, minutes })}</span>
                        )}
                        <span>{t('thread.join_then_switch', { network: choice.network, minutes })}</span>
                      </div>
                    : t('thread.use_body', { network: choice?.network })}
                confirmLabel={t('thread.join')}
                danger={!!Moving && (Moving.left_behind.length > 0 || Moving.others > 0)}
                onConfirm={choose}
                onCancel={() => setChoice(null)}
            />
        </div>
    );
}
