// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// bannerRemote.jsx — Home: "this server can be opened from anywhere"
// ============================================================================
// design/Remote_Access_Design.md §4.4. Offered to EVERYONE signed in, not only
// admins — the person who most needs the remote address is whoever is away
// from home next — and only on an address that is not already the remote one.
//
// ★ ONCE PER USER on this browser: Open or Not now, and it does not come back.
// The card in Server Config keeps Open for an admin; anyone else can still
// reach the remote address from an invite link or by signing in there.
//
// Props:
//   send — WebSocket send
// ============================================================================

import { useState } from 'react';
import { ERRORS }  from '../../../shared/Shared.js';
import { useUser } from '../context/UserContext.js';
import { useT }    from '../context/I18nContext.jsx';
import SectionHeader    from './sectionHeader.jsx';
import { SectionError } from './configComponents.jsx';
import { loadFlag, saveFlag } from '../utils/localPrefs.js';
import { openRemote, isRemoteOrigin } from '../utils/remoteHandoff.js';

export default function RemoteBanner({ send }) {
    const { t, tError }        = useT();
    const { user, settings }   = useUser();
    const remote_url           = settings?.remote_url ?? null;
    const key                  = `remote_banner_seen.${user?.user_id}`;
    // Read each render, not once: the key names the user, who may arrive late.
    const [seen,  setSeen]     = useState(false);
    const [busy,  setBusy]     = useState(false);
    const [error, setError]    = useState('');

    if (!user || !remote_url || seen || loadFlag(key) || isRemoteOrigin(remote_url)) return null;

    function dismiss() { saveFlag(key, true); setSeen(true); }

    async function open() {
        setBusy(true); setError('');
        try {
            await openRemote(send);
            saveFlag(key, true);
        } catch (e) {
            setError(e?.code === ERRORS.INVALID_OPERATION ? t('remote.handoff_unavailable') : tError(e));
            setBusy(false);
        }
    }

    return (
        <div className="card">
            <SectionHeader title={t('home.remote_title')} />
            <div className="drawer-item drawer-item--stack">
                <span className="font-md">{t('home.remote_body')}</span>
                <span className="dim font-sm" style={{ overflowWrap: 'anywhere' }}>{remote_url}</span>
                <div className="row gap-md wrap">
                    <button className="btn btn-primary font-md py-xs px-lg" disabled={busy} onClick={open}>
                        {busy ? '…' : t('remote.open')}
                    </button>
                    <button className="btn btn-secondary font-md py-xs px-lg" disabled={busy} onClick={dismiss}>
                        {t('home.remote_not_now')}
                    </button>
                </div>
                <SectionError msg={error} />
            </div>
        </div>
    );
}
