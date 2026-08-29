// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// repairSection.jsx — re-pair and replace, on a device's own page
// ============================================================================
// Two operations that both move a configuration onto different hardware, and
// they are on the same page because from the user's side they answer the same
// worry: "do I have to build all this again?"
//
//   RE-PAIR   this device was factory-reset and is back under a new id. The
//             server already offered this once, right after pairing; this is
//             where the offer lives afterwards, for the user who dismissed the
//             prompt or was not holding the phone at the time.
//   REPLACE   different hardware takes over this device's role.
//
// ★ NOTHING HERE IS STORED. "Is this device superseded" is derived from the
// identity columns every time the page opens, so the notice appears on its own
// and disappears on its own — the moment the newcomer is configured, or either
// node is removed. There is no flag to set, clear, or leave stale.
//
// ⚠ THE NOTICE IS THE POINT, not the button. A re-paired device leaves the GOOD
// NAME ON THE CORPSE: pickers show "Kitchen Lamp" (dead) beside "· Dimmable
// Light 3" (alive), and the one that looks right is the one that does nothing.
// The old device is not offline — it is defunct — and this is the only place
// that says so.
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

export default function RepairSection({ node_cid, devices = [], send, connected, showToast, onDone }) {
    const { t } = useT();

    const [offer,     setOffer]     = useState(null);
    const [pickOpen,  setPickOpen]  = useState(false);
    const [pending,   setPending]   = useState(null);   // { new_node_cid, name, probe }
    const [busy,      setBusy]      = useState(false);

    // Derived server-side, so it is re-asked rather than cached across opens.
    useEffect(() => {
        if (!node_cid || !connected) { setOffer(null); return; }
        let live = true;
        send(COMMANDS.NODE_REMAP_OFFER, { node_cid })
            .then(result => { if (live) setOffer(result?.direction ? result : null); })
            .catch(() => { if (live) setOffer(null); });
        return () => { live = false; };
    }, [node_cid, connected]);   // eslint-disable-line react-hooks/exhaustive-deps

    const superseded = offer?.direction === 'superseded' ? offer : null;

    // Only devices the user has not set up yet can take over a role: the whole
    // operation deletes the newcomer's own rows, which is safe exactly while
    // there is nothing there to lose. `is_new` is the server's existing flag for
    // that (commission_acked_at IS NULL) — the probe is still the real gate.
    const candidates = devices.filter(d =>
        d.node_cid && d.node_cid !== node_cid && d.is_new && !d.is_group && !d.is_kit);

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

    if (!superseded && candidates.length === 0) return null;

    return (
        <>
            {superseded && (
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

            {candidates.length > 0 && (
                <button className="btn btn-secondary" onClick={() => setPickOpen(true)} disabled={busy}>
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
