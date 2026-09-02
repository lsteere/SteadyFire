// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// repairSection.jsx — re-pair and replace, on a device's own page
// ============================================================================
// Two operations that both move a configuration onto different hardware, and
// they are one component because from the user's side they answer the same
// worry: "do I have to build all this again?"
//
//   RE-PAIR   this device was factory-reset and is back under a new id. The
//             server already offered this once, right after pairing; this is
//             where the offer lives afterwards, for the user who dismissed the
//             prompt or was not holding the phone at the time.
//   REPLACE   different hardware takes over this device's role.
//
// ★ NOTHING HERE IS STORED. "Is this device superseded" and "what could take it
// over" are both derived every time the page opens, so the notice appears on its
// own and disappears on its own — the moment the newcomer is configured, or
// either node is removed. There is no flag to set, clear, or leave stale.
//
// ⚠ THE NOTICE IS THE POINT, not the button. A re-paired device leaves the GOOD
// NAME ON THE CORPSE: pickers show "Kitchen Lamp" (dead) beside "· Dimmable
// Light 3" (alive), and the one that looks right is the one that does nothing.
// The old device is not offline — it is defunct — and this is the only place
// that says so.
//
// ★★ THE TWO HALVES SIT IN DIFFERENT PLACES, WHICH IS WHAT `part` IS FOR. The
// notice must be ABOVE the controls (it says the thing on this page is a
// corpse); the Replace button must be BELOW them, because Replace is now a
// standing option on every device rather than a rarity, and a permanent
// config-mutating button above a device's own controls mis-sorts the page.
// Rendering one component twice keeps ONE probe, ONE confirm dialog and ONE
// commit path — each instance asks the server only for the half it draws.
//
// ★★ REPLACE IS NO LONGER LIMITED TO A JUST-COMMISSIONED DEVICE. The candidate
// list used to be `devices.filter(d => d.is_new)`, a client-side proxy for the
// real rule, and it was wrong in both directions — it hid a device paired months
// ago and never configured, and it offered one already renamed in the setup
// queue that the probe then refused. The server answers it now
// (NODE_REMAP_CANDIDATES → RemapService.listCandidates), from the same
// "is anything pointing at this" walk the commit path checks anyway.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';
import BottomSheet from './bottomSheet.jsx';
import ModalConfirm from './modalConfirm.jsx';

// Registry table → the words the user knows those rows by. A table with no
// entry is not shown: the list exists to reassure, and a row reading
// "watch_source: 2" reassures nobody.
const MOVES_AS = {
    cluster_group_member: 'discard.cluster_group_member',
    kit_member:           'discard.kit_member',
    user_favorites:       'discard.user_favorites',
    timer:                'discard.timer',
    service_settings:     'discard.service_settings',
    service_interlock:    'discard.service_interlock',
};

export default function RepairSection({
    node_cid, devices = [], send, connected, showToast, onDone, part = 'notice',
}) {
    const { t } = useT();

    const isNotice = part === 'notice';

    const [offer,      setOffer]      = useState(null);
    const [offeredCid, setOfferedCid] = useState([]);
    const [pickOpen,   setPickOpen]   = useState(false);
    const [pending,    setPending]    = useState(null);   // { new_node_cid, name, same_unit, probe }
    const [busy,       setBusy]       = useState(false);

    // Both derived server-side, so they are re-asked rather than cached across
    // opens — and each instance asks for only the half it draws.
    useEffect(() => {
        if (!node_cid || !connected || !isNotice) { setOffer(null); return; }
        let live = true;
        send(COMMANDS.NODE_REMAP_OFFER, { node_cid })
            .then(result => { if (live) setOffer(result?.direction ? result : null); })
            .catch(() => { if (live) setOffer(null); });
        return () => { live = false; };
    }, [node_cid, connected, isNotice]);   // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!node_cid || !connected || isNotice) { setOfferedCid([]); return; }
        let live = true;
        send(COMMANDS.NODE_REMAP_CANDIDATES, { node_cid })
            .then(result => { if (live) setOfferedCid(result?.candidates ?? []); })
            .catch(() => { if (live) setOfferedCid([]); });
        return () => { live = false; };
    }, [node_cid, connected, isNotice]);   // eslint-disable-line react-hooks/exhaustive-deps

    const superseded = offer?.direction === 'superseded' ? offer : null;

    // The server says WHICH nodes qualify; the names come from the device list
    // the client already holds. Deriving them a second time on the server is how
    // the two lists start disagreeing about what a device is called.
    const offered    = new Set(offeredCid);
    const candidates = devices.filter(d =>
        d.node_cid && offered.has(d.node_cid) && !d.is_group && !d.is_kit);

    async function probeAnd(new_node_cid, name, same_unit) {
        if (busy) return;
        setBusy(true);
        try {
            const probe = await send(COMMANDS.NODE_REMAP, {
                old_node_cid: node_cid, new_node_cid, same_unit, force: false,
            });
            setPending({ new_node_cid, name, same_unit, probe });
        } catch (err) {
            showToast?.(t('replace.failed', { error: err.message }));
        } finally {
            setBusy(false);
        }
    }

    async function commit() {
        const P = pending;
        setPending(null);
        if (!P) return;
        try {
            const result = await send(COMMANDS.NODE_REMAP, {
                old_node_cid: node_cid,
                new_node_cid: P.new_node_cid,
                same_unit:    P.same_unit,
                force:        true,
            });
            if (P.same_unit && result.fabric_removed === false) {
                showToast?.(t('repair.done_ghost_warning', { name: P.name || '' }), { sticky: true });
            } else {
                showToast?.(t(P.same_unit ? 'repair.done' : 'replace.done', { name: P.name || '' }));
            }
            onDone?.();
        } catch (err) {
            showToast?.(t('replace.failed', { error: err.message }));
        }
    }

    // The button is permanent, so it has to answer for an empty list rather than
    // vanish: a control that is sometimes absent teaches the user the feature is
    // not there. Saying WHY it cannot run is the whole reason it stays.
    function openPicker() {
        if (candidates.length === 0) { showToast?.(t('replace.no_candidates')); return; }
        setPickOpen(true);
    }

    if (isNotice && !superseded) return null;

    return (
        <>
            {isNotice && superseded && (
                <div className="notice-strip">
                    <span className="grow">
                        <strong>{t('repair.superseded_title')}</strong>{' '}
                        {t('repair.superseded_body', { name: superseded.name || '' })}{' '}
                        {t('repair.superseded_hint')}
                    </span>
                    {superseded.untouched && (
                        <button
                            className="btn btn-secondary shrink-0"
                            disabled={busy}
                            onClick={() => probeAnd(superseded.node_cid, superseded.name, true)}
                        >
                            {t('repair.superseded_adopt', { name: superseded.name || '' })}
                        </button>
                    )}
                </div>
            )}

            {!isNotice && (
                <button
                    className="btn btn-secondary"
                    onClick={openPicker}
                    disabled={busy || !connected}
                >
                    {t('replace.pick')}
                </button>
            )}

            <BottomSheet
                open={pickOpen}
                title={t('replace.title')}
                options={candidates.map(d => ({ value: d.node_cid, label: d.name || d.node_cid }))}
                onSelect={(cid) => {
                    setPickOpen(false);
                    const picked = candidates.find(d => d.node_cid === cid);
                    probeAnd(cid, picked?.name, false);
                }}
                onCancel={() => setPickOpen(false)}
                onClose={() => setPickOpen(false)}
            />

            {/* One dialog for both operations. It says what MOVES rather than
                what breaks: that is the question being answered, and it is the
                opposite of what the Remove dialog beside it has to say. */}
            <ModalConfirm
                open={!!pending}
                title={pending?.same_unit ? t('repair.offer_title') : t('replace.title')}
                body={(() => {
                    if (!pending) return '';
                    const { probe, name } = pending;
                    if (!probe.ok && probe.missing?.length > 0) {
                        return (<>
                            <p><strong>{t('replace.missing_title')}</strong></p>
                            <p>{t('replace.missing_body', { name: name || '' })}</p>
                            <ul>{probe.missing.map(m => <li key={m.cid}>{m.cid}</li>)}</ul>
                        </>);
                    }
                    if (!probe.ok) {
                        return <p>{t('repair.no_longer_available')}</p>;
                    }
                    const named = (probe.moving || []).filter(m => MOVES_AS[m.table]);
                    return (<>
                        <p>{t(pending.same_unit ? 'repair.offer_body' : 'replace.body', { name: name || '' })}</p>
                        {named.length > 0 && (<>
                            <p><strong>{t('replace.moving')}</strong></p>
                            <ul>{named.map(m => <li key={m.table}>{t(MOVES_AS[m.table])}</li>)}</ul>
                        </>)}
                    </>);
                })()}
                confirmLabel={pending?.same_unit ? t('repair.offer_confirm') : t('replace.confirm')}
                onConfirm={pending?.probe?.ok ? commit : undefined}
                onCancel={() => setPending(null)}
            />
        </>
    );
}
