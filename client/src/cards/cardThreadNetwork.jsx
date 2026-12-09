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
//   Move all           those devices, one at a time, end devices first, by
//                      the server; the card follows its progress and can stop
//                      it after the device moving now.
//   Switch             our border router, onto the chosen network, last. The
//                      server refuses while devices still need it.
//   Copy credentials   our own network's, for another server to join it.
//   Start              our own border router, running no network (as
//                      setup-otbr.sh leaves it), starts one with a new key.
//                      Not offered on a radio already on a network. Does not
//                      choose it: Join this network is the next tap.
//   Install            no border router installed here: the server installs
//                      one (App.BorderRouterInstall, ~30 minutes on a Pi 3),
//                      and the card follows its stages and ninja's count.
//                      The line to run from a shell stays beside it.
//   Radio              which radio our own border router drives: USB, or one
//                      on the network (found, or typed by address), or none —
//                      this server then uses another border router. Changed
//                      through the server's root chooser, which asks the radio
//                      first and restarts the border router (RadioRow, below).
//
// Every control here is an ACTION (Save rules, rule 6): it happens at once,
// after a confirm, and is never part of the page's draft.
//
// Props: send, protocol, showToast
// ============================================================================

import { useState, useEffect, useCallback, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import ModalConfirm from '../parts/modalConfirm.jsx';
import Sheet from '../parts/sheet.jsx';
import MoveNetworkButton from '../parts/buttonMoveNetwork.jsx';
import { SectionError, CommandFixBox } from '../parts/configComponents.jsx';
import { copyText } from '../utils/clipboard.js';
import { useT } from '../context/I18nContext.jsx';
import { CancelIcon } from '../utils/Icons.jsx';
import { installProgress, moveAllProgress } from '../utils/jobText.js';

// How often the card asks how a Move all or an install is going. A device
// takes about two minutes and a build half an hour, so ten seconds is fresh
// enough to read as live.
const _POLL_MS = 10_000;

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
    const [moveAll,  setMoveAll]  = useState(null);    // 'asking' | 'busy' for Move all
    const [installing, setInstalling] = useState(null); // 'asking' | 'busy' for Install

    const Selected = state?.selected ?? null;
    const target   = Selected ? Selected.network ?? Selected.network_id : null;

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

    // ── Move all ─────────────────────────────────────────────────────────
    // The server moves one device at a time and keeps the job; the card asks
    // again every _MOVE_ALL_POLL_MS while it runs. A job that ends with every
    // device moved says so here; one that stopped says why under the list.
    const Job     = state?.move_all ?? null;
    const running = !!Job?.running;
    const Install = state?.install ?? null;
    const install_running = !!Install?.running;
    useEffect(() => {
        if (!running && !install_running) return undefined;
        const timer = setInterval(load, _POLL_MS);
        return () => clearInterval(timer);
    }, [running, install_running, load]);

    const was_running = useRef(false);
    useEffect(() => {
        if (was_running.current && Job && !running && !Job.failed && !Job.stopped && Job.skipped.length === 0) {
            showToast?.(t('thread.move_all_done', { network: target }));
        }
        was_running.current = running;
    }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Install ──────────────────────────────────────────────────────────
    // How it ended is said once, here, to whoever watched it; a failure also
    // stays on the card while there is still no border router.
    const was_installing = useRef(false);
    useEffect(() => {
        if (was_installing.current && !install_running && Install?.last) {
            showToast?.(Install.last.ok ? t('thread.install_done') : t('thread.install_failed', { message: Install.last.message ?? '' }));
        }
        was_installing.current = install_running;
    }, [install_running]); // eslint-disable-line react-hooks/exhaustive-deps

    async function startInstall() {
        setInstalling('busy');
        try {
            await send(COMMANDS.NETWORK_INSTALL_BORDER_ROUTER, { protocol });
            await load();
        } catch (e) {
            showToast?.(e.message);
        } finally {
            setInstalling(null);
        }
    }

    async function startMoveAll() {
        setMoveAll('busy');
        try {
            await send(COMMANDS.NETWORK_MOVE_ALL, { protocol });
            await load();
        } catch (e) {
            showToast?.(e.message);
        } finally {
            setMoveAll(null);
        }
    }

    async function stopMoveAll() {
        try {
            await send(COMMANDS.NETWORK_STOP_MOVE_ALL, { protocol });
            await load();
        } catch (e) {
            showToast?.(e.message);
        }
    }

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


    // Our border router runs something other than what was chosen.
    const Radio = state?.border_router ?? null;
    const radio_behind = !!Radio && !!Selected && Radio.network_id !== Selected.network_id;
    const Needed_By_   = state?.needs_border_router ?? [];
    // The other border routers heard on our border router's network: what this
    // server's Thread devices would reach it through with radio None.
    const others = (state?.networks.find(N => N.own)?.border_routers ?? [])
        .filter(BR => !BR.here).map(BR => BR.name ? `${BR.name} (${BR.address})` : BR.address);

    return (
        <div ref={cardRef} className={className}>
            <div className="drawer-section-title">{t('matter.thread_section')}</div>

            {loading && !state && <div className="drawer-item font-md dim">{t('common.loading')}</div>}
            {error && <div className="drawer-item"><SectionError msg={error} /></div>}

            {state?.radio && (
                <RadioRow send={send} protocol={protocol} InUse={state.radio}
                          Needed_By_={Needed_By_} Others_={others}
                          showToast={showToast} onChanged={load} />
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
                                <button className="btn btn-icon" title={t('common.cancel')}
                                        onClick={() => { setPasting(null); setPasted(''); }}><CancelIcon /></button>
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

            {install_running && (
                <div className="drawer-item drawer-item--stack">
                    <span className="font-md">{t('thread.install_running')}</span>
                    <span className="font-sm dim w-full">{installProgress(Install, t)}</span>
                </div>
            )}

            {state?.setup_command && !install_running && (
                <div className="drawer-item drawer-item--stack">
                    {Install?.can_install && (<>
                        <span className="font-md">{t('thread.install_note')}</span>
                        <div className="col items-start">
                            <button className="btn btn-secondary font-md py-xs px-md"
                                    disabled={installing === 'busy'} onClick={() => setInstalling('asking')}>
                                {t('thread.install_button')}
                            </button>
                        </div>
                    </>)}
                    {Install?.last && !Install.last.ok && (
                        <span className="font-sm w-full">{t('thread.install_failed', { message: Install.last.message ?? '' })}</span>
                    )}
                    <CommandFixBox quiet msg={t(Install?.can_install ? 'thread.setup_hint_shell' : 'thread.setup_hint')}
                                   commands={[state.setup_command]} />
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
                    {state.elsewhere.length > 1 && !running && (
                        <div className="col items-start">
                            <button className="btn btn-secondary font-md py-xs px-md"
                                    disabled={moveAll === 'busy'} onClick={() => setMoveAll('asking')}>
                                {t('thread.move_all')}
                            </button>
                        </div>
                    )}
                    {running && (
                        <div className="row items-center gap-md w-full">
                            <span className="font-md grow">
                                {moveAllProgress(Job, t)}
                            </span>
                            <button className="btn btn-secondary font-md py-xs px-md shrink-0"
                                    disabled={Job.stopping} onClick={stopMoveAll}>
                                {t('thread.move_all_stop')}
                            </button>
                        </div>
                    )}
                    {Job && !running && Job.failed && (
                        <span className="font-sm w-full">{t('thread.move_all_failed', { name: Job.failed.name, message: Job.failed.message })}</span>
                    )}
                    {Job && !running && Job.stopped && (
                        <span className="font-sm w-full">{t('thread.move_all_stopped', { done: Job.done, total: Job.total })}</span>
                    )}
                    {Job && !running && Job.skipped_names?.length > 0 && (
                        <span className="font-sm dim w-full">{t('thread.move_all_skipped', { names: Job.skipped_names.join(', ') })}</span>
                    )}
                    {state.elsewhere.map(D => (
                        <div key={D.node_cid} className="row items-center gap-md w-full">
                            <span className="font-md grow">
                                {D.name}<span className="dim"> · {D.network ?? D.network_id}</span>
                            </span>
                            {!running && (
                                <MoveNetworkButton send={send} node_cid={D.node_cid} name={D.name} target={target}
                                                   moving={D.moving} showToast={showToast} onMoved={load} />
                            )}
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
                open={installing === 'asking'}
                title={t('thread.install_title')}
                body={t('thread.install_body')}
                confirmLabel={t('thread.install_button')}
                danger={false}
                onConfirm={startInstall}
                onCancel={() => setInstalling(null)}
            />

            <ModalConfirm
                open={moveAll === 'asking'}
                title={t('thread.move_all_title', { count: state?.elsewhere.length ?? 0, network: target })}
                body={t('thread.move_all_body', { minutes: (state?.elsewhere.length ?? 0) * 2 })}
                confirmLabel={t('thread.move_all')}
                danger={false}
                onConfirm={startMoveAll}
                onCancel={() => setMoveAll(null)}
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

// ============================================================================
// RadioRow — the radio this server's border router drives, and Change
// ============================================================================
// Shown only where a border router is installed here (the server sends
// `radio` only then). Change looks for radios first (about 2 seconds: USB
// serial devices, and the network radios that announce themselves), then
// offers them in a sheet; one typed by address ends the network section.
//
// ★ Nothing is connected to until one is picked and confirmed. The chooser then
// asks the radio (about 30 seconds at most) and changes nothing if it does not
// answer, so a refusal is an ANSWER, worded here by its reason, never an error.
//
// ★ NONE (D14) is a deliberate state, never shown as broken: this server's
// border router is switched off and its Thread devices reach it through
// another. Refused while any of them still needs ours — the rule Switch border
// router uses, which the server asks again of a fresh mesh walk; here
// `Needed_By_` names them before anyone confirms. Choosing a radio again turns
// it back on.
// ============================================================================

const _TYPE_ADDRESS = '__type_address';
const _NONE = '__none';

function RadioRow({ send, protocol, InUse, Needed_By_, Others_, showToast, onChanged }) {
    const { t } = useT();
    const [looking, setLooking] = useState(false);
    const [Found,   setFound]   = useState(null);    // NETWORK_GET_RADIOS, sheet open while set
    const [typing,  setTyping]  = useState(false);
    const [address, setAddress] = useState('');
    const [port,    setPort]    = useState('');
    const [Pending, setPending] = useState(null);    // { choice, name } awaiting confirm
    const [asking,  setAsking]  = useState(false);

    const radioName = R => R.name ?? t('thread.radio_unnamed', { id: R.serial ?? R.macs?.[0] ?? R.mac ?? R.address ?? '' });

    async function look() {
        setLooking(true);
        try {
            setFound(await send(COMMANDS.NETWORK_GET_RADIOS, { protocol }));
        } catch (e) {
            showToast?.(e.message);
        } finally {
            setLooking(false);
        }
    }

    // The radio in use is known by its path, or by its serial, else its MAC.
    const usbInUse = U => InUse.kind === 'usb' && InUse.path === U.path;
    const netInUse = N => InUse.kind === 'network'
        && (InUse.serial ? InUse.serial === N.serial : !!N.mac && (InUse.macs ?? []).includes(N.mac));

    // The radio in use wears the picker's own highlight AND says "in use" in
    // words (user, 2026-12-09) — a highlight alone is a colour, and colour
    // never carries a state on its own here. Each section says when it is
    // empty, in a grey line that is not a choice; "Type an address" belongs to
    // the network radios, so it ends that section; "Look again" re-reads the
    // whole list, so it sits in the title bar rather than among the choices.
    const CHOICES = new Map();
    const Options_ = [];
    let in_use_key = null;
    const inUseNote = <span className="dim">· {t('thread.in_use')}</span>;
    if (Found) {
        Options_.push({ header: true, label: t('thread.radio_usb_header') });
        if (Found.usb.length === 0) Options_.push({ note: true, label: t('thread.radio_usb_empty') });
        for (const U of Found.usb) {
            const key = `usb:${U.path}`;
            CHOICES.set(key, { choice: { kind: 'usb', path: U.path }, name: U.name });
            if (usbInUse(U)) in_use_key = key;
            Options_.push({ value: key, label: U.name, after: usbInUse(U) && inUseNote });
        }
        Options_.push({ header: true, label: t('thread.radio_network_header') });
        if (Found.network.length === 0) Options_.push({ note: true, label: t('thread.radio_network_empty') });
        for (const N of Found.network) {
            const key = `net:${N.service}:${N.serial ?? N.address}`;
            const name = radioName(N);
            CHOICES.set(key, { choice: { kind: 'network', service: N.service, serial: N.serial, name: N.name,
                                         address: N.address, port: N.port }, name });
            if (netInUse(N)) in_use_key = key;
            Options_.push({ value: key, label: name, after: netInUse(N) && inUseNote, detail: N.address });
        }
        Options_.push({ value: _TYPE_ADDRESS, label: t('thread.radio_type_address'), action: true });
        Options_.push({ header: true, label: t('thread.radio_none_header') });
        if (InUse.kind === 'none') in_use_key = _NONE;
        Options_.push({ value: _NONE, label: t('thread.radio_none_choice'),
                        after: InUse.kind === 'none' && inUseNote,
                        detail: Needed_By_.length > 0
                            ? t('thread.radio_none_needed', { names: Needed_By_.map(D => D.name).join(', ') })
                            : null });
    }

    function pick(value) {
        if (value === _TYPE_ADDRESS) { setFound(null); setTyping(true); return; }
        if (value === _NONE) {
            if (InUse.kind === 'none') return;
            if (Needed_By_.length > 0) {
                showToast?.(t('thread.radio_refused_still_needed', { names: Needed_By_.map(D => D.name).join(', ') }));
                return;
            }
            setPending({ choice: { kind: 'none' }, name: null, none: true });
            return;
        }
        setPending(CHOICES.get(value) ?? null);
    }

    function pickTyped() {
        const where = address.trim();
        setPending({ choice: { kind: 'address', address: where, port: Number(port) }, name: where });
    }

    // A refusal's own words where there are some, else the chooser's detail.
    function refusal(Result) {
        const key = `thread.radio_refused_${Result.reason}`;
        const worded = t(key, { names: Result.names?.join(', ') });
        return worded === key ? Result.detail ?? t('thread.radio_not_changed') : worded;
    }

    async function choose() {
        const Chosen = Pending;
        setPending(null);
        setAsking(true);
        try {
            const Result = await send(COMMANDS.NETWORK_SET_RADIO, { protocol, choice: Chosen.choice });
            if (!Result.ok) {
                showToast?.(refusal(Result));
                return;
            }
            showToast?.(Chosen.none ? t('thread.radio_off')
                : t(Result.changed ? 'thread.radio_set' : 'thread.radio_unchanged', { radio: Chosen.name }));
            setTyping(false);
            setAddress('');
            setPort('');
            await onChanged();
        } catch (e) {
            showToast?.(e.message);
        } finally {
            setAsking(false);
        }
    }

    let kind, name = null, details = [];
    if (InUse.kind === 'usb') {
        kind = t('thread.radio_usb');
        name = InUse.path.split('/').pop();
    } else if (InUse.kind === 'network') {
        kind = t('thread.radio_network');
        name = radioName(InUse);
        details = [InUse.address ?? InUse.addr, InUse.firmware && t('thread.radio_firmware', { firmware: InUse.firmware })];
    } else if (InUse.kind === 'none') {
        kind = t('thread.radio_none');
    } else if (InUse.kind === 'other') {
        kind = t('thread.radio_other');
        details = [InUse.url];
    } else {
        kind = t('thread.radio_unreadable', { detail: InUse.detail });
    }

    return (
        <div className="drawer-item drawer-item--stack">
            <div className="row items-center gap-md w-full">
                <span className="font-md grow">
                    <strong>{t('thread.radio_title')}</strong> · {kind}
                </span>
                <button className="btn btn-secondary font-md py-xs px-md shrink-0"
                        disabled={looking || asking} onClick={look}>
                    {t(looking ? 'thread.radio_looking' : 'thread.radio_change')}
                </button>
            </div>
            {/* w-full: a stacked row sizes each line to its content, so a long
                by-id path would set its own width and run off the card instead
                of breaking. */}
            {name && <span className="font-sm w-full">{name}</span>}
            {details.filter(Boolean).map(D => <span key={D} className="font-sm dim w-full">{D}</span>)}
            {asking && <span className="font-sm">{t('thread.radio_asking')}</span>}

            {typing && (
                <div className="col gap-sm w-full">
                    <input type="text" inputMode="decimal" autoFocus value={address}
                           placeholder={t('thread.radio_address_placeholder')}
                           onChange={e => setAddress(e.target.value)} />
                    <input type="number" inputMode="numeric" min={1} max={65535} value={port}
                           placeholder={t('thread.radio_port_placeholder')}
                           onChange={e => setPort(e.target.value)} />
                    <span className="font-sm dim">{t('thread.radio_address_hint')}</span>
                    <div className="row gap-md">
                        <button className="btn btn-icon" title={t('common.cancel')}
                                onClick={() => { setTyping(false); setAddress(''); setPort(''); }}><CancelIcon /></button>
                        <button className="btn btn-primary font-md py-xs px-md"
                                disabled={asking || !address.trim() || !port} onClick={pickTyped}>
                            {t('thread.radio_use')}
                        </button>
                    </div>
                </div>
            )}

            <Sheet
                open={!!Found}
                title={t('thread.radio_sheet_title')}
                options={Options_}
                value={in_use_key}
                onSelect={pick}
                onClose={() => setFound(null)}
                headerActions={
                    <button className="btn btn-secondary font-md py-xs px-md" disabled={looking} onClick={look}>
                        {t(looking ? 'thread.radio_looking' : 'thread.radio_look_again')}
                    </button>
                }
            />

            <ModalConfirm
                open={!!Pending}
                title={Pending?.none ? t('thread.radio_none_title') : t('thread.radio_confirm_title', { radio: Pending?.name })}
                body={!Pending?.none ? t('thread.radio_confirm_body')
                    : Others_.length > 0 ? t('thread.radio_none_body', { routers: Others_.join(', ') })
                    : t('thread.radio_none_body_unnamed')}
                confirmLabel={t(Pending?.none ? 'thread.radio_none_button' : 'thread.radio_use')}
                danger={false}
                onConfirm={choose}
                onCancel={() => setPending(null)}
            />
        </div>
    );
}
