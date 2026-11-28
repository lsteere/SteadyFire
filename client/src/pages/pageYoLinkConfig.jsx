// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageYoLinkConfig.jsx
// ============================================================================
// YoLink protocol adapter configuration — enable toggle, User Access
// Credentials (UAID + Secret Key), and the cloud API / MQTT endpoints.
//
// Reached from the System Settings page via the Protocol Adapters card, mirroring
// pageMatterConfig.jsx. Every field lives under config.yolink, which is a
// restart key (shared/ConfigRestart.js) — saving any change restarts the server
// so the adapter reconnects, and the header Save asks first (useConfigSave).
//
// The Secret Key is write-only: the server redacts it from CONFIG_GET and sends
// only whether it is set (`protocols.yolink.secrets_set`), so it is shown masked and only written
// when the user enters a new value.
//
// Props:
//   open       — whether the page is visible
//   send       — WebSocket send function
//   onClose    — called when the page is dismissed
//   showToast  — App toast ("Saved")

import { useState, useEffect } from 'react';
import { COMMANDS }            from '../../../shared/Shared.js';
import Header                  from '../parts/header.jsx';
import { RestartBadge } from '../parts/configComponents.jsx';
import SaveButton              from '../parts/buttonSave.jsx';
import PasswordInput           from '../parts/inputPassword.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useConfigSave }   from '../hooks/useConfigSave.jsx';
import { useProtocolSwitchOff } from '../hooks/useProtocolSwitchOff.jsx';
import { patchRestarts }   from '../../../shared/ConfigRestart.js';
import { useT }                from '../context/I18nContext.jsx';
import { CancelIcon }          from '../utils/Icons.jsx';

// ---- Helpers (same pattern as pageMatterConfig) -----------------------------

// ---- Main component ---------------------------------------------------------

export default function YoLinkConfigPage({ open, send, onClose, navGuardRef, active, showToast, onNavigateToCid }) {
    const { t } = useT();

    const [loading,    setLoading]    = useState(true);
    const [loadError,  setLoadError]  = useState(null);
    const [configRef,  setConfigRef]  = useState(null);   // yolink block at load
    const [secretIsSet, setSecretIsSet] = useState(false);

    // Editable non-secret fields, one combined draft.
    const [draft, setDraft] = useState({
        enabled: false, uac_id: '', api_url: '', token_url: '', mqtt_url: '',
    });

    // Write-only secret: masked until the user opts to change it.
    const [secretChanging, setSecretChanging] = useState(false);
    const [secretDraft,    setSecretDraft]    = useState('');


    useEffect(() => {
        if (!open) return;
        setLoading(true);
        setLoadError(null);
        setSecretChanging(false);
        setSecretDraft('');

        send(COMMANDS.SYSTEM_CONFIG_GET)
            .then(result => {
                const y = result.config?.yolink ?? {};
                setConfigRef(JSON.parse(JSON.stringify(y)));
                setSecretIsSet(!!result.protocols?.yolink?.secrets_set?.uac_secret);
                setDraft({
                    enabled:   !!y.enabled,
                    uac_id:    y.uac_id    ?? '',
                    api_url:   y.api_url   ?? '',
                    token_url: y.token_url ?? '',
                    mqtt_url:  y.mqtt_url  ?? '',
                });
                setLoading(false);
            })
            .catch(e => {
                setLoadError(e.message || t('yolink.load_failed'));
                setLoading(false);
            });
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- Dirty check + unsaved-changes guard --------------------------------
    // (Above the `open` early-return: hooks must run every render.)

    const fieldsDirty = configRef !== null && JSON.stringify(draft) !== JSON.stringify({
        enabled:   !!configRef.enabled,
        uac_id:    configRef.uac_id    ?? '',
        api_url:   configRef.api_url   ?? '',
        token_url: configRef.token_url ?? '',
        mqtt_url:  configRef.mqtt_url  ?? '',
    });
    const secretDirty = secretChanging && secretDraft.trim().length > 0;
    const dirty = fieldsDirty || secretDirty;

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal, saved } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty: dirty, onClose,
        showToast,
        bodyKey: 'serverconfig.discard_body',
    });
    const { save, saving, restartModal } = useConfigSave({ saved, showToast });
    const switchOff = useProtocolSwitchOff({ send, showToast, onNavigateToCid });

    if (!open) return null;

    // ---- Save ---------------------------------------------------------------

    function handleSave() {
        const yolink = { ...draft };
        // Only write the secret when the user entered a new one; otherwise
        // the deep-merge on the server preserves the existing value.
        if (secretDirty) yolink.uac_secret = secretDraft.trim();
        const restarts = patchRestarts({ yolink }, null);
        const write = async () => {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { yolink } });
            setConfigRef(prev => ({ ...prev, ...draft }));
            if (secretDirty) { setSecretIsSet(true); setSecretChanging(false); setSecretDraft(''); }
        };
        save({ restarts, write });
    }

    // Turning YoLink OFF is asked about the moment the switch is touched, and
    // the switch moves only once that is answered (useProtocolSwitchOff).
    // YoLink pairs in its own account, so there is no unpair to choose.
    function toggleEnabled(on) {
        if (switchOff.checking) return;
        if (on || !configRef?.enabled) {
            set('enabled', on);
            return;
        }
        switchOff.begin('YoLink', {
            mode: 'switch_off',
            onProceed: () => set('enabled', false),
        });
    }

    const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }));

    // ---- Render -------------------------------------------------------------

    return (
        <div className="drawer-container--fullscreen">
            <Header title={t('yolink.title')} onClose={onClose}
                actions={<SaveButton onSave={handleSave} ready={dirty} saving={saving} />} />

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
                        {t('yolink.enable_section')} {dirty && <RestartBadge />}
                    </div>

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('yolink.enable_label')}</span>
                        <span className={`toggle-switch${switchOff.checking ? ' checking' : ''}`}>
                            <input
                                type="checkbox"
                                checked={draft.enabled}
                                onChange={e => toggleEnabled(e.target.checked)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    <div className="drawer-item font-md dim">
                        {t('yolink.enable_hint')}
                    </div>
                </div>

                {/* ── Account Credentials ──────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title">{t('yolink.credentials_section')}</div>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('yolink.uac_id_label')}</span>
                        <input
                            type="text"
                            value={draft.uac_id}
                            placeholder={t('yolink.uac_id_placeholder')}
                            onChange={e => set('uac_id', e.target.value)}
                            className="mono w-full"
                            style={{ fontSize: 'var(--font-size-md)' }}
                        />
                    </div>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('yolink.uac_secret_label')}</span>
                        {!secretChanging ? (
                            <div className="row gap-md w-full">
                                <span className="font-md flex-1 dim">
                                    {secretIsSet ? t('yolink.set_masked') : t('yolink.not_set')}
                                </span>
                                <button
                                    className="btn btn-secondary font-md py-xs px-md"
                                    onClick={() => { setSecretDraft(''); setSecretChanging(true); }}
                                >
                                    {secretIsSet ? t('yolink.change') : t('yolink.set')}
                                </button>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', gap: 'var(--space-sm)', width: '100%' }}>
                                <PasswordInput
                                    value={secretDraft}
                                    onChange={e => setSecretDraft(e.target.value)}
                                    placeholder={t('yolink.secret_placeholder')}
                                    autoFocus
                                    className="flex-1"
                                />
                                <button
                                    className="btn btn-icon"
                                    title={t('common.cancel')}
                                    onClick={() => { setSecretChanging(false); setSecretDraft(''); }}
                                ><CancelIcon /></button>
                            </div>
                        )}
                    </div>

                    <div className="drawer-item font-md dim">
                        {t('yolink.credentials_hint')}
                    </div>
                </div>

                {/* ── Endpoints ────────────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title">{t('yolink.endpoints_section')}</div>

                    {[
                        { key: 'api_url',   label: t('yolink.api_url')   },
                        { key: 'token_url', label: t('yolink.token_url') },
                        { key: 'mqtt_url',  label: t('yolink.mqtt_url')  },
                    ].map(({ key, label }) => (
                        <div key={key} className="drawer-item drawer-item--stack">
                            <span className="dim font-sm">{label}</span>
                            <input
                                type="text"
                                value={draft[key]}
                                onChange={e => set(key, e.target.value)}
                                className="mono w-full"
                                style={{ fontSize: 'var(--font-size-md)' }}
                            />
                        </div>
                    ))}

                    <div className="drawer-item font-md dim">
                        {t('yolink.endpoints_hint')}
                    </div>
                </div>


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
