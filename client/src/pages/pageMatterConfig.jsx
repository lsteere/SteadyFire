// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageMatterConfig.jsx
// ============================================================================
// Matter protocol adapter configuration — server URL, Wi-Fi commissioning
// credentials, and which Thread network this server uses (cardThreadNetwork).
//
// Reached from the System Settings page via the Protocol Adapters card.
//
// Props:
//   open        — whether the page is visible
//   send        — WebSocket send function
//   onClose     — called when the page is dismissed
//   focus       — deep-link section to scroll to on open (e.g. 'thread')
//   showToast   — App toast ("Saved", or why a Save was refused)
//
// An editor with one header Save (design/Save_Rules_Design.md §4.2): the
// adapter switch, the server URL and the Wi-Fi credentials are all kept by it.
// The Thread card holds no draft — choosing a network and moving a device are
// actions (rule 6), each confirmed where it is pressed.

import { useState, useEffect } from 'react';
import { COMMANDS }            from '../../../shared/Shared.js';
import { useFocusTarget }      from '../hooks/useFocusTarget.js';
import Header                  from '../parts/header.jsx';
import { RestartBadge } from '../parts/configComponents.jsx';
import ThreadNetworkCard       from '../cards/cardThreadNetwork.jsx';
import SaveButton              from '../parts/buttonSave.jsx';
import PasswordInput           from '../parts/inputPassword.jsx';
import WifiNetworkInput        from '../parts/inputWifiNetwork.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useConfigSave }   from '../hooks/useConfigSave.jsx';
import { useProtocolSwitchOff } from '../hooks/useProtocolSwitchOff.jsx';
import { patchRestarts }   from '../../../shared/ConfigRestart.js';
import { useT }                from '../context/I18nContext.jsx';
import { CancelIcon }          from '../utils/Icons.jsx';

// ---- Main component ---------------------------------------------------------

export default function MatterConfigPage({ open, send, connected, onClose, focus = null, navGuardRef, active, showToast, onNavigateToCid }) {
    const { t } = useT();

    const [loading,   setLoading]   = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [configRef, setConfigRef] = useState(null);
    const [envFlags,  setEnvFlags]  = useState({
        wifi_credentials_set:   false,
        wifi_ssid:              null,
    });

    // Adapter enable/disable (config.matter.enabled; absent reads ON, a fresh install writes false). RESTART_KEY.
    const [enabledDraft,     setEnabledDraft]     = useState(true);
    // Whether the server process this page is talking to runs Matter. The
    // switch restarts the server, so this, not the saved switch, says when the
    // cards below have a Matter to ask.
    const [matterRunning,    setMatterRunning]    = useState(false);
    // Switching off forgets every Matter device; this is the answer to
    // "unpair them too?", given when the switch was turned off.
    const [unpairDraft,      setUnpairDraft]      = useState(false);

    // Matter Server URL
    const [libraryVersion,   setLibraryVersion]   = useState(null);

    // Deep-link landing for the Thread subsystem icon. Armed only once the page
    // body exists, since the target card renders behind the loading gate.
    const threadReady = !loading && !loadError && focus === 'thread';
    const [threadRef, threadFocus] = useFocusTarget(threadReady ? 'thread' : null);

    // Wi-Fi Credentials
    const [wifiDraft,   setWifiDraft]   = useState({ ssid: '', password: '' });
    const [wifiEditing, setWifiEditing] = useState(false);

    // Load config when the page opens, and again whenever the connection comes
    // back: saving the switch restarts the server, and so can an update or a
    // power cut, after which what was loaded describes a process that is gone.
    // A reload keeps an unsaved switch change, so a dropped connection does not
    // undo what was being edited.
    useEffect(() => {
        if (!open || !connected) return;

        if (configRef === null) setLoading(true);
        setLoadError(null);

        send(COMMANDS.SYSTEM_CONFIG_GET)
            .then(result => {
                const c = result.config;
                setConfigRef(JSON.parse(JSON.stringify(c)));
                const Ours_ = result.protocols?.matter;
                setEnvFlags({
                    wifi_credentials_set:   Ours_?.wifi?.wifi_credentials_set ?? false,
                    wifi_ssid:              Ours_?.wifi?.wifi_ssid            ?? null,
                });
                setLibraryVersion(Ours_?.library_version ?? null);
                setMatterRunning(!!Ours_?.running);
                if (!enabledDirty) setEnabledDraft(c.matter?.enabled !== false);
                setLoading(false);
            })
            .catch(e => {
                setLoadError(e.message || t('matter.load_failed'));
                setLoading(false);
            });
    }, [open, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- Dirty check + unsaved-changes guard --------------------------------
    // (Above the `open` early-return: hooks must run every render.)

    // Adapter enable toggle vs saved value (absent block = enabled).
    const enabledDirty = configRef !== null && enabledDraft !== (configRef.matter?.enabled !== false);

    // Whether Matter is enabled as SAVED. Toggling the draft doesn't take effect
    // until save + restart; the cards wait for matterRunning as well.
    const savedMatterEnabled = configRef === null || configRef.matter?.enabled !== false;

    // Credentials being typed are part of the draft, kept by the header Save.
    const wifiTyped   = wifiEditing && (wifiDraft.ssid.trim().length > 0 || wifiDraft.password.length > 0);
    const anyDirty = enabledDirty || wifiTyped;

    // Each card's part of the one system.config.set patch.
    const enabledPatch = () => ({ matter: { enabled: enabledDraft } });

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
    // The credentials first, since they restart nothing. The config patch last,
    // because switching Matter restarts the server, after every other write has
    // landed.
    function saveAll() {
        if (wifiTyped && !(wifiDraft.ssid.trim() && wifiDraft.password.trim())) {
            showToast?.(t('matter.wifi_incomplete'));
            return;
        }
        const patch = enabledDirty ? enabledPatch() : {};
        const restarts = patchRestarts(patch, null);
        // `unpair` rides with the patch: switching Matter off forgets its
        // devices in the same save, and can tell each one to drop this hub.
        const write = async () => {
            if (wifiTyped) {
                // The reply is the adapter's report after the save, so the card
                // shows what the server now holds rather than what was typed.
                const Info = await send(COMMANDS.NETWORK_SET_WIFI, { protocol: 'Matter', ssid: wifiDraft.ssid.trim(), password: wifiDraft.password });
                setEnvFlags({
                    wifi_credentials_set:   !!Info?.wifi_credentials_set,
                    wifi_ssid:              Info?.wifi_ssid ?? null,
                });
                setWifiEditing(false);
                setWifiDraft({ ssid: '', password: '' });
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

                {savedMatterEnabled && !matterRunning && (
                    <div className="card font-md dim py-md px-lg">
                        {t('matter.not_running')}
                    </div>
                )}

                {savedMatterEnabled && matterRunning && (<>

                {/* ── Library version ─ */}
                {libraryVersion && (
                    <div className="card">
                        <div className="drawer-section-title">{t('matter.server_section')}</div>
                        <div className="drawer-item drawer-item--stack">
                            <span className="dim font-sm">{t('matter.versions')}</span>
                            <span className="font-md dim">@matter/main &nbsp;<strong>{libraryVersion}</strong></span>
                        </div>
                    </div>
                )}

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
                                <WifiNetworkInput
                                    value={wifiDraft.ssid}
                                    onChange={ssid => setWifiDraft(prev => ({ ...prev, ssid }))}
                                    send={send}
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
                                    className="btn btn-icon"
                                    title={t('common.cancel')}
                                    onClick={() => { setWifiEditing(false); setWifiDraft({ ssid: '', password: '' }); }}
                                    disabled={saving}
                                ><CancelIcon /></button>
                            </div>
                        </div>
                    )}
                </div>

                {/* ── Thread Network ───────────────────────────────────────── */}
                <ThreadNetworkCard send={send} connected={connected} protocol="Matter" showToast={showToast}
                                   cardRef={threadRef} className={threadFocus ? `card ${threadFocus}` : 'card'} />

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
