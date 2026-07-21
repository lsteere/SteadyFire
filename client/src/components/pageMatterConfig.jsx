// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageMatterConfig.jsx
// ============================================================================
// Matter protocol adapter configuration — server URL, commissioning credentials
// (Thread dataset, Wi-Fi).
//
// Reached from the Server Config page via the Protocol Adapters card.
//
// Props:
//   open        — whether the page is visible
//   send        — WebSocket send function
//   onClose     — called when the page is dismissed
//   connStatus  — connection status enum (drives the connection notice)
//   adapterInfo — live adapter status from ADAPTER_INFO_UPDATED events

import { useState, useRef, useEffect } from 'react';
import { COMMANDS }            from '../../../shared/Shared.js';
import { useBodyScrollLock }   from '../hooks/useBodyScrollLock.js';
import Header                  from './_header.jsx';
import ConnectionNotice        from './_connectionNotice.jsx';
import ModalConfirm            from './_modalConfirm.jsx';
import PasswordInput           from './_passwordInput.jsx';
import { useT }                from '../context/I18nContext.jsx';

// ---- Helpers ----------------------------------------------------------------

function RestartBadge() {
    const { t } = useT();
    return (
        <span className="badge-warning" style={{ marginLeft: 'var(--space-8)' }}>
            {t('matter.restart_required')}
        </span>
    );
}

// Passive drift note — matterjs-server is pegged to the RapidFyer release and
// converges automatically on the next update, so this is informational only,
// NOT an actionable "update now" control.
function MiddlewareDriftBadge({ version }) {
    const { t } = useT();
    return (
        <span className="badge-warning">
            {t('matter.middleware_drift', { version })}
        </span>
    );
}

function SectionError({ msg }) {
    if (!msg) return null;
    return (
        <div style={{ color: 'var(--danger)', fontSize: 'var(--font-size-md)', padding: 'var(--space-4) 0' }}>
            {msg}
        </div>
    );
}

function SaveRow({ dirty, saving, onSave, restarting }) {
    const { t } = useT();
    if (!dirty && !restarting) return null;
    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-12)', marginTop: 'var(--space-4)' }}>
            {dirty && (
                <button
                    className="btn btn-primary"
                    style={{ padding: 'var(--space-4) var(--space-16)', fontSize: 'var(--font-size-md)' }}
                    onClick={onSave}
                    disabled={saving}
                >
                    {saving ? t('common.saving') : t('common.save')}
                </button>
            )}
            {restarting && (
                <span className="text-warning" style={{ fontSize: 'var(--font-size-md)' }}>
                    {t('matter.restarting')}
                </span>
            )}
        </div>
    );
}

// ---- Main component ---------------------------------------------------------

export default function MatterConfigPage({ open, send, onClose, connStatus, adapterInfo, navGuardRef, active }) {
    const { t } = useT();
    useBodyScrollLock(open);

    const [loading,   setLoading]   = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [configRef, setConfigRef] = useState(null);
    const [envFlags,  setEnvFlags]  = useState({
        thread_credentials_set: false,
        wifi_credentials_set:   false,
        wifi_ssid:              null,
    });

    // Adapter enable/disable (config.matter.enabled, default ON). RESTART_KEY.
    const [enabledDraft,     setEnabledDraft]     = useState(true);

    // Matter Server URL
    const [matterDraft,      setMatterDraft]      = useState({});
    const [matterVersions,   setMatterVersions]   = useState({ server: null, recommended: null, updateAvailable: false, serverLatest: null, lib: null });
    const [osUser,           setOsUser]           = useState(null);

    // sudoers snippets shown when a privileged helper is missing — built from
    // the server's actual OS user, never a hardcoded name
    const osUserForCmd   = osUser || '<your-user>';
    const otbrSudoCmd    = `echo "${osUserForCmd} ALL=(ALL) NOPASSWD: /usr/bin/ot-ctl dataset active -x" | sudo tee /etc/sudoers.d/otbr-dataset`;
    const [matterSaving,     setMatterSaving]     = useState(false);
    const [matterError,      setMatterError]      = useState('');
    const [matterRestarting, setMatterRestarting] = useState(false);

    // Thread Network
    const [threadSaving,   setThreadSaving]   = useState(false);
    const [threadError,    setThreadError]    = useState('');
    const [threadDraft,    setThreadDraft]    = useState('');
    const [threadEditing,  setThreadEditing]  = useState(false);
    const [threadFetching, setThreadFetching] = useState(false);
    const [threadPermErr,  setThreadPermErr]  = useState(false);

    // Wi-Fi Credentials
    const [wifiSaving,  setWifiSaving]  = useState(false);
    const [wifiError,   setWifiError]   = useState('');
    const [wifiDraft,   setWifiDraft]   = useState({ ssid: '', password: '' });
    const [wifiEditing, setWifiEditing] = useState(false);

    // Load config each time the page opens
    useEffect(() => {
        if (!open) return;

        setLoading(true);
        setLoadError(null);
        setMatterRestarting(false);

        send(COMMANDS.SYSTEM_CONFIG_GET)
            .then(result => {
                const c = result.config;
                setConfigRef(JSON.parse(JSON.stringify(c)));
                setEnvFlags({
                    thread_credentials_set: result.thread_credentials_set ?? false,
                    wifi_credentials_set:   result.wifi_credentials_set   ?? false,
                    wifi_ssid:              result.wifi_ssid               ?? null,
                });
                setMatterVersions({
                    server:          result.matterjs_server_version             ?? null,
                    recommended:     result.matterjs_server_recommended_version ?? null,
                    updateAvailable: result.matterjs_server_update_available    ?? false,
                    serverLatest:    result.matterjs_server_latest_version      ?? null,
                    lib:             result.matterjs_lib_version                ?? null,
                });
                setOsUser(result.os_user ?? null);
                setEnabledDraft(c.matter?.enabled !== false);
                setMatterDraft({ matterServerUrl: c.matterServerUrl ?? '' });
                setLoading(false);
            })
            .catch(e => {
                setLoadError(e.message || t('matter.load_failed'));
                setLoading(false);
            });
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    // Keep credential flags in sync when matterjs-server fires server_info_updated
    useEffect(() => {
        if (!adapterInfo) return;
        setEnvFlags(prev => ({
            ...prev,
            wifi_credentials_set:   adapterInfo.wifi_credentials_set   ?? prev.wifi_credentials_set,
            thread_credentials_set: adapterInfo.thread_credentials_set ?? prev.thread_credentials_set,
            wifi_ssid:              adapterInfo.wifi_ssid               ?? prev.wifi_ssid,
        }));
    }, [adapterInfo]);

    // ---- Dirty check + unsaved-changes guard --------------------------------
    // (Above the `open` early-return: hooks must run every render.)

    const matterDirty = configRef !== null &&
        JSON.stringify(matterDraft) !== JSON.stringify({ matterServerUrl: configRef.matterServerUrl ?? '' });

    // Adapter enable toggle vs saved value (absent block = enabled).
    const enabledDirty = configRef !== null && enabledDraft !== (configRef.matter?.enabled !== false);

    // Whether Matter is enabled as SAVED — commissioning cards only make sense
    // when it is. Toggling the draft doesn't take effect until save + restart.
    const savedMatterEnabled = configRef === null || configRef.matter?.enabled !== false;

    // Half-typed Thread dataset / WiFi credentials count as dirty too — they
    // have their own Save buttons, but typed text is still losable.
    const anyDirty = matterDirty || enabledDirty
        || (threadEditing && threadDraft.trim().length > 0)
        || (wifiEditing && (wifiDraft.ssid.trim().length > 0 || wifiDraft.password.length > 0));
    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = anyDirty; }, [anyDirty]);

    const [discardOpen, setDiscardOpen] = useState(false);

    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.
    const pendingNavRef = useRef(null);

    // While this is the ACTIVE (top) page, register a nav guard so the back arrow
    // / browser-back / Home logo / hamburger prompt before discarding unsaved
    // edits.
    useEffect(() => {
        if (!open || !active || !navGuardRef) return;
        navGuardRef.current = (proceed) => {
            if (!isDirtyRef.current) return true;
            pendingNavRef.current = proceed ?? null;
            setDiscardOpen(true);
            return false;
        };
        const onBeforeUnload = (e) => { if (isDirtyRef.current) { e.preventDefault(); e.returnValue = ''; } };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => { navGuardRef.current = null; window.removeEventListener('beforeunload', onBeforeUnload); };
    }, [open, active, navGuardRef]);

    function confirmDiscard() {
        setDiscardOpen(false);
        if (navGuardRef) navGuardRef.current = null;
        const proceed = pendingNavRef.current;
        pendingNavRef.current = null;
        if (proceed) proceed(); else onClose();
    }

    if (!open) return null;

    // ---- Save handlers ------------------------------------------------------

    async function saveMatter() {
        setMatterSaving(true); setMatterError('');
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { matterServerUrl: matterDraft.matterServerUrl } });
            setConfigRef(prev => ({ ...prev, matterServerUrl: matterDraft.matterServerUrl }));
            setMatterRestarting(true);
        } catch (e) { setMatterError(e.message || t('common.save_failed')); }
        finally { setMatterSaving(false); }
    }

    async function saveEnabled() {
        setMatterSaving(true); setMatterError('');
        try {
            // matter is a RESTART_KEY — the server restarts to (re)build or drop
            // the adapter. Deep-merge preserves any other matter.* keys (e.g. url).
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { matter: { enabled: enabledDraft } } });
            setConfigRef(prev => ({ ...prev, matter: { ...(prev?.matter ?? {}), enabled: enabledDraft } }));
            setMatterRestarting(true);
        } catch (e) { setMatterError(e.message || t('common.save_failed')); }
        finally { setMatterSaving(false); }
    }

    async function saveWifi() {
        if (!wifiDraft.ssid.trim() || !wifiDraft.password.trim()) return;
        setWifiSaving(true); setWifiError('');
        try {
            await send(COMMANDS.MATTER_SET_WIFI, { ssid: wifiDraft.ssid.trim(), password: wifiDraft.password });
            setWifiEditing(false);
            setWifiDraft({ ssid: '', password: '' });
        } catch (e) { setWifiError(e.message || t('common.save_failed')); }
        finally { setWifiSaving(false); }
    }

    async function fetchThreadDataset() {
        setThreadFetching(true); setThreadError(''); setThreadPermErr(false);
        try {
            const result = await send(COMMANDS.SYSTEM_OTBR_DATASET_GET);
            setThreadDraft(result.dataset);
            setThreadEditing(true);
        } catch (e) {
            if (e.message === 'PERMISSION_DENIED' || e.code === 'PERMISSION_DENIED') {
                setThreadPermErr(true);
            } else {
                setThreadError(e.message || t('matter.dataset_failed'));
            }
        } finally {
            setThreadFetching(false);
        }
    }

    async function saveThread() {
        if (!threadDraft.trim()) return;
        setThreadSaving(true); setThreadError('');
        try {
            await send(COMMANDS.MATTER_SET_THREAD, { dataset: threadDraft.trim() });
            setEnvFlags(prev => ({ ...prev, thread_credentials_set: true }));
            setThreadEditing(false);
            setThreadDraft('');
        } catch (e) { setThreadError(e.message || t('common.save_failed')); }
        finally { setThreadSaving(false); }
    }

    // ---- Render -------------------------------------------------------------

    return (
        <div className="drawer-container--fullscreen">
            <Header title={t('matter.title')} onClose={onClose} />

            <ConnectionNotice status={connStatus} />

            <main className="card-grid">

                {loading && (
                    <div className="card" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)' }}>
                        {t('common.loading')}
                    </div>
                )}

                {loadError && (
                    <div className="card" style={{ color: 'var(--danger)', fontSize: 'var(--font-size-md)' }}>
                        {loadError}
                    </div>
                )}

                {!loading && !loadError && (
                <>

                {/* ── Adapter (enable) ─────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center' }}>
                        {t('matter.enable_section')} {enabledDirty && <RestartBadge />}
                    </div>

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('matter.enable_label')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={enabledDraft}
                                onChange={e => setEnabledDraft(e.target.checked)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                        {t('matter.enable_hint')}
                    </div>

                    {enabledDirty && (
                        <div style={{ padding: '0 var(--space-16) var(--space-12)' }}>
                            <SaveRow dirty={enabledDirty} saving={matterSaving} onSave={saveEnabled} restarting={matterRestarting} />
                        </div>
                    )}
                </div>

                {!savedMatterEnabled && (
                    <div className="card" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', padding: 'var(--space-12) var(--space-16)', whiteSpace: 'normal' }}>
                        {t('matter.disabled_notice')}
                    </div>
                )}

                {savedMatterEnabled && (<>

                {/* ── Matter Server ────────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center' }}>
                        {t('matter.server_section')} {matterDirty && <RestartBadge />}
                    </div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('matter.server_url')}</span>
                        <input
                            type="text"
                            value={matterDraft.matterServerUrl ?? ''}
                            onChange={e => setMatterDraft(prev => ({ ...prev, matterServerUrl: e.target.value }))}
                        />
                        <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                            {t('matter.server_url_hint')}
                        </span>
                    </div>

                    {(matterVersions.server || matterVersions.lib) && (
                        <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-4)' }}>
                            <span className="dim font-sm">{t('matter.versions')}</span>
                            {matterVersions.server && (
                                <span style={{ fontSize: 'var(--font-size-md)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 'var(--space-8)', flexWrap: 'wrap' }}>
                                    <span>matterjs-server &nbsp;<strong>{matterVersions.server}</strong></span>
                                    {matterVersions.updateAvailable && matterVersions.recommended && (
                                        <MiddlewareDriftBadge version={matterVersions.recommended} />
                                    )}
                                </span>
                            )}
                            {matterVersions.lib && (
                                <span style={{ fontSize: 'var(--font-size-md)', color: 'var(--text-muted)' }}>
                                    matter.js &nbsp;<strong>{matterVersions.lib}</strong>
                                </span>
                            )}
                        </div>
                    )}

                    <div style={{ padding: '0 var(--space-16) var(--space-12)' }}>
                        <SectionError msg={matterError} />
                        <SaveRow dirty={matterDirty} saving={matterSaving} onSave={saveMatter} restarting={matterRestarting} />
                    </div>
                </div>

                {/* ── Wi-Fi Credentials ───────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title">{t('matter.wifi_section')}</div>

                    {!wifiEditing ? (
                        <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                            <span className="dim font-sm">{t('matter.credentials')}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-10)' }}>
                                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', flex: 1, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                                    {envFlags.wifi_credentials_set ? (<>
                                        {envFlags.wifi_ssid && <span>SSID: <strong>{envFlags.wifi_ssid}</strong></span>}
                                        <span>PWD: ●●●●●●●●</span>
                                    </>) : t('matter.not_set')}
                                </span>
                                <button
                                    className="btn btn-secondary"
                                    style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                                    onClick={() => { setWifiDraft({ ssid: '', password: '' }); setWifiError(''); setWifiEditing(true); }}
                                >
                                    {envFlags.wifi_credentials_set ? t('matter.change') : t('matter.set')}
                                </button>
                            </div>
                            <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                                {t('matter.wifi_hint')}
                            </span>
                        </div>
                    ) : (
                        <div style={{ padding: '0 var(--space-16) var(--space-12)', display: 'flex', flexDirection: 'column', gap: 'var(--space-10)' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                                <span className="dim font-sm">{t('matter.ssid_label')}</span>
                                <input
                                    type="text"
                                    value={wifiDraft.ssid}
                                    onChange={e => setWifiDraft(prev => ({ ...prev, ssid: e.target.value }))}
                                    autoFocus
                                />
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                                <span className="dim font-sm">{t('login.password_placeholder')}</span>
                                <PasswordInput
                                    value={wifiDraft.password}
                                    onChange={e => setWifiDraft(prev => ({ ...prev, password: e.target.value }))}
                                    onKeyDown={e => { if (e.key === 'Enter' && wifiDraft.ssid && wifiDraft.password) saveWifi(); }}
                                />
                            </div>
                            <div style={{ display: 'flex', gap: 'var(--space-8)' }}>
                                <button
                                    className="btn btn-primary"
                                    style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                                    onClick={saveWifi}
                                    disabled={wifiSaving || !wifiDraft.ssid.trim() || !wifiDraft.password.trim()}
                                >
                                    {wifiSaving ? '…' : t('common.save')}
                                </button>
                                <button
                                    className="btn btn-secondary"
                                    style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                                    onClick={() => { setWifiEditing(false); setWifiDraft({ ssid: '', password: '' }); setWifiError(''); }}
                                    disabled={wifiSaving}
                                >
                                    {t('common.cancel')}
                                </button>
                            </div>
                            <SectionError msg={wifiError} />
                        </div>
                    )}
                </div>

                {/* ── Thread Network ───────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title">{t('matter.thread_section')}</div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-8)' }}>
                        <span className="dim font-sm">{t('matter.dataset_label')}</span>

                        {!threadEditing ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', width: '100%' }}>
                                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)' }}>
                                    {envFlags.thread_credentials_set ? t('matter.set_masked') : t('matter.not_set')}
                                </span>
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-8)' }}>
                                    <button
                                        className="btn btn-primary"
                                        style={{ alignSelf: 'flex-start', padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                                        onClick={fetchThreadDataset}
                                        disabled={threadFetching}
                                    >
                                        {threadFetching ? '…' : t('matter.fetch_br')}
                                    </button>
                                    <button
                                        className="btn btn-secondary"
                                        style={{ alignSelf: 'flex-start', padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                                        onClick={() => { setThreadDraft(''); setThreadError(''); setThreadPermErr(false); setThreadEditing(true); }}
                                    >
                                        {envFlags.thread_credentials_set ? t('matter.change_manually') : t('matter.enter_manually')}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', width: '100%' }}>
                                <input
                                    type="text"
                                    placeholder={t('matter.dataset_placeholder')}
                                    value={threadDraft}
                                    onChange={e => setThreadDraft(e.target.value)}
                                    autoFocus
                                    style={{ fontFamily: 'monospace', fontSize: 'var(--font-size-md)' }}
                                />
                                <div style={{ display: 'flex', gap: 'var(--space-8)' }}>
                                    <button
                                        className="btn btn-primary"
                                        style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                                        onClick={saveThread}
                                        disabled={threadSaving || !threadDraft.trim()}
                                    >
                                        {threadSaving ? '…' : t('common.save')}
                                    </button>
                                    <button
                                        className="btn btn-secondary"
                                        style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                                        onClick={() => { setThreadEditing(false); setThreadDraft(''); setThreadError(''); setThreadPermErr(false); }}
                                        disabled={threadSaving}
                                    >
                                        {t('common.cancel')}
                                    </button>
                                </div>
                                <SectionError msg={threadError} />
                            </div>
                        )}

                        {threadPermErr && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', width: '100%',
                                background: 'var(--bg)', border: '1px solid var(--border)',
                                borderRadius: 'var(--radius-md)', padding: 'var(--space-10) var(--space-12)', fontSize: 'var(--font-size-md)' }}>
                                <span style={{ color: 'var(--danger)' }}>
                                    {t('matter.perm_denied')}
                                </span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                                    <code style={{ flex: 1, fontFamily: 'monospace', fontSize: 'var(--font-size-md)',
                                        color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                                        {otbrSudoCmd}
                                    </code>
                                    <button
                                        className="btn btn-secondary"
                                        style={{ padding: 'var(--space-2) var(--space-10)', fontSize: 'var(--font-size-md)', flexShrink: 0 }}
                                        onClick={() => navigator.clipboard.writeText(otbrSudoCmd)}
                                    >
                                        {t('common.copy')}
                                    </button>
                                </div>
                            </div>
                        )}

                        <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                            {t('matter.thread_hint')}
                        </span>
                    </div>
                </div>

                </>)}

                </>
                )}

            </main>

            {/* Discard unsaved changes */}
            <ModalConfirm
                open={discardOpen}
                title={t('common.discard_title')}
                body={t('serverconfig.discard_body')}
                confirmLabel={t('common.discard')}
                danger={true}
                onConfirm={confirmDiscard}
                onCancel={() => { pendingNavRef.current = null; setDiscardOpen(false); }}
            />
        </div>
    );
}
