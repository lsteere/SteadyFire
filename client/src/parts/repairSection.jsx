// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// repairSection.jsx — the re-pair notice on a device's own page
// ============================================================================
// A device was factory-reset and is back on the fabric under a new id. The
// server already offered to continue it as the device it was, once, right after
// pairing; this is where that offer lives afterwards — for the user who
// dismissed the prompt or was not holding the phone at the time.
//
// ★ NOTHING HERE IS STORED. "Is this device superseded" is derived every time
// the page opens, so the notice appears on its own and disappears on its own —
// the moment the newcomer is configured, or either node is removed. There is no
// flag to set, clear, or leave stale.
//
// ⚠ THE NOTICE IS THE POINT, not the button. A re-paired device leaves the GOOD
// NAME ON THE CORPSE: pickers show "Kitchen Lamp" (dead) beside "· Dimmable
// Light 3" (alive), and the one that looks right is the one that does nothing.
// The old device is not offline — it is defunct — and this is the only place
// that says so.
//
// ★ THERE IS NO PICKER, AND ADDING ONE IS NOT A SMALL CHANGE. Both node cids
// come from the unit's own identity, which is what makes the layout guaranteed
// to come back identical. Choosing the other side from a list is a different
// operation ("Replace"); it was built, and removed.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';
import ModalConfirm from './modalConfirm.jsx';
import { MOVES_AS, CLEARS_AS, labelled } from '../utils/remapLabels.js';

export default function RepairSection({
    node_cid, send, connected, showToast, onDone,
}) {
    const { t } = useT();

    const [offer,   setOffer]   = useState(null);
    const [pending, setPending] = useState(null);   // { new_node_cid, name, probe }
    const [busy,    setBusy]    = useState(false);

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

    // Probe first for the same reason NODE_REMOVE probes: the offer is derived
    // and may have stopped being true between the page loading and the tap.
    async function probeAnd(new_node_cid, name) {
        if (busy) return;
        setBusy(true);
        try {
            const probe = await send(COMMANDS.NODE_REMAP, {
                old_node_cid: node_cid, new_node_cid, force: false,
            });
            setPending({ new_node_cid, name, probe });
        } catch (err) {
            showToast?.(t('repair.failed', { error: err.message }));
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
                force:        true,
            });
            // fabric_removed === false means the old entry is still commissioned
            // and the next sync will re-admit it as a stranger. That is the
            // user's ONLY warning, so it is sticky rather than a passing toast.
            if (result.fabric_removed === false) {
                showToast?.(t('repair.done_ghost_warning', { name: P.name || '' }), { sticky: true });
            } else {
                showToast?.(t('repair.done', { name: P.name || '' }));
            }
            onDone?.();
        } catch (err) {
            showToast?.(t('repair.failed', { error: err.message }));
        }
    }

    if (!superseded) return null;

    return (
        <>
            <div className="notice-strip">
                <span className="grow">
                    <strong>{t('repair.superseded_title')}</strong>{' '}
                    {t('repair.superseded_body', { name: superseded.name || '' })}{' '}
                    {t('repair.superseded_hint')}
                </span>
                {superseded.can_remap && (
                    <button
                        className="btn btn-secondary shrink-0"
                        disabled={busy}
                        onClick={() => probeAnd(superseded.node_cid, superseded.name)}
                    >
                        {t('repair.superseded_adopt', { name: superseded.name || '' })}
                    </button>
                )}
            </div>

            {/* It says what MOVES rather than what breaks: that is the question
                being answered, and it is the opposite of what the Remove dialog
                beside it has to say. */}
            <ModalConfirm
                open={!!pending}
                title={t('repair.offer_title')}
                body={(() => {
                    if (!pending) return '';
                    const { probe, name } = pending;
                    if (!probe.ok) return <p>{t('repair.no_longer_available')}</p>;

                    const named = labelled(probe.moving, MOVES_AS, m => m.table);
                    // ⚠ WHAT THE INCOMING DEVICE LOSES, ALWAYS SHOWN WHEN THERE
                    // IS ANY. These are the minor attachments the re-pair clears
                    // to make room — small enough not to refuse the operation,
                    // far too big to delete without saying so.
                    const clearing = labelled(probe.discards, CLEARS_AS);
                    return (<>
                        <p>{t('repair.offer_body', { name: name || '' })}</p>
                        {named.length > 0 && (<>
                            <p><strong>{t('repair.moving')}</strong></p>
                            <ul>{named.map(m => <li key={m.table}>{t(MOVES_AS[m.table])}</li>)}</ul>
                        </>)}
                        {clearing.length > 0 && (<>
                            <p><strong>{t('repair.clearing', { name: name || '' })}</strong></p>
                            <ul>
                                {clearing.map(d => (
                                    <li key={`${d.table}.${d.column}`}>
                                        {t(CLEARS_AS[`${d.table}.${d.column}`])}
                                    </li>
                                ))}
                            </ul>
                        </>)}
                    </>);
                })()}
                confirmLabel={t('repair.offer_confirm')}
                onConfirm={pending?.probe?.ok ? commit : undefined}
                onCancel={() => setPending(null)}
            />
        </>
    );
}
