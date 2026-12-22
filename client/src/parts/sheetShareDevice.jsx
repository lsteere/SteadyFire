// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetShareDevice.jsx — Device Settings › Share with another app
// ============================================================================
// The same device in another app as well (another server, a phone's home app),
// without resetting it. The sheet lists the apps it is in, and Get a code opens
// it to one more for a limited time. Remove takes it out of one of them, which
// frees the place that app held.
//
// Get a code, Stop sharing and Remove are ACTIONS (Save rules, rule 6): they
// happen at once and keep their words.
//
// ★ Remove's question is a second step of this sheet, not a ModalConfirm: a
// sheet draws above a dialog. Dismissing the question goes back to the list.
//
// ★ The code lives in this sheet's state only. The server never gives it out
// twice, so closing the sheet loses it, and Get a new code closes the old one.
//
//   <ShareDeviceSheet open={…} onClose={…} send={send} node_cid={…} name="Back door"
//                     showToast={showToast} />
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun, REMOVE_FROM_APP_TIMEOUT_MS } from '../../../shared/Shared.js';
import { NAME as BRAND } from '../../../shared/Brand.js';
import Sheet from './sheet.jsx';
import { copyText } from '../utils/clipboard.js';
import { formatTime } from '../utils/display.js';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';

/**
 * @param {object}   props
 * @param {boolean}  props.open
 * @param {Function} props.onClose
 * @param {Function} props.send
 * @param {string}   props.node_cid
 * @param {string}   props.name       - the device, as the user knows it
 * @param {Function} [props.showToast]
 */
export default function ShareDeviceSheet({ open, onClose, send, node_cid, name, showToast }) {
    const { t } = useT();
    const { user, settings } = useUser();
    const [sharing, setSharing] = useState(null);   // { apps, max, open_until } from the device
    const [code,    setCode]    = useState(null);   // { code, expires_at } given to us just now
    const [error,   setError]   = useState(null);
    const [busy,    setBusy]    = useState(false);
    const [asking,  setAsking]  = useState(null);   // the app Remove was pressed on

    async function load() {
        setError(null);
        setSharing(null);
        try {
            setSharing(await send(COMMANDS.NODE_GET_SHARING, { node_cid }));
        } catch (e) {
            setError(e.message);
        }
    }

    useEffect(() => {
        if (open) load();
        else { setSharing(null); setCode(null); setError(null); setAsking(null); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, node_cid]);

    // The code stops working when its time is up; so does the sheet's copy of it.
    const open_until = code?.expires_at ?? sharing?.open_until ?? null;
    useEffect(() => {
        if (!open_until) return undefined;
        const Timer = setTimeout(() => {
            setCode(null);
            setSharing(S => (S ? { ...S, open_until: null } : S));
        }, Math.max(0, Date.parse(open_until) - Date.now()));
        return () => clearTimeout(Timer);
    }, [open_until]);

    async function getCode() {
        setBusy(true);
        try {
            setCode(await send(COMMANDS.NODE_SHARE, { node_cid }));
        } catch (e) {
            showToast?.(e.message);
        } finally {
            setBusy(false);
        }
    }

    async function stop() {
        setBusy(true);
        try {
            await send(COMMANDS.NODE_STOP_SHARING, { node_cid });
            setCode(null);
            setSharing(S => (S ? { ...S, open_until: null } : S));
            showToast?.(t('share.stopped', { name }));
        } catch (e) {
            showToast?.(e.message);
        } finally {
            setBusy(false);
        }
    }

    async function remove() {
        const app = appName(asking);
        setBusy(true);
        try {
            setSharing(await send(COMMANDS.NODE_REMOVE_FROM_APP, { node_cid, app_id: asking.app_id },
                { timeout_ms: REMOVE_FROM_APP_TIMEOUT_MS }));
            showToast?.(t('share.removed', { name, app }));
        } catch (e) {
            showToast?.(e.message);
            load();
        } finally {
            // Removing closes any open code. If it stopped before that, the list
            // load() just asked for says a code is still good.
            setCode(null);
            setAsking(null);
            setBusy(false);
        }
    }

    async function copy() {
        showToast?.(await copyText(code.code.replace(/-/g, '')) ? t('share.copied') : t('share.copy_failed'));
    }

    const apps = sharing?.apps ?? [];
    const appName = App_ => (App_.this_server ? t('share.this_server') : (App_.label || App_.maker || t('share.unknown_app')));
    const makerOf = App_ => (!App_.this_server && App_.label && App_.maker !== App_.label ? App_.maker : null);
    // An app with no name, or one that reads the same as another, shows its id.
    const needsId = App_ => !App_.this_server && ((!App_.label && !App_.maker)
        || apps.some(Other => Other !== App_ && appName(Other) === appName(App_) && makerOf(Other) === makerOf(App_)));
    const full = sharing?.max != null && apps.length >= sharing.max;

    if (asking) {
        const app = appName(asking);
        return (
            <Sheet open={open} title={t('share.remove_title', { app })} onClose={() => { if (!busy) setAsking(null); }}>
                <div className="col gap-md pt-sm px-lg pb-md">
                    {needsId(asking) && <span className="font-sm dim">{t('share.app_id', { id: asking.short_id })}</span>}
                    <p className="font-md my-0">{t('share.remove_body', { name, app })}</p>
                    {!asking.label && !asking.maker && <p className="font-md my-0">{t('share.remove_unknown')}</p>}
                    <div className="row gap-sm wrap">
                        <button className="btn btn-secondary" disabled={busy} onClick={() => setAsking(null)}>{t('common.cancel')}</button>
                        <button className="btn btn-danger" disabled={busy} onClick={remove}>
                            {busy ? t('share.removing') : t('share.remove')}
                        </button>
                    </div>
                </div>
            </Sheet>
        );
    }

    return (
        <Sheet open={open} title={t('share.title')} onClose={onClose}>
            <div className="col gap-md pt-sm px-lg pb-md">
                <p className="font-md my-0">{t('share.intro', { brand: BRAND })}</p>

                {error && <>
                    <p className="status-error my-0">{error}</p>
                    <div className="row gap-sm wrap">
                        <button className="btn btn-secondary" onClick={load}>{t('share.try_again')}</button>
                    </div>
                </>}

                {!error && !sharing && <p className="font-md dim my-0">{t('share.loading')}</p>}

                {sharing && <>
                    <div className="col gap-xs">
                        <span className="font-sm dim">{t('share.in_apps')}</span>
                        {apps.map(App_ => (
                            <div key={App_.app_id} className="row gap-sm">
                                <div className="col grow">
                                    <span className="font-md">{appName(App_)}</span>
                                    {makerOf(App_) && <span className="font-sm dim">{makerOf(App_)}</span>}
                                    {needsId(App_) && <span className="font-sm dim">{t('share.app_id', { id: App_.short_id })}</span>}
                                </div>
                                {!App_.this_server && canRun(user, COMMANDS.NODE_REMOVE_FROM_APP) && (
                                    <button className="btn btn-secondary font-md py-xs px-md shrink-0"
                                            disabled={busy} onClick={() => setAsking(App_)}>{t('share.remove')}</button>
                                )}
                            </div>
                        ))}
                        {sharing.max != null && (
                            <span className="font-sm dim">{t('share.count', { count: apps.length, max: sharing.max })}</span>
                        )}
                    </div>

                    {code ? <>
                        <span className="mono font-xl fw-semibold">{code.code}</span>
                        <p className="font-md my-0">{t('share.code_until', { time: formatTime(code.expires_at, settings) })}</p>
                        <p className="font-sm dim my-0">{t('share.code_warning')}</p>
                        <div className="row gap-sm wrap">
                            <button className="btn btn-secondary" onClick={copy}>{t('common.copy')}</button>
                            <button className="btn btn-secondary" disabled={busy} onClick={stop}>{t('share.stop')}</button>
                        </div>
                    </> : full ? (
                        <p className="font-md my-0">{t('share.full')}</p>
                    ) : <>
                        {sharing.open_until && (
                            <p className="font-md my-0">{t('share.earlier_until', { time: formatTime(sharing.open_until, settings) })}</p>
                        )}
                        <div className="row gap-sm wrap">
                            <button className="btn btn-primary" disabled={busy} onClick={getCode}>
                                {busy ? t('share.asking') : sharing.open_until ? t('share.new_code') : t('share.get_code')}
                            </button>
                            {sharing.open_until && (
                                <button className="btn btn-secondary" disabled={busy} onClick={stop}>{t('share.stop')}</button>
                            )}
                        </div>
                    </>}
                </>}
            </div>
        </Sheet>
    );
}
