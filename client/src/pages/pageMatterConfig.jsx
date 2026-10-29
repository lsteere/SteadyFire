// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageMatterConfig.jsx
// ============================================================================
// Matter protocol adapter configuration — server URL, commissioning credentials
// (Thread dataset, Wi-Fi).
//
// Reached from the System Settings page via the Protocol Adapters card.
//
// Props:
//   open        — whether the page is visible
//   send        — WebSocket send function
//   onClose     — called when the page is dismissed
//   adapterInfo — live adapter status from ADAPTER_INFO_UPDATED events
//   focus       — deep-link section to scroll to on open (e.g. 'thread')
//   showToast   — App toast ("Saved", or why a Save was refused)
//
// An editor with one header Save (design/Save_Rules_Design.md §4.2): the
// adapter switch, the server URL and the Wi-Fi / Thread credentials are all
// kept by it. Fetching the Thread dataset only reads, so it is an action.

import { useState, useEffect } from 'react';
import { COMMANDS }            from '../../../shared/Shared.js';
import { useFocusTarget }      from '../hooks/useFocusTarget.js';
import Header                  from '../parts/header.jsx';
import { RestartBadge, SectionError, CommandFixBox, sudoersSetupCmd } from '../parts/configComponents.jsx';
import SaveButton              from '../parts/buttonSave.jsx';
import PasswordInput           from '../parts/inputPassword.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useConfigSave }   from '../hooks/useConfigSave.jsx';
import { useProtocolSwitchOff } from '../hooks/useProtocolSwitchOff.jsx';
import { patchRestarts }   from '../../../shared/ConfigRestart.js';
import { useT }                from '../context/I18nContext.jsx';

// ---- Helpers ----------------------------------------------------------------

// Passive drift note — matterjs-server is pegged to the release and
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

// ---- Main component ---------------------------------------------------------

export default function MatterConfigPage({ open, send, onClose, adapterInfo, focus = null, navGuardRef, active, showToast, onNavigateToCid }) {
    const { t } = useT();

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
    // Switching off forgets every Matter device; this is the answer to
    // "unpair them too?", given when the switch was turned off.
    const [unpairDraft,      setUnpairDraft]      = useState(false);

    // Matter Server URL
    const [matterDraft,      setMatterDraft]      = useState({});
    const [matterVersions,   setMatterVersions]   = useState({ server: null, recommended: null, updateAvailable: false, serverLatest: null, lib: null });
    const [osUser,           setOsUser]           = useState(null);
    const [sudoersRule,      setSudoersRule]      = useState(null);  // server-composed NOPASSWD line

    // Thread Network
    const [threadError,    setThreadError]    = useState('');   // the fetch's — an action
    const [threadDraft,    setThreadDraft]    = useState('');
    const [threadEditing,  setThreadEditing]  = useState(false);
    const [threadFetching, setThreadFetching] = useState(false);
    const [threadPermErr,  setThreadPermErr]  = useState(false);

    // Deep-link landing for the Thread subsystem icon. Armed only once the page
    // body exists, since the target card renders behind the loading gate.
    const threadReady = !loading && !loadError && focus === 'thread';
    const [threadRef, threadFocus] = useFocusTarget(threadReady ? 'thread' : null);

    // Wi-Fi Credentials
    const [wifiDraft,   setWifiDraft]   = useState({ ssid: '', password: '' });
    const [wifiEditing, setWifiEditing] = useState(false);

    // Load config each time the page opens
    useEffect(() => {
        if (!open) return;

        setLoading(true);
        setLoadError(null);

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
                setSudoersRule(result.sudoers_rule ?? null);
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

    // Credentials being typed are part of the draft, kept by the header Save.
    const wifiTyped   = wifiEditing && (wifiDraft.ssid.trim().length > 0 || wifiDraft.password.length > 0);
    const threadTyped = threadEditing && threadDraft.trim().length > 0;
    const anyDirty = matterDirty || enabledDirty || wifiTyped || threadTyped;

    // Each card's part of the one system.config.set patch.
    const enabledPatch = () => ({ matter: { enabled: enabledDraft } });
    const urlPatch     = () => ({ matterServerUrl: matterDraft.matterServerUrl });

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal, saved } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty: anyDirty, onClose,
        showToast,
        bodyKey: 'serverconfig.discard_body',
    });
    const { save, saving, restartModal } = useConfigSave({ saved, showToast });
    const switchOff = useProtocolSwitchOff({ send, showToast, onNavigateToCid });

    if (!open) return null;

    // ---- Save -------------------------------------------------------------
    // The credentials first: matterjs-server keeps them, and neither restarts
    // anything. The config patch last, because a switch or URL change restarts
    // the server — after every other write has landed.
    function saveAll() {
        if (wifiTyped && !(wifiDraft.ssid.trim() && wifiDraft.password.trim())) {
            showToast?.(t('matter.wifi_incomplete'));
            return;
        }
        const patch = { ...(enabledDirty ? enabledPatch() : {}), ...(matterDirty ? urlPatch() : {}) };
        const restarts = patchRestarts(patch, null);
        // `unpair` rides with the patch: switching Matter off forgets its
        // devices in the same save, and can tell each one to drop this hub.
        const write = async () => {
            if (wifiTyped) {
                await send(COMMANDS.MATTER_SET_WIFI, { ssid: wifiDraft.ssid.trim(), password: wifiDraft.password });
                setWifiEditing(false);
                setWifiDraft({ ssid: '', password: '' });
            }
            if (threadTyped) {
                await send(COMMANDS.MATTER_SET_THREAD, { dataset: threadDraft.trim() });
                setEnvFlags(prev => ({ ...prev, thread_credentials_set: true }));
                setThreadEditing(false);
                setThreadDraft('');
            }
            if (Object.keys(patch).length > 0) {
                await send(COMMANDS.SYSTEM_CONFIG_SET, { patch, unpair: unpairDraft });
                setConfigRef(prev => ({ ...prev, ...patch, matter: { ...(prev?.matter ?? {}), ...(patch.matter ?? {}) } }));
            }
        };
        save({ restarts, write });
    }

    // Turning Matter OFF is asked about the moment the switch is touched —
    // what stands in the way, and unpair or keep paired — and the switch
    // moves only once that is answered (useProtocolSwitchOff). Turning it
    // back on, or off when it is not on as saved, has nothing to ask.
    function toggleEnabled(on) {
        if (switchOff.checking) return;
        if (on || !savedMatterEnabled) {
            setEnabledDraft(on);
            setUnpairDraft(false);
            return;
        }
        switchOff.begin('Matter', {
            mode: 'switch_off',
            onProceed: unpair => { setEnabledDraft(false); setUnpairDraft(unpair); },
        });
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


    // ---- Render -------------------------------------------------------------

    return (
        <div className="drawer-container--fullscreen">
            <Header title={t('matter.title')} onClose={onClose}
                actions={<SaveButton onSave={saveAll} ready={anyDirty} saving={saving} />} />

            <main className="card-grid">

                {loading && (
                    <div className="card font-md dim">
                        {t('common.loading')}
                    </div>
                )}

                {loadError && (
                    <div className="card font-md text-danger">
                        {loadError}
                    </div>
                )}

                {!loading && !loadError && (
                <>

                {/* ── Adapter (enable) ─────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center' }}>
                        {t('matter.enable_section')} {enabledDirty && patchRestarts(enabledPatch(), null) && <RestartBadge />}
                    </div>

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('matter.enable_label')}</span>
                        <span className={`toggle-switch${switchOff.checking ? ' checking' : ''}`}>
                            <input
                                type="checkbox"
                                checked={enabledDraft}
                                onChange={e => toggleEnabled(e.target.checked)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    <div className="drawer-item font-md dim">
                        {t('matter.enable_hint')}
                    </div>

                </div>

                {!savedMatterEnabled && (
                    <div className="card font-md dim py-md px-lg">
                        {t('matter.disabled_notice')}
                    </div>
                )}

                {savedMatterEnabled && (<>

                {/* ── Matter Server ────────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center' }}>
                        {t('matter.server_section')} {matterDirty && patchRestarts(urlPatch(), null) && <RestartBadge />}
                    </div>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('matter.server_url')}</span>
                        <input
                            type="text"
                            value={matterDraft.matterServerUrl ?? ''}
                            onChange={e => setMatterDraft(prev => ({ ...prev, matterServerUrl: e.target.value }))}
                        />
                        <span className="font-md dim">
                            {t('matter.server_url_hint')}
                        </span>
                    </div>

                    {(matterVersions.server || matterVersions.lib) && (
                        <div className="drawer-item drawer-item--stack">
                            <span className="dim font-sm">{t('matter.versions')}</span>
                            {matterVersions.server && (
                                <span className="font-md row wrap dim">
                                    <span>matterjs-server &nbsp;<strong>{matterVersions.server}</strong></span>
                                    {matterVersions.updateAvailable && matterVersions.recommended && (
                                        <MiddlewareDriftBadge version={matterVersions.recommended} />
                                    )}
                                </span>
                            )}
                            {matterVersions.lib && (
                                <span className="font-md dim">
                                    matter.js &nbsp;<strong>{matterVersions.lib}</strong>
                                </span>
                            )}
                        </div>
                    )}
                </div>

                {/* ── Wi-Fi Credentials ───────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title">{t('matter.wifi_section')}</div>

                    {!wifiEditing ? (
                        <div className="drawer-item drawer-item--stack">
                            <span className="dim font-sm">{t('matter.credentials')}</span>
                            <div className="row gap-md">
                                <span className="font-md col gap-xs flex-1 dim">
                                    {envFlags.wifi_credentials_set ? (<>
                                        {envFlags.wifi_ssid && <span>{t('matter.ssid_prefix')} <strong>{envFlags.wifi_ssid}</strong></span>}
                                        <span>{t('matter.password_masked')}</span>
                                    </>) : t('matter.not_set')}
                                </span>
                                <button
                                    className="btn btn-secondary font-md py-xs px-md"
                                    onClick={() => { setWifiDraft({ ssid: '', password: '' }); setWifiEditing(true); }}
                                >
                                    {envFlags.wifi_credentials_set ? t('matter.change') : t('matter.set')}
                                </button>
                            </div>
                            <span className="font-md dim">
                                {t('matter.wifi_hint')}
                            </span>
                        </div>
                    ) : (
                        <div className="col gap-md pt-0 px-lg pb-md">
                            <div className="col gap-sm">
                                <span className="dim font-sm">{t('matter.ssid_label')}</span>
                                <input
                                    type="text"
                                    value={wifiDraft.ssid}
                                    onChange={e => setWifiDraft(prev => ({ ...prev, ssid: e.target.value }))}
                                    autoFocus
                                />
                            </div>
                            <div className="col gap-sm">
                                <span className="dim font-sm">{t('login.password_placeholder')}</span>
                                <PasswordInput
                                    value={wifiDraft.password}
                                    onChange={e => setWifiDraft(prev => ({ ...prev, password: e.target.value }))}
                                />
                            </div>
                            <div className="row">
                                <button
                                    className="btn btn-secondary font-md py-xs px-md"
                                    onClick={() => { setWifiEditing(false); setWifiDraft({ ssid: '', password: '' }); }}
                                    disabled={saving}
                                >
                                    {t('common.cancel')}
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                {/* ── Thread Network ───────────────────────────────────────── */}
                <div ref={threadRef} className={threadFocus ? `card ${threadFocus}` : 'card'}>
                    <div className="drawer-section-title">{t('matter.thread_section')}</div>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('matter.dataset_label')}</span>

                        {!threadEditing ? (
                            <div className="col gap-sm w-full">
                                <span className="font-md dim">
                                    {envFlags.thread_credentials_set ? t('matter.set_masked') : t('matter.not_set')}
                                </span>
                                <div className="col items-start">
                                    <button
                                        className="btn btn-primary"
                                        style={{ alignSelf: 'flex-start', padding: 'var(--space-xs) var(--space-md)', fontSize: 'var(--font-size-md)' }}
                                        onClick={fetchThreadDataset}
                                        disabled={threadFetching}
                                    >
                                        {threadFetching ? '…' : t('matter.fetch_br')}
                                    </button>
                                    <button
                                        className="btn btn-secondary"
                                        style={{ alignSelf: 'flex-start', padding: 'var(--space-xs) var(--space-md)', fontSize: 'var(--font-size-md)' }}
                                        onClick={() => { setThreadDraft(''); setThreadError(''); setThreadPermErr(false); setThreadEditing(true); }}
                                    >
                                        {envFlags.thread_credentials_set ? t('matter.change_manually') : t('matter.enter_manually')}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div className="col gap-sm w-full">
                                <input
                                    type="text"
                                    placeholder={t('matter.dataset_placeholder')}
                                    value={threadDraft}
                                    onChange={e => setThreadDraft(e.target.value)}
                                    autoFocus
                                    className="mono"
                                    style={{ fontSize: 'var(--font-size-md)' }}
                                />
                                <div className="row">
                                    <button
                                        className="btn btn-secondary font-md py-xs px-md"
                                        onClick={() => { setThreadEditing(false); setThreadDraft(''); setThreadError(''); setThreadPermErr(false); }}
                                        disabled={saving}
                                    >
                                        {t('common.cancel')}
                                    </button>
                                </div>
                                <SectionError msg={threadError} />
                            </div>
                        )}

                        {threadPermErr && (
                            <div className="w-full">
                                <CommandFixBox
                                    msg={t('matter.perm_denied')}
                                    commands={[sudoersSetupCmd(sudoersRule, osUser)]}
                                />
                            </div>
                        )}

                        <span className="font-md dim">
                            {t('matter.thread_hint')}
                        </span>
                    </div>
                </div>

                </>)}

                </>
                )}

            </main>

            {restartModal}
            {switchOff.ui}
            {/* Discard unsaved changes */}
            {dirtyModal}
        </div>
    );
}
