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
//                      share theirs). Only records the choice; nothing moves.
//   Left behind        our devices on another network, each with Move.
//   Switch             our border router, onto the chosen network, last. The
//                      server refuses while devices still need it.
//   Copy credentials   our own network's, for another server to join it.
//   Start              our own border router, running no network (as
//                      setup-otbr.sh leaves it), starts one with a new key.
//                      Not offered on a radio already on a network. Does not
//                      choose it: Join this network is the next tap.
//   Setup command      no border router installed here: the line to run.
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
import { SectionError, CommandFixBox } from '../parts/configComponents.jsx';
import { copyText } from '../utils/clipboard.js';
import { useT } from '../context/I18nContext.jsx';

export default function ThreadNetworkCard({ send, protocol, showToast, cardRef, className = 'card' }) {
    const { t } = useT();

    const [state,    setState]    = useState(null);    // NETWORK_GET_ALL
    const [error,    setError]    = useState('');
    const [loading,  setLoading]  = useState(true);
    const [pasting,  setPasting]  = useState(null);    // network_id whose credentials are being pasted
    const [pasted,   setPasted]   = useState('');
    const [choice,   setChoice]   = useState(null);    // { params, network, own } awaiting confirm
    const [switching, setSwitching] = useState(null);  // 'asking' | 'busy' for the border router
    const [copied,   setCopied]   = useState(null);    // hex shown when the clipboard refused
    const [starting, setStarting] = useState(null);    // 'asking' | 'busy' for a new network
    const [newName,  setNewName]  = useState('');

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

    async function choose() {
        const Choice = choice;
        setChoice(null);
        try {
            const Result = await send(COMMANDS.NETWORK_SELECT, { protocol, ...Choice.params });
            showToast?.(t('thread.chosen', { network: Result.network ?? Result.network_id }));
            setPasting(null);
            setPasted('');
            await load();
        } catch (e) {
            showToast?.(e.message);
        }
    }

    async function switchBorderRouter() {
        setSwitching('busy');
        try {
            await send(COMMANDS.NETWORK_SWITCH_BORDER_ROUTER, { protocol });
            showToast?.(t('thread.switched', { network: target }));
            await load();
        } catch (e) {
            showToast?.(e.message);
        } finally {
            setSwitching(null);
        }
    }

    async function startNetwork() {
        setStarting('busy');
        try {
            const Result = await send(COMMANDS.NETWORK_START, { protocol, name: newName.trim() || null });
            showToast?.(t('thread.started', { network: Result.network ?? Result.network_id }));
            setNewName('');
            await load();
        } catch (e) {
            showToast?.(e.message);
        } finally {
            setStarting(null);
        }
    }

    // Our own network needs nothing more; another one needs its credentials.
    function pickNetwork(N) {
        if (N.own) {
            setChoice({ params: { own: true }, network: N.network ?? N.network_id, own: true });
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

    // Our border router runs something other than what was chosen.
    const Radio = state?.border_router ?? null;
    const radio_behind = !!Radio && !!Selected && Radio.network_id !== Selected.network_id;
    const Needed_By_   = state?.needs_border_router ?? [];

    return (
        <div ref={cardRef} className={className}>
            <div className="drawer-section-title">{t('matter.thread_section')}</div>

            {loading && !state && <div className="drawer-item font-md dim">{t('common.loading')}</div>}
            {error && <div className="drawer-item"><SectionError msg={error} /></div>}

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
                                        disabled={!pasted.trim()}
                                        onClick={() => setChoice({ params: { credentials: pasted.trim() }, network: N.network ?? N.network_id, own: false })}>
                                    {t('thread.join')}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            ))}

            {state && !state.border_router && !state.can_start_network && (
                <div className="drawer-item font-md dim">
                    {t(Selected ? 'thread.no_border_router' : 'thread.no_border_router_none_chosen')}
                </div>
            )}

            {state?.setup_command && (
                <div className="drawer-item">
                    <CommandFixBox quiet msg={t('thread.setup_hint')} commands={[state.setup_command]} />
                </div>
            )}

            {state?.can_start_network && (
                <div className="drawer-item drawer-item--stack">
                    <span className="font-md">{t('thread.start_note')}</span>
                    <input type="text" value={newName} maxLength={16}
                           placeholder={t('thread.start_name_placeholder')}
                           onChange={e => setNewName(e.target.value)} />
                    <span className="font-sm dim">{t('thread.start_name_hint')}</span>
                    <div className="col items-start">
                        <button className="btn btn-secondary font-md py-xs px-md"
                                disabled={starting === 'busy'} onClick={() => setStarting('asking')}>
                            {t('thread.start_button')}
                        </button>
                    </div>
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

            {radio_behind && (
                <div className="drawer-item drawer-item--stack">
                    <span className="font-md">{t('thread.switch_note', { from: Radio.network ?? Radio.network_id, network: target })}</span>
                    {Needed_By_.length > 0 && (
                        <span className="font-sm dim">{t('thread.switch_waiting', { names: Needed_By_.map(D => D.name).join(', ') })}</span>
                    )}
                    <div className="col items-start">
                        <button className="btn btn-secondary font-md py-xs px-md"
                                disabled={switching === 'busy' || Needed_By_.length > 0} onClick={() => setSwitching('asking')}>
                            {t('thread.switch_button')}
                        </button>
                    </div>
                </div>
            )}

            <div className="drawer-item font-md dim">{t('matter.thread_hint')}</div>

            <ModalConfirm
                open={!!choice}
                title={t('thread.join_title', { network: choice?.network })}
                body={t(choice?.own ? 'thread.use_body' : 'thread.use_body_other', { network: choice?.network })}
                confirmLabel={t('thread.join')}
                danger={false}
                onConfirm={choose}
                onCancel={() => setChoice(null)}
            />

            <ModalConfirm
                open={switching === 'asking'}
                title={t('thread.switch_title', { network: target })}
                body={t('thread.switch_body', { from: Radio?.network ?? Radio?.network_id, network: target })}
                confirmLabel={t('thread.switch_button')}
                danger={false}
                onConfirm={switchBorderRouter}
                onCancel={() => setSwitching(null)}
            />

            <ModalConfirm
                open={starting === 'asking'}
                title={t('thread.start_title')}
                body={t('thread.start_body')}
                confirmLabel={t('thread.start_button')}
                danger={false}
                onConfirm={startNetwork}
                onCancel={() => setStarting(null)}
            />
        </div>
    );
}
