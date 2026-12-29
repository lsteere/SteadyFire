// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardThreadNetwork.jsx — which Thread network this server uses
// ============================================================================
// Three questions, in this order, each its own section (user, 2026-12-09):
//
//   1. Which network do new devices join? Every Thread network heard, with the
//      border routers that serve it beside it; one is Selected.
//   2. Which of this server's devices are on another network? Move them.
//   3. Is this server a border router itself? Optional, and said so: Thread
//      devices reach this server through ANY border router on its network, by
//      the route that border router advertises on the LAN. One sentence says
//      what it is doing and on which radio; its actions follow.
//
// A NETWORK is chosen, not a router: several routers can run one network, and
// that is the redundancy Thread is built on. "Select" only says where new
// devices go; the server joins nothing, which is why it is not "Join".
//
// A border router announces only a generic name ("OpenThread BorderRouter"),
// so the list shows "this server", another of our servers by its own name (the
// server asks it: ThreadBorderRouter.serverNames), or an address. A device
// whose network no border router answers for CANNOT be reached, and its row
// says so: "still works" is said only when it is true of every device listed.
//
//   Select             our own border router's network: one tap. Another
//                      network's: paste its credentials, copied from the app
//                      that runs that border router (Apple, Google and Amazon
//                      do not share theirs). Only records the choice.
//   Left behind        our devices on another network, each with Move —
//                      one at a time, by a person, by decision (there is no
//                      Move all: removed 2026-12-10, migration 5039).
//   Switch             our border router, onto the chosen network, last. The
//                      server refuses while devices still need it. Offered
//                      too on one running NO network: a new radio comes up
//                      that way (otbr-agent keeps the network in a file named
//                      after the radio), and nothing needs it.
//   Copy credentials   our own network's, for another server to join it.
//   Start              our own border router, running no network (as
//                      setup-otbr.sh leaves it), starts one with a new key.
//                      Not offered on a radio already on a network. Does not
//                      select it: Select is the next tap.
//   Install            no border router installed here: the server installs
//                      one (App.BorderRouterInstall, ~30 minutes on a Pi 3),
//                      and the card follows its stages and ninja's count.
//                      The line to run from a shell stays beside it.
//   Change radio       which radio our own border router drives: USB, or one
//                      on the network (found, or typed by address), or none
//                      (the button then reads Select radio) —
//                      this server then uses another border router. Changed
//                      through the server's root chooser, which asks the radio
//                      first and restarts the border router (BorderRouterRow).
//                      A network radio is "on your network", never "Wi-Fi":
//                      it does not announce which link it uses, and the same
//                      dongle may be cabled. A different radio is given the
//                      network the old one ran (the server carries it over,
//                      MatterAdapter._followRadio); the toast and the card
//                      say so, and the card asks again until it is done.
//
// Every control here is an ACTION (Save rules, rule 6): it happens at once,
// after a confirm, and is never part of the page's draft.
//
// Props: send, protocol, showToast
// ============================================================================

import { useState, useEffect, useCallback, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { NAME as BRAND } from '../../../shared/Brand.js';
import ModalConfirm from '../parts/modalConfirm.jsx';
import Sheet from '../parts/sheet.jsx';
import MoveNetworkButton from '../parts/buttonMoveNetwork.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import { SectionError, CommandFixBox } from '../parts/configComponents.jsx';
import { copyText } from '../utils/clipboard.js';
import { useT } from '../context/I18nContext.jsx';
import { CancelIcon } from '../utils/Icons.jsx';
import { installProgress } from '../utils/jobText.js';

// How often the card asks how an install or update, or a network being put
// onto a new radio, is going. Each takes about a minute, so ten seconds is
// fresh enough to read as live.
const _POLL_MS = 10_000;

export default function ThreadNetworkCard({ send, connected, protocol, showToast, cardRef, className = 'card' }) {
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
    const [installing, setInstalling] = useState(null); // 'asking' | 'asking_update' | 'busy' for Install and Update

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

    // Asked again whenever the connection comes back: after a server restart
    // what was loaded describes a process that is gone.
    useEffect(() => { if (connected) load(); }, [load, connected]);

    // ── Install and Update ───────────────────────────────────────────────
    // The card asks again every _POLL_MS while one runs, and while the border
    // router is starting on a new radio. How an install ended is said once, here, to
    // whoever watched it; a failure also stays on the card while there is
    // still no border router, or still an update on offer.
    const Install = state?.install ?? null;
    const install_running = !!Install?.running;
    const Carrying = state?.carrying ?? null;
    const polling = install_running || !!state?.radio_starting;
    useEffect(() => {
        if (!polling) return undefined;
        const timer = setInterval(load, _POLL_MS);
        return () => clearInterval(timer);
    }, [polling, load]);

    const was_installing = useRef(false);
    useEffect(() => {
        if (was_installing.current && !install_running && Install?.last) {
            const verb = Install.last.mode === 'update' ? 'update' : 'install';
            showToast?.(Install.last.ok ? t(`thread.${verb}_done`) : t(`thread.${verb}_failed`, { message: Install.last.message ?? '' }));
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
    const switched_off = state?.radio?.kind === 'none';
    // Ours answers but runs no network (a new radio, say), and one is chosen:
    // Switch puts it there, beside Start.
    const radio_empty  = !!state?.can_start_network && !switched_off && !!Selected;
    // A border router by the server it runs on: this one, another of ours by
    // its server name, else its address (its own announced name is generic).
    const routerLabel = BR => BR.here ? t('thread.this_server') : BR.server ?? BR.address;
    const routersElsewhere = N => (N?.border_routers ?? []).filter(BR => !BR.here).map(routerLabel);
    // What this server's Thread devices would reach it through with radio None
    // (the others on our border router's network), and do reach it through
    // while it is off (the others on the selected network).
    const others     = routersElsewhere(state?.networks.find(N => N.own));
    const off_others = routersElsewhere(state?.networks.find(N => N.selected));

    const networkName = network_id => {
        const N = state?.networks.find(M => M.network_id === network_id);
        return N?.network ?? network_id;
    };
    const answered = network_id =>
        (state?.networks.find(N => N.network_id === network_id)?.border_routers.length ?? 0) > 0;
    const all_answered = (state?.elsewhere ?? []).every(D => answered(D.network_id));

    // The sentence that says what this server's border router is doing.
    let lead = null;
    if (state && !state.setup_command) {
        lead = switched_off
                ? (off_others.length > 0 ? t('thread.br_off', { routers: off_others.join(', ') }) : t('thread.br_off_alone'))
             : Carrying
                ? t('thread.br_carrying', { network: Carrying.network ?? Carrying.network_id })
             : radio_behind
                ? t('thread.br_behind', { from: Radio.network ?? Radio.network_id, network: target })
             : Radio
                ? t('thread.br_acting', { network: Radio.network ?? Radio.network_id })
             : state.can_start_network
                ? t('thread.br_no_network')
                : t('thread.br_not_answering');
    }

    const button = 'btn btn-secondary font-md py-xs px-md';

    return (
        <div ref={cardRef} className={className}>
            <div className="drawer-section-title row gap-sm">
                {t('matter.thread_section')}
                <HelpButton title={t('matter.thread_section')}>
                    <HelpBody lead={t('thread.intro')} />
                </HelpButton>
            </div>

            {loading && !state && <div className="drawer-item font-md dim">{t('common.loading')}</div>}
            {error && <div className="drawer-item"><SectionError msg={error} /></div>}

            {/* ── 1. Which network new devices join ─────────────────────── */}
            {state && state.networks.length === 0 && (
                <div className="drawer-item font-md dim">{t('thread.none_heard')}</div>
            )}

            {state?.networks.length > 0 && (
                <div className="drawer-item">
                    <span className="font-sm dim grow">{t('thread.networks_header')}</span>
                    <span className="font-sm dim text-right">{t('thread.border_routers_header')}</span>
                </div>
            )}

            {state?.networks.map(N => (
                <div key={N.network_id} className="drawer-item drawer-item--stack">
                    <div className="row gap-md w-full">
                        <div className="col items-start gap-sm grow">
                            <strong className="font-md">{N.network ?? N.network_id}</strong>
                            {N.selected
                                ? <span className="font-sm">{t('thread.selected')}</span>
                                : (
                                    // Its own content-width column: .btn centres itself
                                    // (align-self), and this column spans the row.
                                    <div className="col items-start">
                                        <button className={button} onClick={() => pickNetwork(N)}>{t('thread.select')}</button>
                                    </div>
                                )}
                        </div>
                        <span className="font-sm dim text-right min-w-0">
                            {N.border_routers.length === 0
                                ? t('thread.no_router_heard')
                                : [...new Set(N.border_routers.map(routerLabel))].join(', ')}
                        </span>
                    </div>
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
                                    {t('thread.select')}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            ))}

            {state?.networks.length > 0 && (
                <div className="drawer-item font-sm dim">{t(Selected ? 'thread.selected_hint' : 'thread.none_selected')}</div>
            )}

            {/* ── 2. This server's devices on another network ─────────── */}
            {state?.elsewhere.length > 0 && (
                <div className="separator-line">
                    <div className="drawer-item">
                        <strong className="font-md grow">
                            {t('thread.elsewhere_title', { network: target, count: state.elsewhere.length })}
                        </strong>
                        <HelpButton title={t('thread.elsewhere_help_title')}>
                            <HelpBody lead={t('thread.elsewhere_hint')} />
                        </HelpButton>
                    </div>
                    {state.elsewhere.map(D => (
                        <div key={D.node_cid} className="drawer-item drawer-item--stack">
                            <div className="row items-center gap-md w-full">
                                <span className="font-md grow">
                                    {D.name}<span className="dim"> · {D.network ?? networkName(D.network_id)}</span>
                                </span>
                                <MoveNetworkButton send={send} node_cid={D.node_cid} name={D.name} target={target}
                                                   moving={D.moving} showToast={showToast} onMoved={load} />
                            </div>
                            {!answered(D.network_id) && (
                                <span className="font-sm w-full">
                                    {t('thread.elsewhere_no_router', { network: D.network ?? networkName(D.network_id) })}
                                </span>
                            )}
                        </div>
                    ))}
                    {all_answered && <div className="drawer-item font-sm dim">{t('thread.elsewhere_ok')}</div>}
                </div>
            )}

            {/* ── 3. This server's own border router ───────────────────── */}
            {state && (
                <div className="separator-line">
                    <div className="drawer-item"><strong className="font-md">{t('thread.br_title')}</strong></div>

                    {install_running && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-md">{t(Install.mode === 'update' ? 'thread.update_running' : 'thread.install_running')}</span>
                            <span className="font-sm dim w-full">{installProgress(Install, t)}</span>
                        </div>
                    )}

                    {state.setup_command && !install_running && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-md w-full">{t('thread.br_none')}</span>
                            {Install?.can_install && (
                                <div className="col items-start">
                                    <button className={button} disabled={installing === 'busy'}
                                            onClick={() => setInstalling('asking')}>
                                        {t('thread.install_button')}
                                    </button>
                                </div>
                            )}
                            {Install?.last && !Install.last.ok && Install.last.mode !== 'update' && (
                                <span className="font-sm w-full">{t('thread.install_failed', { message: Install.last.message ?? '' })}</span>
                            )}
                            <CommandFixBox quiet msg={t(Install?.can_install ? 'thread.setup_hint_shell' : 'thread.setup_hint')}
                                           commands={[state.setup_command]} />
                        </div>
                    )}

                    {Install?.update && !install_running && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="font-md w-full">{Install.update.by_hand
                                ? t('thread.update_available_hand', { brand: BRAND, from: Install.update.from, to: Install.update.to })
                                : Install.update.from
                                ? t('thread.update_available', { from: Install.update.from, to: Install.update.to })
                                : t('thread.update_available_source', { to: Install.update.to })}</span>
                            <div className="col items-start">
                                <button className={button} disabled={installing === 'busy'}
                                        onClick={() => setInstalling('asking_update')}>
                                    {Install.update.by_hand ? t('thread.adopt_button', { brand: BRAND }) : t('thread.update_button')}
                                </button>
                            </div>
                            {Install.last && !Install.last.ok && Install.last.mode === 'update' && (
                                <span className="font-sm w-full">{t('thread.update_failed', { message: Install.last.message ?? '' })}</span>
                            )}
                            <span className="font-sm dim w-full">{t(Install.update.by_hand ? 'thread.update_hint_hand'
                                : Install.update.from ? 'thread.update_hint' : 'thread.update_hint_source')}</span>
                        </div>
                    )}

                    {lead && (
                        <BorderRouterRow send={send} protocol={protocol} lead={lead} InUse={state.radio}
                                         Needed_By_={Needed_By_} Others_={others}
                                         showToast={showToast} onChanged={load}>
                            {radio_behind && (<>
                                <span className="font-md w-full">{t('thread.switch_note', { network: target })}</span>
                                {Needed_By_.length > 0 && (
                                    <span className="font-sm dim w-full">{t('thread.switch_waiting', { names: Needed_By_.map(D => D.name).join(', ') })}</span>
                                )}
                                <div className="col items-start">
                                    <button className={button}
                                            disabled={switching === 'busy' || Needed_By_.length > 0} onClick={() => setSwitching('asking')}>
                                        {t('thread.switch_button', { network: target })}
                                    </button>
                                </div>
                            </>)}
                            {radio_empty && (<>
                                <span className="font-md w-full">{t('thread.switch_empty_note', { network: target })}</span>
                                <div className="col items-start">
                                    <button className={button}
                                            disabled={switching === 'busy'} onClick={() => setSwitching('asking')}>
                                        {t('thread.switch_button', { network: target })}
                                    </button>
                                </div>
                            </>)}
                            {state.can_start_network && !switched_off && (<>
                                <input type="text" value={newName} maxLength={16}
                                       placeholder={t('thread.start_name_placeholder')}
                                       onChange={e => setNewName(e.target.value)} />
                                <span className="font-sm dim">{t('thread.start_name_hint')}</span>
                                <div className="col items-start">
                                    <button className={button} disabled={starting === 'busy'} onClick={() => setStarting('asking')}>
                                        {t('thread.start_button')}
                                    </button>
                                </div>
                            </>)}
                        </BorderRouterRow>
                    )}

                    {Radio && (
                        <div className="drawer-item drawer-item--stack">
                            <div className="col items-start">
                                <button className={button} onClick={copyCredentials}>
                                    {t('thread.copy', { network: Radio.network ?? Radio.network_id })}
                                </button>
                            </div>
                            <span className="font-sm dim">{t('thread.copy_hint')}</span>
                            {copied && <input type="text" className="mono" readOnly value={copied}
                                              onFocus={e => e.target.select()} autoFocus />}
                        </div>
                    )}
                </div>
            )}

            <ModalConfirm
                open={!!choice}
                title={t('thread.select_title', { network: choice?.network })}
                body={t(choice?.own ? 'thread.use_body' : 'thread.use_body_other', { network: choice?.network })}
                confirmLabel={t('thread.select')}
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
                open={installing === 'asking_update'}
                title={Install?.update?.by_hand
                    ? t('thread.adopt_title', { brand: BRAND, to: Install.update.to })
                    : t('thread.update_title', { to: Install?.update?.to })}
                body={Install?.update?.by_hand ? t('thread.adopt_body', { brand: BRAND })
                    : t(Install?.update?.from ? 'thread.update_body' : 'thread.update_body_source')}
                confirmLabel={Install?.update?.by_hand ? t('thread.adopt_button', { brand: BRAND }) : t('thread.update_button')}
                danger={false}
                onConfirm={startInstall}
                onCancel={() => setInstalling(null)}
            />

            <ModalConfirm
                open={switching === 'asking'}
                title={t('thread.switch_title', { network: target })}
                body={Radio ? t('thread.switch_body', { from: Radio.network ?? Radio.network_id, network: target })
                            : t('thread.switch_body_empty', { network: target })}
                confirmLabel={t('thread.switch_button', { network: target })}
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
// BorderRouterRow — what this server's border router is doing, its radio, and
// Change radio
// ============================================================================
// One paragraph: `lead` (what it is doing, built by the card) and then which
// radio it uses, as a sentence. `children` are the card's own actions for the
// state it is in (Switch, Start a new network), placed before Change radio.
//
// The radio parts appear only where a border router is installed here (the
// server sends `radio` only then). Change radio looks for radios first (about 2 seconds: USB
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

function BorderRouterRow({ send, protocol, lead, InUse, Needed_By_, Others_, showToast, onChanged, children }) {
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
        // A USB radio is named as it names itself; two of one model would read
        // alike, so then each shows its serial too.
        const twin = U => Found.usb.some(V => V !== U && V.name === U.name);
        for (const U of Found.usb) {
            const key = `usb:${U.path}`;
            CHOICES.set(key, { choice: { kind: 'usb', path: U.path }, name: U.name });
            if (usbInUse(U)) in_use_key = key;
            Options_.push({ value: key, label: U.name, after: usbInUse(U) && inUseNote,
                            detail: twin(U) && U.serial ? t('thread.radio_serial', { serial: U.serial }) : null });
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
            const Carried = Result.network ?? null;
            showToast?.(Chosen.none ? t('thread.radio_off')
                : !Result.changed ? t('thread.radio_unchanged', { radio: Chosen.name })
                : Carried ? t('thread.radio_set', { radio: Chosen.name, network: Carried.network ?? Carried.network_id })
                : t('thread.radio_set_no_network', { radio: Chosen.name }));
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

    // The radio as a sentence. A network radio is "on your network": it does
    // not say whether it is cabled or on Wi-Fi.
    let sentence = null, firmware = null;
    if (InUse?.kind === 'usb') {
        sentence = t('thread.radio_usb_sentence', { radio: InUse.name ?? InUse.path.split('/').pop() });
    } else if (InUse?.kind === 'network') {
        const at = InUse.address ?? InUse.addr;
        sentence = t(at ? 'thread.radio_network_sentence' : 'thread.radio_network_sentence_bare',
                     { radio: radioName(InUse), address: at });
        firmware = InUse.firmware && t('thread.radio_firmware', { firmware: InUse.firmware });
    } else if (InUse?.kind === 'other') {
        sentence = t('thread.radio_other_sentence', { url: InUse.url });
    } else if (InUse && InUse.kind !== 'none') {
        sentence = t('thread.radio_unreadable', { detail: InUse.detail });
    }

    return (
        <div className="drawer-item drawer-item--stack">
            {/* w-full: a stacked row sizes each line to its content, so a long
                by-id path would set its own width and run off the card instead
                of breaking. */}
            <span className="font-md w-full">{lead}{sentence && ` ${sentence}`}</span>
            {firmware && <span className="font-sm dim w-full">{firmware}</span>}
            {asking && <span className="font-sm">{t('thread.radio_asking')}</span>}

            {children}

            {InUse && (
                <div className="col items-start">
                    <button className="btn btn-secondary font-md py-xs px-md"
                            disabled={looking || asking} onClick={look}>
                        {t(looking ? 'thread.radio_looking' : InUse.kind === 'none' ? 'thread.radio_select' : 'thread.radio_change')}
                    </button>
                </div>
            )}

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
