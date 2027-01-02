// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetHelper.jsx
// ============================================================================
// The way to the Android helper app (design/Bluetooth_Helper_Design.md section
// 12). On an Android phone, Add Device asks how: search with this phone, or
// enter a code. Searching opens the helper, which does the rest on its own
// screen. On a phone that has it, a waiting device's card comes straight to opening
// it, and so does "Open the helper" beside Commission once a code is entered.
//
// ★ NO SETTING AND NOTHING TO TRY. A visit that connects is remembered by this
// browser for this person (utils/helperApp.js), and the helper is offered from then on.
//
// ★ IT GOES HOME FIRST, so leaving the helper shows Home, where what was added is.
//
// ★★ FORGOTTEN ONLY WHEN THE PERSON TAPS INSTALL. The page staying in view does
// not prove nothing opened: Firefox asks in a prompt over the page, and the page
// stays visible under it. So after a moment this says what to do if nothing did.
//
// Props:
//   ask      — null (closed); { choose: true }; or what to open the helper for:
//              {}, { setup_code } or { discovery_id }
//   onClose(asked) — close, unless something else has been asked since
//   send, helperState (pairing.getAll's `helper`)
//   onSearch, onEnterCode — the two choices
//   onOpening   — the helper is about to be opened

import { useState, useEffect, useRef } from 'react';
import Sheet from './sheet.jsx';
import { useNav } from '../context/NavContext.js';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';
import { COMMANDS, HELPER_UPDATE } from '../../../shared/Shared.js';
import { forgetHelper, helperLink, helperWords, openHelperLink, rememberHelper } from '../utils/helperApp.js';

const _NOTHING_OPENED_MS = 3_000;

export default function SheetHelper({ ask, onClose, send, helperState = null, onSearch, onEnterCode, onOpening }) {
    const { t, tError } = useT();
    const nav = useNav();
    const { user, settings } = useUser();
    const [handed, setHanded]   = useState(null);    // { link, expires_at, joins, Target_ }
    const [nothing, setNothing] = useState(false);   // long enough in view to ask
    const [error, setError]     = useState('');
    const joins = helperState?.joins ?? 0;

    async function open(Target_) {
        setError('');
        setNothing(false);
        onOpening();
        try {
            const { pass, expires_in_ms } = await send(COMMANDS.BLUETOOTH_HELPER_PASS, { ...Target_, words: helperWords(t) });
            const link = helperLink(pass, settings?.server_name);
            setHanded({ link, expires_at: Date.now() + expires_in_ms, joins, Target_ });
            openHelperLink(link);
        } catch (err) {
            setError(tError(err));
        }
    }

    // A pass is for one visit, so an old link is asked for again.
    function again() {
        if (Date.now() < handed.expires_at) openHelperLink(handed.link);
        else open(handed.Target_);
    }

    function install() {
        forgetHelper(user?.user_id);
        onClose(ask);
        nav.onHelperInstall();
    }

    const askedRef = useRef(null);
    useEffect(() => {
        if (askedRef.current === ask) return;
        askedRef.current = ask;
        setHanded(null);
        setError('');
        setNothing(false);
        if (ask && !ask.choose) open(ask);
    }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps

    // It connected: remembered, and this is done with. Refused as too old stays to say so.
    const too_old = !!handed && joins > handed.joins && helperState?.update === HELPER_UPDATE.REQUIRED;
    useEffect(() => {
        if (!handed || joins <= handed.joins) return;
        rememberHelper(user?.user_id);
        if (!too_old) onClose(ask);
    }, [handed, joins]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!handed) return;
        let timer = null;
        const watch = () => {
            clearTimeout(timer);
            if (document.visibilityState === 'visible') timer = setTimeout(() => setNothing(true), _NOTHING_OPENED_MS);
        };
        watch();
        document.addEventListener('visibilitychange', watch);
        return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', watch); };
    }, [handed]);

    // Still what it was while it slides away.
    const shownRef = useRef(ask);
    if (ask) shownRef.current = ask;
    const old = helperState?.update === HELPER_UPDATE.AVAILABLE && !!helperState.available;

    if (shownRef.current?.choose) {
        return (
            <Sheet
                open={!!ask}
                title={t('devices.add_device')}
                options={[
                    { value: 'search', label: t('helper_app.search') },
                    { value: 'code',   label: t('helper_app.enter_code') },
                ]}
                onSelect={choice => (choice === 'code' ? onEnterCode() : onSearch())}
                onClose={() => onClose(ask)}
            />
        );
    }
    return (
        <Sheet open={!!ask} title={t('devices.add_device')} onClose={() => onClose(ask)}>
            <div className="col gap-md pt-sm px-lg pb-md">
                {error ? <p className="status-error my-0">{error}</p>
                    : too_old ? <p className="font-md my-0">{t('helper_app.update_required')}</p>
                    : <p className="font-md my-0">{t('helper_app.opening')}</p>}
                {!too_old && old && <p className="font-md dim my-0">{t('helper_app.old', helperState)}</p>}
                {!error && !too_old && nothing && <p className="font-md dim my-0">{t('helper_app.nothing')}</p>}
                {(error || too_old || nothing) && (
                    <div className="row gap-sm wrap">
                        {error
                            ? <button className="btn btn-secondary" onClick={() => open(ask)}>{t('helper_app.again')}</button>
                            : !too_old && <button className="btn btn-secondary" onClick={again}>{t('helper_app.again')}</button>}
                        {!error && <button className="btn btn-secondary" onClick={install}>{t('helper_app.install')}</button>}
                    </div>
                )}
            </div>
        </Sheet>
    );
}
