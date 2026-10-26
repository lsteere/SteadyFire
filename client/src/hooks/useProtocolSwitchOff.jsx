// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useProtocolSwitchOff — the question before a protocol's devices are forgotten
// ============================================================================
// Switching Matter or YoLink off forgets every one of its devices, and is
// refused while anything still uses them (server/classes/managers/
// ProtocolSwitch.js). Two surfaces ask it: the protocol's settings page, the
// moment its switch is turned off (the switch moves only once this is
// answered; Save then keeps it), and the Current Issues card for a protocol
// that is not running ("Forget these devices"). One conversation:
//
//   1. ask the server what stands in the way (SYSTEM_PROTOCOL_OFF_CHECK);
//   2. if anything does, LIST it — each record tappable, and "Delete these" for
//      the ones that use nothing but this protocol's devices and that nothing
//      else uses (the rest need editing by hand); then ask again;
//   3. once nothing does, CONFIRM — how many devices go, and for a protocol
//      that owns pairing, Unpair and forget / Forget, keep paired, naming the
//      devices too far away to be told.
//
// The caller owns what "go ahead" does: `onProceed(unpair)`. `checking` is
// true while the server is being asked, so the switch can say it heard the tap.
//
// Usage:
//     const switchOff = useProtocolSwitchOff({ send, showToast, onNavigateToCid });
//     switchOff.begin('YoLink', { mode: 'switch_off', onProceed });
//     …{switchOff.ui}
// ============================================================================

import { useState, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import BottomSheet from '../parts/bottomSheet.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import LinkRow from '../parts/linkRow.jsx';
import { ImpactList } from '../parts/editorFooter.jsx';
import { useT } from '../context/I18nContext.jsx';

// How "Delete these" removes each kind — through its own delete command, so
// every delete keeps its own permission, ledger entry and reference sweep.
const DELETE_SPEC = {
    watch:     { command: COMMANDS.WATCH_DELETE,     id: 'watch_cid' },
    routine:   { command: COMMANDS.ROUTINE_DELETE,   id: 'routine_cid' },
    interlock: { command: COMMANDS.INTERLOCK_DELETE, id: 'interlock_cid' },
    calc:      { command: COMMANDS.CALC_DELETE,      id: 'calc_cid' },
    kit:       { command: COMMANDS.KIT_DELETE,       id: 'kit_cid' },
    group:     { command: COMMANDS.GROUP_DELETE,     id: 'cluster_group_cid' },
};

const KIND_KEY = {
    watch:     'common.kind_watch',
    routine:   'common.kind_routine',
    interlock: 'common.kind_interlock',
    calc:      'common.kind_calc',
    kit:       'common.kind_kit',
    group:     'common.kind_group',
    other:     'common.kind_other',
};

export function useProtocolSwitchOff({ send, showToast, onNavigateToCid }) {
    const { t, tError } = useT();
    const [protocol,  setProtocol]  = useState(null);
    const [mode,      setMode]      = useState(null);    // 'switch_off' | 'forget'
    const [info,      setInfo]      = useState(null);    // the check's answer
    const [askDelete, setAskDelete] = useState(false);
    const [deleting,  setDeleting]  = useState(false);
    const [asking,    setAsking]    = useState(false);
    const proceedRef = useRef(null);

    function report(err) {
        showToast?.(err?.code ? tError(err) : t('common.error', { error: err?.message ?? '' }));
    }

    function close() {
        setProtocol(null);
        setMode(null);
        setInfo(null);
        setAskDelete(false);
        proceedRef.current = null;
    }

    async function begin(which, { mode: how, onProceed }) {
        if (asking) return;
        let answer;
        setAsking(true);
        try {
            answer = await send(COMMANDS.SYSTEM_PROTOCOL_OFF_CHECK, { protocol: which });
        } catch (err) {
            report(err);
            return;
        } finally {
            setAsking(false);
        }
        // Nothing to forget and nothing in the way: there is no question here.
        if (answer.devices === 0 && answer.blockers.length === 0) {
            await onProceed(false);
            return;
        }
        proceedRef.current = onProceed;
        setProtocol(which);
        setMode(how);
        setInfo(answer);
    }

    async function deleteDeletable() {
        setAskDelete(false);
        setDeleting(true);
        try {
            for (const Blocker_ of info.blockers.filter(b => b.deletable)) {
                const Spec_ = DELETE_SPEC[Blocker_.kind];
                await send(Spec_.command, { [Spec_.id]: Blocker_.cid, force: true });
            }
        } catch (err) {
            report(err);
        }
        // Asked again either way: a delete that failed half-way leaves some gone.
        try {
            setInfo(await send(COMMANDS.SYSTEM_PROTOCOL_OFF_CHECK, { protocol }));
        } catch (err) {
            report(err);
            close();
        } finally {
            setDeleting(false);
        }
    }

    async function proceed(unpair) {
        const onProceed = proceedRef.current;
        close();
        await onProceed?.(unpair);
    }

    function open(Blocker_) {
        close();
        onNavigateToCid(Blocker_.open_cid);
    }

    const blockers   = info?.blockers ?? [];
    const blocked    = blockers.length > 0;
    const deletable  = blockers.filter(b => b.deletable);
    const manual     = blockers.filter(b => !b.deletable);

    // Numbered straight through both sections: it is one list ("The
    // following still use its devices"), split by what can be done about it.
    const row = (Blocker_, n) => (
        <LinkRow
            key={Blocker_.cid}
            icon={<span className="dim">{n}.</span>}
            name={Blocker_.name}
            labelKey={KIND_KEY[Blocker_.kind] ?? KIND_KEY.other}
            onOpen={Blocker_.open_cid && onNavigateToCid ? () => open(Blocker_) : null}
        />
    );

    // ── The confirm, once nothing is in the way ─────────────────────────────
    const switching = mode === 'switch_off';
    const confirmBody = info && !blocked && (
        <>
            <p>{t('protocoloff.forget_body', { count: info.devices, protocol })}</p>
            {info.can_unpair && <p className="mt-md">{t('protocoloff.unpair_body')}</p>}
            {info.can_unpair && info.unreachable.length > 0 && (
                <ImpactList heading={t('protocoloff.unreachable')}
                            items={info.unreachable} keyOf={name => name} nameOf={name => name} />
            )}
            {!info.can_unpair && info.owns_pairing && (
                <p className="mt-md">{t('protocoloff.cannot_unpair', { protocol })}</p>
            )}
            {switching && <p className="mt-md">{t('protocoloff.on_save')}</p>}
        </>
    );

    const ui = (
        <>
            <BottomSheet
                open={blocked && !askDelete && !deleting}
                title={t(switching ? 'protocoloff.blocked_title' : 'protocoloff.blocked_title_forget', { protocol })}
                onClose={close}
            >
                <p className="font-sm dim">{t('protocoloff.blocked_body', { protocol })}</p>
                {deletable.length > 0 && (
                    <>
                        {deletable.map((Blocker_, i) => row(Blocker_, i + 1))}
                        <button className="btn btn-danger mt-md" onClick={() => setAskDelete(true)}>
                            {t('protocoloff.delete_these', { count: deletable.length })}
                        </button>
                        <div className="drawer-divider mt-md" />
                    </>
                )}
                {manual.length > 0 && (
                    <>
                        <p className="font-sm dim mt-md">{t('protocoloff.needs_editing_body', { protocol })}</p>
                        {manual.map((Blocker_, i) => row(Blocker_, deletable.length + i + 1))}
                    </>
                )}
            </BottomSheet>

            <ModalConfirm
                open={askDelete}
                title={t('protocoloff.delete_title', { count: deletable.length })}
                body={<ImpactList heading={t('protocoloff.delete_heading')} items={deletable}
                                  keyOf={b => b.cid}
                                  nameOf={b => `${b.name} (${t(KIND_KEY[b.kind] ?? KIND_KEY.other)})`} />}
                confirmLabel={t('common.delete')}
                onConfirm={deleteDeletable}
                onCancel={() => setAskDelete(false)}
            />

            <ModalConfirm
                open={!!info && !blocked}
                title={t(switching ? 'protocoloff.confirm_title' : 'protocoloff.confirm_title_forget', { protocol })}
                body={confirmBody}
                confirmLabel={info?.can_unpair
                    ? t('protocoloff.unpair_and_forget')
                    : t(switching ? 'protocoloff.switch_off' : 'protocoloff.forget')}
                altLabel={t('protocoloff.keep_paired')}
                onAlt={info?.can_unpair ? () => proceed(false) : undefined}
                onConfirm={() => proceed(!!info?.can_unpair)}
                onCancel={close}
            />
        </>
    );

    return { begin, ui, checking: asking || deleting };
}
