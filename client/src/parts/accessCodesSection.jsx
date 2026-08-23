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

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import CollapseCard from './collapseCard.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function AccessCodesSection({ cluster_cid, send }) {
    const { t } = useT();
    const [limits, setLimits] = useState(null);   // null until the probe answers
    const [codes,  setCodes]  = useState(null);   // null until the card is opened
    const [busy,   setBusy]   = useState(false);
    const [error,  setError]  = useState(null);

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

    return (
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
                    <div key={code.index} className="drawer-item drawer-item--spread">
                        <span>
                            {/* A slot filled outside this app can carry no name.
                                Saying which slot is still useful — it is how the
                                same entry is found again. */}
                            {code.name || t('accesscodes.unnamed', { index: code.index })}
                        </span>
                        <span className="dim font-sm">
                            {code.status ?? ''}
                            {code.credential_count > 0
                                ? ` · ${t('accesscodes.credential_count', { count: code.credential_count })}`
                                : ''}
                        </span>
                    </div>
                ))
            )}
            {!error && limits?.min_length != null && limits?.max_length != null && (
                <div className="dim font-sm mt-sm">
                    {t('accesscodes.pin_rule', { min: limits.min_length, max: limits.max_length })}
                </div>
            )}
        </CollapseCard>
    );
}
