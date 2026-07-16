// ============================================================================
// pageMatterConfig.jsx
// ============================================================================
// Matter protocol adapter configuration — server URL, commissioning credentials
// (Thread dataset, Wi-Fi), and Bluetooth adapter selection.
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
        <span style={{
            fontSize: '0.75rem', fontWeight: 600,
            color: '#b45309', background: '#fef3c7',
            border: '1px solid #fcd34d',
            borderRadius: 4, padding: '1px 6px', marginLeft: 8,
        }}>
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
        <span style={{
            fontSize: '0.75rem', fontWeight: 600,
            color: '#b45309', background: '#fef3c7',
            border: '1px solid #fcd34d',
            borderRadius: 4, padding: '1px 6px',
        }}>
            {t('matter.middleware_drift', { version })}
        </span>
    );
}

function SectionError({ msg }) {
    if (!msg) return null;
    return (
        <div style={{ color: 'var(--danger)', fontSize: '0.85rem', padding: '4px 0' }}>
            {msg}
        </div>
    );
}

function SaveRow({ dirty, saving, onSave, restarting }) {
    const { t } = useT();
    if (!dirty && !restarting) return null;
    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 4 }}>
            {dirty && (
                <button
                    className="btn btn-primary"
                    style={{ padding: '5px 18px', fontSize: '0.875rem' }}
                    onClick={onSave}
                    disabled={saving}
                >
                    {saving ? t('common.saving') : t('common.save')}
                </button>
            )}
            {restarting && (
                <span style={{ color: '#b45309', fontSize: '0.875rem' }}>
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
        bluetooth_enabled:      false,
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
    const restartSudoCmd = `echo "${osUserForCmd} ALL=(ALL) NOPASSWD: /usr/bin/systemctl restart matterjs-server" | sudo tee /etc/sudoers.d/matterjs-restart`;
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

    // Bluetooth
    const [btAdapters, setBtAdapters] = useState(null); // null = not loaded yet
    const [btAdapter,  setBtAdapter]  = useState(0);   // selected index
    const [btSaving,   setBtSaving]   = useState(false);
    const [btError,    setBtError]    = useState('');
    const [btSetupErr, setBtSetupErr] = useState(null); // { envFile, service } | null
    const [btPermErr,  setBtPermErr]  = useState(false);

    // Load config each time the page opens
    useEffect(() => {
        if (!open) return;

        setLoading(true);
        setLoadError(null);
        setMatterRestarting(false);
        setBtAdapters(null); setBtError(''); setBtSetupErr(null); setBtPermErr(false);
        send(COMMANDS.SYSTEM_BT_INFO_GET)
            .then(r => setBtAdapters(r.adapters || []))
            .catch(() => setBtAdapters([]));

        send(COMMANDS.SYSTEM_CONFIG_GET)
            .then(result => {
                const c = result.config;
                setConfigRef(JSON.parse(JSON.stringify(c)));
                setEnvFlags({
                    thread_credentials_set: result.thread_credentials_set ?? false,
                    wifi_credentials_set:   result.wifi_credentials_set   ?? false,
                    bluetooth_enabled:      result.bluetooth_enabled       ?? false,
                    wifi_ssid:              result.wifi_ssid               ?? null,
                });
                setBtAdapter(c.bluetooth_adapter ?? 0);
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
            bluetooth_enabled:      adapterInfo.bluetooth_enabled       ?? prev.bluetooth_enabled,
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

    async function saveBtAdapter() {
        setBtSaving(true); setBtError(''); setBtSetupErr(null); setBtPermErr(false);
        try {
            await send(COMMANDS.MATTER_SET_BT_ADAPTER, { adapter: btAdapter });
            setConfigRef(prev => ({ ...prev, bluetooth_adapter: btAdapter }));
        } catch (e) {
            if (e.message === 'SETUP_REQUIRED') {
                setBtSetupErr({ envFile: e.envFile, service: e.service });
            } else if (e.message === 'PERMISSION_DENIED') {
                setBtPermErr(true);
            } else {
                setBtError(e.message || t('matter.adapter_failed'));
            }
        } finally {
            setBtSaving(false);
        }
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
                    <div className="card" style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                        {t('common.loading')}
                    </div>
                )}

                {loadError && (
                    <div className="card" style={{ color: 'var(--danger)', fontSize: '0.875rem' }}>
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

                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: '0.8rem', whiteSpace: 'normal' }}>
                        {t('matter.enable_hint')}
                    </div>

                    {enabledDirty && (
                        <div style={{ padding: '0 1rem 0.75rem' }}>
                            <SaveRow dirty={enabledDirty} saving={matterSaving} onSave={saveEnabled} restarting={matterRestarting} />
                        </div>
                    )}
                </div>

                {!savedMatterEnabled && (
                    <div className="card" style={{ color: 'var(--text-muted)', fontSize: '0.85rem', padding: '0.75rem 1rem', whiteSpace: 'normal' }}>
                        {t('matter.disabled_notice')}
                    </div>
                )}

                {savedMatterEnabled && (<>

                {/* ── Matter Server ────────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center' }}>
                        {t('matter.server_section')} {matterDirty && <RestartBadge />}
                    </div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
                        <span className="dim font-sm">{t('matter.server_url')}</span>
                        <input
                            type="text"
                            value={matterDraft.matterServerUrl ?? ''}
                            onChange={e => setMatterDraft(prev => ({ ...prev, matterServerUrl: e.target.value }))}
                        />
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', whiteSpace: 'normal' }}>
                            {t('matter.server_url_hint')}
                        </span>
                    </div>

                    {(matterVersions.server || matterVersions.lib) && (
                        <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                            <span className="dim font-sm">{t('matter.versions')}</span>
                            {matterVersions.server && (
                                <span style={{ fontSize: '0.9rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <span>matterjs-server &nbsp;<strong>{matterVersions.server}</strong></span>
                                    {matterVersions.updateAvailable && matterVersions.recommended && (
                                        <MiddlewareDriftBadge version={matterVersions.recommended} />
                                    )}
                                </span>
                            )}
                            {matterVersions.lib && (
                                <span style={{ fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                                    matter.js &nbsp;<strong>{matterVersions.lib}</strong>
                                </span>
                            )}
                        </div>
                    )}

                    <div style={{ padding: '0 1rem 0.75rem' }}>
                        <SectionError msg={matterError} />
                        <SaveRow dirty={matterDirty} saving={matterSaving} onSave={saveMatter} restarting={matterRestarting} />
                    </div>
                </div>

                {/* ── Wi-Fi Credentials ───────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title">{t('matter.wifi_section')}</div>

                    {!wifiEditing ? (
                        <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
                            <span className="dim font-sm">{t('matter.credentials')}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem', flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                                    {envFlags.wifi_credentials_set ? (<>
                                        {envFlags.wifi_ssid && <span>SSID: <strong>{envFlags.wifi_ssid}</strong></span>}
                                        <span>PWD: ●●●●●●●●</span>
                                    </>) : t('matter.not_set')}
                                </span>
                                <button
                                    className="btn btn-secondary"
                                    style={{ padding: '4px 12px', fontSize: '0.85rem' }}
                                    onClick={() => { setWifiDraft({ ssid: '', password: '' }); setWifiError(''); setWifiEditing(true); }}
                                >
                                    {envFlags.wifi_credentials_set ? t('matter.change') : t('matter.set')}
                                </button>
                            </div>
                            <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', whiteSpace: 'normal' }}>
                                {t('matter.wifi_hint')}
                            </span>
                        </div>
                    ) : (
                        <div style={{ padding: '0 1rem 0.75rem', display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <span className="dim font-sm">{t('matter.ssid_label')}</span>
                                <input
                                    type="text"
                                    value={wifiDraft.ssid}
                                    onChange={e => setWifiDraft(prev => ({ ...prev, ssid: e.target.value }))}
                                    autoFocus
                                />
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <span className="dim font-sm">{t('login.password_placeholder')}</span>
                                <PasswordInput
                                    value={wifiDraft.password}
                                    onChange={e => setWifiDraft(prev => ({ ...prev, password: e.target.value }))}
                                    onKeyDown={e => { if (e.key === 'Enter' && wifiDraft.ssid && wifiDraft.password) saveWifi(); }}
                                />
                            </div>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button
                                    className="btn btn-primary"
                                    style={{ padding: '4px 12px', fontSize: '0.85rem' }}
                                    onClick={saveWifi}
                                    disabled={wifiSaving || !wifiDraft.ssid.trim() || !wifiDraft.password.trim()}
                                >
                                    {wifiSaving ? '…' : t('common.save')}
                                </button>
                                <button
                                    className="btn btn-secondary"
                                    style={{ padding: '4px 12px', fontSize: '0.85rem' }}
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

                {/* ── Bluetooth ───────────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center' }}>
                        Bluetooth
                        {(configRef !== null && btAdapter !== (configRef.bluetooth_adapter ?? 0)) && <RestartBadge />}
                    </div>

                    <div className="drawer-item drawer-item--spread">
                        <span>{t('deviceprops.status')}</span>
                        <span style={{
                            fontSize: '0.85rem', fontWeight: 600,
                            color: envFlags.bluetooth_enabled ? 'var(--success, #16a34a)' : 'var(--text-muted)',
                        }}>
                            {envFlags.bluetooth_enabled ? t('matter.enabled') : t('matter.disabled')}
                        </span>
                    </div>

                    <div className="drawer-divider" />

                    {btAdapters === null && (
                        <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{t('matter.loading_adapters')}</div>
                    )}
                    {btAdapters !== null && btAdapters.length === 0 && (
                        <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{t('matter.no_adapters')}</div>
                    )}
                    {btAdapters !== null && btAdapters.map((adapter, idx) => {
                        const isActive   = idx === (configRef?.bluetooth_adapter ?? 0);
                        const isSelected = idx === btAdapter;
                        return (
                            <div
                                key={adapter.name}
                                className="drawer-item"
                                onClick={() => { setBtAdapter(idx); setBtError(''); setBtSetupErr(null); setBtPermErr(false); }}
                                style={{
                                    flexDirection: 'column', alignItems: 'flex-start', gap: 3, cursor: 'pointer',
                                    background:  isSelected ? 'rgba(var(--primary-rgb, 99,102,241),0.08)' : 'transparent',
                                    borderLeft:  isSelected ? '3px solid var(--primary-value, #6366f1)' : '3px solid transparent',
                                    paddingLeft: '0.75rem',
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
                                    <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>{adapter.name}</span>
                                    <span style={{
                                        fontSize: '0.75rem', fontWeight: 600,
                                        color:      adapter.up ? 'var(--success, #16a34a)' : 'var(--text-muted)',
                                        background: adapter.up ? 'rgba(22,163,74,0.1)'     : 'transparent',
                                        border:     `1px solid ${adapter.up ? 'rgba(22,163,74,0.3)' : 'var(--border)'}`,
                                        borderRadius: 4, padding: '1px 6px',
                                    }}>
                                        {adapter.up ? 'UP' : 'DOWN'}
                                    </span>
                                    <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{adapter.bus}</span>
                                    {isActive && (
                                        <span style={{
                                            fontSize: '0.75rem', fontWeight: 600, marginLeft: 'auto',
                                            color: '#b45309', background: '#fef3c7',
                                            border: '1px solid #fcd34d', borderRadius: 4, padding: '1px 6px',
                                        }}>{t('matter.active')}</span>
                                    )}
                                </div>
                                <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', fontFamily: 'monospace' }}>
                                    {adapter.address}
                                </span>
                            </div>
                        );
                    })}

                    {btAdapters !== null && btAdapters.length > 0 && (
                        <div style={{ padding: '0.5rem 1rem 0.75rem', display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {configRef !== null && btAdapter !== (configRef.bluetooth_adapter ?? 0) && (
                                <button
                                    className="btn btn-primary"
                                    style={{ alignSelf: 'flex-start', padding: '5px 18px', fontSize: '0.875rem' }}
                                    onClick={saveBtAdapter}
                                    disabled={btSaving}
                                >
                                    {btSaving ? t('matter.applying') : t('matter.apply_restart')}
                                </button>
                            )}
                            {btError && <SectionError msg={btError} />}

                            {btPermErr && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6,
                                    background: 'var(--bg-subtle, #1a1a1a)', border: '1px solid var(--border)',
                                    borderRadius: 6, padding: '10px 12px', fontSize: '0.85rem' }}>
                                    <span style={{ color: 'var(--danger)' }}>{t('matter.perm_denied_restart')}</span>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <code style={{ flex: 1, fontFamily: 'monospace', fontSize: '0.8rem', color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                                            {restartSudoCmd}
                                        </code>
                                        <button
                                            className="btn btn-secondary"
                                            style={{ padding: '3px 10px', fontSize: '0.8rem', flexShrink: 0 }}
                                            onClick={() => navigator.clipboard.writeText(restartSudoCmd)}
                                        >
                                            {t('common.copy')}
                                        </button>
                                    </div>
                                </div>
                            )}

                            {btSetupErr && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 8,
                                    background: 'var(--bg-subtle, #1a1a1a)', border: '1px solid var(--border)',
                                    borderRadius: 6, padding: '10px 12px', fontSize: '0.85rem' }}>
                                    <span style={{ color: 'var(--danger)' }}>{t('matter.setup_required')}</span>
                                    {[
                                        `sudo sed -i '/^\\[Service\\]/a EnvironmentFile=-${btSetupErr.envFile}' ${btSetupErr.service}`,
                                        `sudo sed -i 's/ --bluetooth-adapter [0-9]*//' ${btSetupErr.service}`,
                                        'sudo systemctl daemon-reload',
                                        restartSudoCmd,
                                    ].map((cmd, i) => (
                                        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <code style={{ flex: 1, fontFamily: 'monospace', fontSize: '0.78rem', color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                                                {cmd}
                                            </code>
                                            <button
                                                className="btn btn-secondary"
                                                style={{ padding: '3px 10px', fontSize: '0.78rem', flexShrink: 0 }}
                                                onClick={() => navigator.clipboard.writeText(cmd)}
                                            >
                                                {t('common.copy')}
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* ── Thread Network ───────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title">{t('matter.thread_section')}</div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
                        <span className="dim font-sm">{t('matter.dataset_label')}</span>

                        {!threadEditing ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
                                <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                                    {envFlags.thread_credentials_set ? t('matter.set_masked') : t('matter.not_set')}
                                </span>
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
                                    <button
                                        className="btn btn-primary"
                                        style={{ alignSelf: 'flex-start', padding: '4px 12px', fontSize: '0.85rem' }}
                                        onClick={fetchThreadDataset}
                                        disabled={threadFetching}
                                    >
                                        {threadFetching ? '…' : t('matter.fetch_br')}
                                    </button>
                                    <button
                                        className="btn btn-secondary"
                                        style={{ alignSelf: 'flex-start', padding: '4px 12px', fontSize: '0.85rem' }}
                                        onClick={() => { setThreadDraft(''); setThreadError(''); setThreadPermErr(false); setThreadEditing(true); }}
                                    >
                                        {envFlags.thread_credentials_set ? t('matter.change_manually') : t('matter.enter_manually')}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
                                <input
                                    type="text"
                                    placeholder={t('matter.dataset_placeholder')}
                                    value={threadDraft}
                                    onChange={e => setThreadDraft(e.target.value)}
                                    autoFocus
                                    style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}
                                />
                                <div style={{ display: 'flex', gap: 8 }}>
                                    <button
                                        className="btn btn-primary"
                                        style={{ padding: '4px 12px', fontSize: '0.85rem' }}
                                        onClick={saveThread}
                                        disabled={threadSaving || !threadDraft.trim()}
                                    >
                                        {threadSaving ? '…' : t('common.save')}
                                    </button>
                                    <button
                                        className="btn btn-secondary"
                                        style={{ padding: '4px 12px', fontSize: '0.85rem' }}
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
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%',
                                background: 'var(--bg-subtle, #1a1a1a)', border: '1px solid var(--border)',
                                borderRadius: 6, padding: '10px 12px', fontSize: '0.85rem' }}>
                                <span style={{ color: 'var(--danger)' }}>
                                    {t('matter.perm_denied')}
                                </span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <code style={{ flex: 1, fontFamily: 'monospace', fontSize: '0.8rem',
                                        color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                                        {otbrSudoCmd}
                                    </code>
                                    <button
                                        className="btn btn-secondary"
                                        style={{ padding: '3px 10px', fontSize: '0.8rem', flexShrink: 0 }}
                                        onClick={() => navigator.clipboard.writeText(otbrSudoCmd)}
                                    >
                                        {t('common.copy')}
                                    </button>
                                </div>
                            </div>
                        )}

                        <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', whiteSpace: 'normal' }}>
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
