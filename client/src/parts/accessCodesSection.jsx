// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// accessCodesSection.jsx — the codes a service admits people with
// ============================================================================
// Device-page card listing the access codes a lock holds. Read-only: it names
// the occupied slots and how full the lock is. Adding and removing are a later
// slice, and a PIN is never among what comes back — the protocols return
// credential indices, not credential data, so there is nothing to reveal even
// if a reveal were wanted.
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
// ============================================================================

import { useState, useEffect, Fragment } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { invalidPinReason } from '../../../shared/Credential.js';
import CollapseCard from './collapseCard.jsx';
import ModalConfirm from './modalConfirm.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function AccessCodesSection({ cluster_cid, send }) {
    const { t } = useT();
    const [limits, setLimits] = useState(null);   // null until the probe answers
    const [codes,  setCodes]  = useState(null);   // null until the card is opened
    const [busy,   setBusy]   = useState(false);
    const [error,  setError]  = useState(null);
    const [adding, setAdding] = useState(false);        // the add form is open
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
    async function addCode() {
        const invalid = invalidPinReason(pin, limits);
        if (invalid) { setError(invalid); return; }

        setBusy(true);
        try {
            const added = await send(COMMANDS.CREDENTIAL_ADD, { cluster_cid, name: name.trim() || null, pin });
            setCodes([...(codes ?? []), { index: added.index, name: added.name, status: 'OccupiedEnabled', credential_count: 1 }]
                .sort((a, b) => a.index - b.index));
            setName(''); setPin(''); setAdding(false); setError(null);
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
    // Before the walk the honest summary is the capacity alone: how many slots
    // are USED is precisely what has not been read yet.
    const summary  = codes
        ? t('accesscodes.summary',  { used: codes.length, capacity })
        : t('accesscodes.capacity', { capacity });

    return (<>
        <CollapseCard
            title={t('accesscodes.title')}
            summary={summary}
            onToggle={loadCodes}
        >
            {error ? (
                <div className="dim font-sm">{error}</div>
            ) : busy || !codes ? (
                <div className="dim font-sm">{t('common.loading')}</div>
            ) : codes.length === 0 ? (
                <div className="dim font-sm">{t('accesscodes.empty')}</div>
            ) : (
                codes.map(code => (
                    <Fragment key={code.index}>
                    <div className="drawer-item drawer-item--spread">
                        <span>
                            {/* A slot filled outside this app can carry no name.
                                Saying which slot is still useful — it is how the
                                same entry is found again. */}
                            {code.name || t('accesscodes.unnamed', { index: code.index })}
                        </span>
                        <span className="row">
                            <span className="dim font-sm">
                                {code.status ?? ''}
                                {code.credential_count > 0
                                    ? ` · ${t('accesscodes.credential_count', { count: code.credential_count })}`
                                    : ''}
                            </span>
                            <button
                                className="btn"
                                disabled={busy}
                                onClick={() => { setChanging(code.index); setNewPin(''); setError(null); }}
                            >{t('accesscodes.change')}</button>
                            <button
                                className="btn btn-danger"
                                disabled={busy}
                                onClick={() => setPending(code)}
                            >{t('common.remove')}</button>
                        </span>
                    </div>
                    {/* The replacement field sits under the row it belongs to,
                        so there is never a doubt about whose code is changing. */}
                    {changing === code.index && (
                        <div className="mt-sm">
                            <input
                                type="text"
                                inputMode="numeric"
                                autoComplete="off"
                                value={newPin}
                                placeholder={t('accesscodes.new_pin_placeholder')}
                                onChange={e => setNewPin(e.target.value)}
                            />
                            <div className="row mt-sm">
                                <button className="btn btn-primary" disabled={busy} onClick={() => changePin(code)}>
                                    {busy ? t('common.loading') : t('common.save')}
                                </button>
                                <button className="btn" disabled={busy} onClick={() => { setChanging(null); setNewPin(''); setError(null); }}>
                                    {t('common.cancel')}
                                </button>
                            </div>
                        </div>
                    )}
                    </Fragment>
                ))
            )}

            {/* Adding. The form only appears once the list has loaded: a free
                slot is chosen from what the lock actually holds, so offering to
                add before knowing that would be offering to guess. */}
            {!error && codes && (adding ? (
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
                        value={pin}
                        placeholder={t('accesscodes.pin_placeholder')}
                        onChange={e => setPin(e.target.value)}
                    />
                    <div className="row mt-sm">
                        <button className="btn btn-primary" disabled={busy} onClick={addCode}>
                            {busy ? t('common.loading') : t('common.save')}
                        </button>
                        <button className="btn" disabled={busy} onClick={() => { setAdding(false); setPin(''); setName(''); setError(null); }}>
                            {t('common.cancel')}
                        </button>
                    </div>
                </div>
            ) : (
                <button
                    className="btn mt-sm"
                    disabled={busy || codes.length >= capacity}
                    onClick={() => setAdding(true)}
                >{codes.length >= capacity ? t('accesscodes.full') : t('accesscodes.add')}</button>
            ))}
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
    </>);
}
