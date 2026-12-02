// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardAccessCodes.jsx — the codes a service admits people with
// ============================================================================
// Device-page card listing the access codes a lock holds — one row per SLOT,
// occupied or not. A PIN is never among what comes back: the protocols return
// credential indices, not credential data, so there is nothing to reveal even
// if a reveal were wanted.
//
// ★ THE SLOT IS THE ROW, NOT THE CODE. A lock has a fixed number of numbered
// slots and every one of them is a fact about the lock — an empty slot is where
// the next code goes, and its number is what the lock will report when someone
// opens the door with it. Listing only the occupied ones made "available" a
// count in a summary line, so adding a code meant trusting the app to pick a
// slot and reading back afterwards where it went. Now the empty row IS the add
// button, and picking it says which slot to write.
//
// ★ THE CARD HIDES WHEN THE SERVICE DOES NOT HOLD CODES, NOT WHEN IT HOLDS
// NONE. "Unsupported" and "empty" look identical in a listing and mean opposite
// things: a lamp should show no card at all, while a lock with every slot free
// must still show one — that emptiness is the fact the admin came to check, and
// it is where a code gets added next.
//
// ★ TWO LOADS, BECAUSE THEY COST DIFFERENT AMOUNTS. Reading the lock's limits
// is a few attribute reads; reading its slots is one device round-trip EACH,
// measured at ~1s per slot. So mounting asks only whether the surface exists
// (instant for anything that is not a lock — the server answers from memory),
// and the walk runs when a person opens the card. Loading everything up front
// would have put ten seconds of lock traffic behind every visit to the page.
//
// ⚠ DELIBERATELY NOT persisted open (no persistKey). A remembered-open card
// renders expanded with no toggle to hang the load on, so it would sit on
// "Loading…" forever — and fixing that by loading at mount would fire the slow
// walk on every visit, which is the thing being avoided. Starting collapsed
// keeps the walk something a person asked for.
//
// Nothing here knows what a lock is. The service either declares that it holds
// credentials or it does not; a second protocol that grows codes lights this up
// with no change on this side.
//
// Props:
//   cluster_cid — the credential-holding cluster on the scoped service
//   send        — command transport
//   className   — the wrapper's. Under a device page's picture it spaces itself
//                 off the controls above; as a card in a .card-grid it must not,
//                 or it sits lower than the cards in the next column.
// ============================================================================

import { useState, useEffect, Fragment } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { invalidPinReason } from '../../../shared/Credential.js';
import CollapseCard from '../parts/cardCollapse.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import { useT } from '../context/I18nContext.jsx';
import { AddIcon, EditIcon, DeleteIcon, CancelIcon, SaveIcon } from '../utils/Icons.jsx';

export default function AccessCodesSection({ cluster_cid, send, className = 'w-full mt-md' }) {
    const { t } = useT();
    const [limits, setLimits] = useState(null);   // null until the probe answers
    const [codes,  setCodes]  = useState(null);   // null until the card is opened
    const [busy,   setBusy]   = useState(false);
    const [error,  setError]  = useState(null);
    const [adding, setAdding] = useState(null);          // slot the add form is filling
    const [name,   setName]   = useState('');
    const [pin,    setPin]    = useState('');
    const [pending, setPending] = useState(null);        // code awaiting remove confirmation
    const [changing, setChanging] = useState(null);      // slot whose code is being replaced
    const [newPin, setNewPin]     = useState('');

    // Probe: does this service hold codes at all, and under what rules.
    useEffect(() => {
        if (!cluster_cid) return;
        let live = true;

        setLimits(null); setCodes(null); setError(null);
        send(COMMANDS.CREDENTIAL_LIST, { cluster_cid, include_codes: false })
            .then(result => { if (live && result?.supported) setLimits(result); })
            .catch(err   => { if (live) setError(err?.message ?? String(err)); });

        return () => { live = false; };
    }, [cluster_cid, send]);

    // An unsupported service renders nothing at all — see the header note. A
    // probe that FAILED is not the same thing: an offline lock still holds its
    // codes, so the card stays and says so.
    if (!limits && !error) return null;

    // ★ The list is patched from what the write RETURNED, never re-walked. A
    // re-walk is ten seconds of lock traffic to re-learn what the server just
    // told us, and it would make every add feel broken.
    async function addCode(index) {
        const invalid = invalidPinReason(pin, limits);
        if (invalid) { setError(invalid); return; }

        setBusy(true);
        try {
            // The slot travels with the code. The server still has the last word
            // on whether it is free — a code kept in the lock vendor's own store
            // is invisible to the walk this list was built from.
            const added = await send(COMMANDS.CREDENTIAL_ADD, { cluster_cid, name: name.trim() || null, pin, index });
            setCodes([...(codes ?? []), { index: added.index, name: added.name, status: 'OccupiedEnabled', credential_count: 1 }]
                .sort((a, b) => a.index - b.index));
            setName(''); setPin(''); setAdding(null); setError(null);
        } catch (err) {
            setError(err?.message ?? String(err));
        } finally {
            setBusy(false);
        }
    }

    // Changing rather than remove-then-add: the slot and its name survive, and a
    // failure halfway cannot leave someone with no code at all.
    async function changePin(code) {
        const invalid = invalidPinReason(newPin, limits);
        if (invalid) { setError(invalid); return; }

        setBusy(true);
        try {
            await send(COMMANDS.CREDENTIAL_CHANGE_PIN, { cluster_cid, index: code.index, pin: newPin });
            setChanging(null); setNewPin(''); setError(null);
        } catch (err) {
            setError(err?.message ?? String(err));
        } finally {
            setBusy(false);
        }
    }

    async function removeCode(code) {
        setBusy(true);
        try {
            await send(COMMANDS.CREDENTIAL_REMOVE, { cluster_cid, index: code.index });
            setCodes((codes ?? []).filter(c => c.index !== code.index));
            setError(null);
        } catch (err) {
            setError(err?.message ?? String(err));
        } finally {
            setBusy(false);
        }
    }

    async function loadCodes() {
        if (codes || busy) return;   // walked once per visit; it is slow
        setBusy(true);
        try {
            const result = await send(COMMANDS.CREDENTIAL_LIST, { cluster_cid });
            setCodes(result?.codes ?? []);
            setError(null);
        } catch (err) {
            setError(err?.message ?? String(err));
        } finally {
            setBusy(false);
        }
    }

    const capacity = limits?.capacity ?? 0;
    // One entry per slot the lock has, occupied or not. Bounded by the greater
    // of the two so a lock that under-reports its capacity still shows every
    // code it actually handed back — a code that exists and is not listed is
    // the one failure this card must never have.
    const byIndex  = new Map((codes ?? []).map(c => [c.index, c]));
    const slots    = Array.from(
        { length: Math.max(capacity, ...(codes ?? []).map(c => c.index), 0) },
        (_, i) => ({ index: i + 1, code: byIndex.get(i + 1) ?? null }),
    );
    // Before the walk the honest summary is the capacity alone: how many slots
    // are USED is precisely what has not been read yet.
    const summary  = codes
        ? t('accesscodes.summary',  { used: codes.length, capacity })
        : t('accesscodes.capacity', { capacity });

    // Its own spacing, so an unsupported service leaves no gap: the page used to
    // wrap this in a mt-md div that stayed behind when the section returned null.
    return (<div className={className}>
        <CollapseCard
            title={t('accesscodes.title')}
            summary={summary}
            onToggle={loadCodes}
        >
            {error ? (
                <div className="dim font-sm">{error}</div>
            ) : busy && !codes ? (
                <div className="dim font-sm">{t('common.loading')}</div>
            ) : !codes ? null : (
                slots.map(({ index, code }) => (
                    <Fragment key={index}>
                    <div className="drawer-item drawer-item--spread">
                        {/* min-w-0 so a long name wraps instead of pushing the
                            icons off the right edge. */}
                        <span className="min-w-0">
                            <span className="dim">{index})&nbsp;</span>
                            {code
                                ? (code.name || t('accesscodes.unnamed_code'))
                                : <span className="dim">{t('accesscodes.available')}</span>}
                            {/* Said only when it is NOT the ordinary case. A
                                slot that is occupied, enabled and holds one
                                credential is what every row would otherwise
                                repeat; a slot holding NO credential is a name
                                that opens nothing, and that is worth a line. */}
                            {code?.credential_count === 0 && (
                                <span className="dim font-sm">{` · ${t('accesscodes.no_credential')}`}</span>
                            )}
                            {code?.status && code.status !== 'OccupiedEnabled' && (
                                <span className="dim font-sm">{` · ${code.status}`}</span>
                            )}
                        </span>
                        <span className="row-actions">
                            {code ? (<>
                                <button
                                    className="btn btn-icon btn-icon--small"
                                    title={t('accesscodes.change')}
                                    disabled={busy}
                                    onClick={() => { setChanging(index); setAdding(null); setNewPin(''); setError(null); }}
                                ><EditIcon /></button>
                                <button
                                    className="btn btn-icon btn-icon--small"
                                    title={t('common.remove')}
                                    disabled={busy}
                                    onClick={() => setPending(code)}
                                ><DeleteIcon /></button>
                            </>) : (
                                <button
                                    className="btn btn-icon btn-icon--small"
                                    title={t('accesscodes.add')}
                                    disabled={busy}
                                    onClick={() => { setAdding(index); setChanging(null); setName(''); setPin(''); setError(null); }}
                                ><AddIcon /></button>
                            )}
                        </span>
                    </div>

                    {/* Both forms open UNDER the row they belong to, so which
                        slot is being written is never in doubt. */}
                    {changing === index && (
                        <div className="mt-sm">
                            <input
                                type="text"
                                inputMode="numeric"
                                autoComplete="off"
                                spellCheck={false}
                                value={newPin}
                                placeholder={t('accesscodes.new_pin_placeholder')}
                                onChange={e => setNewPin(e.target.value)}
                            />
                            <div className="row-actions form-actions mt-sm">
                                <button className="btn btn-icon" title={t('common.cancel')} disabled={busy} onClick={() => { setChanging(null); setNewPin(''); setError(null); }}><CancelIcon /></button>
                                <button className="btn btn-icon" title={t('common.save')} disabled={busy} onClick={() => changePin(code)}>
                                    {busy ? '…' : <SaveIcon />}
                                </button>
                            </div>
                        </div>
                    )}
                    {adding === index && (
                        <div className="mt-sm">
                            <input
                                type="text"
                                value={name}
                                placeholder={t('accesscodes.name_placeholder')}
                                onChange={e => setName(e.target.value)}
                            />
                            <input
                                className="mt-sm"
                                /* Not type=password: this is being SET, not recalled, and
                                   a masked field a person cannot check is how a wrong
                                   code gets stored. inputMode brings up the digit pad,
                                   autoComplete off keeps it out of the browser's saved
                                   values. */
                                type="text"
                                inputMode="numeric"
                                autoComplete="off"
                                spellCheck={false}
                                value={pin}
                                placeholder={t('accesscodes.pin_placeholder')}
                                onChange={e => setPin(e.target.value)}
                            />
                            <div className="row-actions form-actions mt-sm">
                                <button className="btn btn-icon" title={t('common.cancel')} disabled={busy} onClick={() => { setAdding(null); setPin(''); setName(''); setError(null); }}><CancelIcon /></button>
                                <button className="btn btn-icon" title={t('common.save')} disabled={busy} onClick={() => addCode(index)}>
                                    {busy ? '…' : <SaveIcon />}
                                </button>
                            </div>
                        </div>
                    )}
                    </Fragment>
                ))
            )}

            {!error && limits?.min_length != null && limits?.max_length != null && (
                <div className="dim font-sm mt-sm">
                    {t('accesscodes.pin_rule', { min: limits.min_length, max: limits.max_length })}
                </div>
            )}
        </CollapseCard>

        <ModalConfirm
            open={!!pending}
            title={t('accesscodes.remove_title')}
            body={t('accesscodes.remove_confirm', {
                name: pending?.name || t('accesscodes.unnamed', { index: pending?.index }),
            })}
            confirmLabel={t('common.remove')}
            onConfirm={async () => { await removeCode(pending); setPending(null); }}
            onCancel={() => setPending(null)}
        />
    </div>);
}
