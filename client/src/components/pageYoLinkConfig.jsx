// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageYoLinkConfig.jsx
// ============================================================================
// YoLink protocol adapter configuration — enable toggle, User Access
// Credentials (UAID + Secret Key), and the cloud API / MQTT endpoints.
//
// Reached from the Server Config page via the Protocol Adapters card, mirroring
// pageMatterConfig.jsx. Every field lives under config.yolink, which is a
// RESTART_KEY — saving any change restarts the server so the adapter reconnects.
//
// The Secret Key is write-only: the server redacts it from CONFIG_GET and sends
// only a `yolink_secret_is_set` flag, so it is shown masked and only written
// when the user enters a new value.
//
// Props:
//   open       — whether the page is visible
//   send       — WebSocket send function
//   onClose    — called when the page is dismissed
//   connStatus — connection status enum (drives the connection notice)

import { useState, useRef, useEffect } from 'react';
import { COMMANDS }            from '../../../shared/Shared.js';
import { useBodyScrollLock }   from '../hooks/useBodyScrollLock.js';
import Header                  from './_header.jsx';
import ConnectionNotice        from './_connectionNotice.jsx';
import ModalConfirm            from './_modalConfirm.jsx';
import PasswordInput           from './_passwordInput.jsx';
import { useT }                from '../context/I18nContext.jsx';

// ---- Helpers (same pattern as pageMatterConfig) -----------------------------

function RestartBadge() {
    const { t } = useT();
    return (
        <span className="badge-warning" style={{ marginLeft: 'var(--space-8)' }}>
            {t('matter.restart_required')}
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

// ---- Main component ---------------------------------------------------------

export default function YoLinkConfigPage({ open, send, onClose, connStatus, navGuardRef, active }) {
    const { t } = useT();
    useBodyScrollLock(open);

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

    const [saving,     setSaving]     = useState(false);
    const [error,      setError]      = useState('');
    const [restarting, setRestarting] = useState(false);

    useEffect(() => {
        if (!open) return;
        setLoading(true);
        setLoadError(null);
        setRestarting(false);
        setSecretChanging(false);
        setSecretDraft('');

        send(COMMANDS.SYSTEM_CONFIG_GET)
            .then(result => {
                const y = result.config?.yolink ?? {};
                setConfigRef(JSON.parse(JSON.stringify(y)));
                setSecretIsSet(!!result.yolink_secret_is_set);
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

    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = dirty; }, [dirty]);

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

    // ---- Save ---------------------------------------------------------------

    async function handleSave() {
        setSaving(true); setError('');
        try {
            const yolink = { ...draft };
            // Only write the secret when the user entered a new one; otherwise
            // the deep-merge on the server preserves the existing value.
            if (secretDirty) yolink.uac_secret = secretDraft.trim();

            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { yolink } });

            setConfigRef(prev => ({ ...prev, ...draft }));
            if (secretDirty) { setSecretIsSet(true); setSecretChanging(false); setSecretDraft(''); }
            setRestarting(true);   // yolink is a RESTART_KEY — server is restarting
        } catch (e) {
            setError(e.message || t('common.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }));

    // ---- Render -------------------------------------------------------------

    return (
        <div className="drawer-container--fullscreen">
            <Header title={t('yolink.title')} onClose={onClose} />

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
                        {t('yolink.enable_section')} {dirty && <RestartBadge />}
                    </div>

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('yolink.enable_label')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={draft.enabled}
                                onChange={e => set('enabled', e.target.checked)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                        {t('yolink.enable_hint')}
                    </div>
                </div>

                {/* ── Account Credentials ──────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title">{t('yolink.credentials_section')}</div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('yolink.uac_id_label')}</span>
                        <input
                            type="text"
                            value={draft.uac_id}
                            placeholder={t('yolink.uac_id_placeholder')}
                            onChange={e => set('uac_id', e.target.value)}
                            style={{ width: '100%', fontFamily: 'monospace', fontSize: 'var(--font-size-md)' }}
                        />
                    </div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('yolink.uac_secret_label')}</span>
                        {!secretChanging ? (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-10)', width: '100%' }}>
                                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', flex: 1 }}>
                                    {secretIsSet ? t('yolink.set_masked') : t('yolink.not_set')}
                                </span>
                                <button
                                    className="btn btn-secondary"
                                    style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                                    onClick={() => { setSecretDraft(''); setSecretChanging(true); }}
                                >
                                    {secretIsSet ? t('yolink.change') : t('yolink.set')}
                                </button>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', gap: 'var(--space-8)', width: '100%' }}>
                                <PasswordInput
                                    value={secretDraft}
                                    onChange={e => setSecretDraft(e.target.value)}
                                    placeholder={t('yolink.secret_placeholder')}
                                    autoFocus
                                    style={{ flex: 1 }}
                                />
                                <button
                                    className="btn btn-secondary"
                                    style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                                    onClick={() => { setSecretChanging(false); setSecretDraft(''); }}
                                >
                                    {t('common.cancel')}
                                </button>
                            </div>
                        )}
                    </div>

                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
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
                        <div key={key} className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                            <span className="dim font-sm">{label}</span>
                            <input
                                type="text"
                                value={draft[key]}
                                onChange={e => set(key, e.target.value)}
                                style={{ width: '100%', fontFamily: 'monospace', fontSize: 'var(--font-size-md)' }}
                            />
                        </div>
                    ))}

                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                        {t('yolink.endpoints_hint')}
                    </div>
                </div>

                {/* ── Save ─────────────────────────────────────────────────── */}
                {(dirty || restarting || error) && (
                <div className="card">
                    <div style={{ padding: 'var(--space-12) var(--space-16)' }}>
                        <SectionError msg={error} />
                        {(dirty || restarting) && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-12)' }}>
                                {dirty && (
                                    <button
                                        className="btn btn-primary"
                                        style={{ padding: 'var(--space-4) var(--space-16)', fontSize: 'var(--font-size-md)' }}
                                        onClick={handleSave}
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
                        )}
                    </div>
                </div>
                )}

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
