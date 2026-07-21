// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageServerConfig.jsx
// ============================================================================
// Admin-only full-screen page for editing config.json and .env settings.
// Access control is enforced in App.jsx — no role check needed here.
//
// Props:
//   open      — whether the page is visible
//   send      — WebSocket send function
//   onClose    — called when the page is dismissed
//   connStatus — connection status enum (drives the connection notice)

import { useState, useRef, useEffect } from 'react';
import { COMMANDS, canRun }    from '../../../shared/Shared.js';
import { OFFLINE_TIERS }       from '../utils/helpers.js';
import { useUser }             from '../context/UserContext.js';
import Page                    from './_page.jsx';
import ModalConfirm            from './_modalConfirm.jsx';
import ConnectionNotice        from './_connectionNotice.jsx';
import BottomSheet             from './_bottomSheet.jsx';
import SwipeRow           from './_swipeRow.jsx';
import CollapseCard            from './_collapseCard.jsx';
import Gate                    from './_gate.jsx';
import PasswordInput           from './_passwordInput.jsx';
import HelpButton, { HelpBody } from './_helpBody.jsx';
import { useT }                from '../context/I18nContext.jsx';

// Browser geolocation is only exposed in a secure context (HTTPS or localhost).
// Over plain HTTP the "Use My Location" button is a dead end, so hide it there.
const GEO_AVAILABLE =
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    !!navigator.geolocation;

// ---- Helpers ----------------------------------------------------------------

function RestartBadge() {
    const { t } = useT();
    return (
        <span className="badge-warning" style={{ marginLeft: 'var(--space-8)' }}>
            {t('matter.restart_required')}
        </span>
    );
}

function UpdateBadge({ version }) {
    const { t } = useT();
    return (
        <span className="badge-warning">
            {t('matter.update_available', { version })}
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

// Inline test-result error (email/TTS test buttons). minWidth:0 lets it shrink
// inside a flex row and overflowWrap breaks long unbreakable strings (e.g. paths
// like /usr/local/bin/piper) so the message never runs off the right edge.
function InlineTestError({ msg }) {
    if (!msg) return null;
    return (
        <span style={{ color: 'var(--danger)', fontSize: 'var(--font-size-md)', minWidth: 0, overflowWrap: 'anywhere' }}>
            {msg}
        </span>
    );
}

// A field label paired with an ⓘ info affordance. Tapping the ⓘ opens the shared
// help bottom-sheet with a concise, plain-English description of the setting.
// Used for every element on the Advanced card. `className` defaults to the dim
// small-caps label style; pass "" for a plain toggle-row label.
function FieldInfo({ labelKey, descKey, className = 'dim font-sm' }) {
    const { t } = useT();
    return (
        <span className={className} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-6)', whiteSpace: 'normal' }}>
            {t(labelKey)}
            <HelpButton title={t(labelKey)}>
                <HelpBody lead={t(descKey)} />
            </HelpButton>
        </span>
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

// Write-only password field — shows masked placeholder or "Not set"
// with a Change/Set button that reveals a live input.
function PasswordField({ isSet, envKey, send, onSaved }) {
    const { t } = useT();
    const [changing, setChanging]   = useState(false);
    const [draft,    setDraft]      = useState('');
    const [saving,   setSaving]     = useState(false);
    const [error,    setError]      = useState('');

    async function handleSave() {
        if (!draft) return;
        setSaving(true);
        setError('');
        try {
            await send(COMMANDS.SYSTEM_ENV_SET, { key: envKey, value: draft });
            setChanging(false);
            setDraft('');
            onSaved?.();
        } catch (e) {
            setError(e.message || t('common.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    if (!changing) {
        return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-10)' }}>
                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', flex: 1 }}>
                    {isSet ? t('matter.set_masked') : t('matter.not_set')}
                </span>
                <button
                    className="btn btn-secondary"
                    style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                    onClick={() => { setDraft(''); setError(''); setChanging(true); }}
                >
                    {isSet ? t('matter.change') : t('matter.set')}
                </button>
            </div>
        );
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
            <div style={{ display: 'flex', gap: 'var(--space-8)' }}>
                <PasswordInput
                    value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && draft) handleSave(); }}
                    autoFocus
                    style={{ flex: 1 }}
                />
                <button
                    className="btn btn-primary"
                    style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                    onClick={handleSave}
                    disabled={saving || !draft}
                >
                    {saving ? '…' : t('common.save')}
                </button>
                <button
                    className="btn btn-secondary"
                    style={{ padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                    onClick={() => { setChanging(false); setDraft(''); setError(''); }}
                    disabled={saving}
                >
                    {t('common.cancel')}
                </button>
            </div>
            <SectionError msg={error} />
        </div>
    );
}

function modelDisplayName(filePath) {
    if (!filePath) return null;
    const filename = filePath.split('/').pop();
    return filename.replace(/\.onnx$/, '').replace(/[_-]/g, ' ').trim();
}

// Coerce a raw config.offline_policy into a fully-populated, editable shape so
// the grid never reads through undefined. Tier keys come from OFFLINE_TIERS.
function normalizePolicy(raw) {
    const out = {};
    for (const { key } of OFFLINE_TIERS) {
        const t = raw?.[key] ?? {};
        out[key] = {
            offline:   { email: !!t.offline?.email,   audio: !!t.offline?.audio },
            recovered: { email: !!t.recovered?.email, audio: !!t.recovered?.audio },
        };
        if (key === 'critical') out[key].bypass_quiet_hours = t.bypass_quiet_hours !== false;
    }
    return out;
}

// Flatten the four "advanced" tuning groups into one editable draft. Numeric
// fields are strings for the <input type=number> controls; booleans stay
// boolean. Mirrors config.health / telemetry / maintenance / notification_defaults.
function advancedFromConfig(c) {
    return {
        session_token_expiry_days:  String(c?.session?.token_expiry_days ?? 90),
        user_override_minutes:      String(Math.round((c?.user_override_default_seconds ?? 0) / 60)),
        watch_parallel:             (c?.watches?.execution_mode ?? 'parallel') === 'parallel',
        health_poll_seconds:        String(c?.health?.poll_seconds        ?? 30),
        health_fail_threshold:      String(c?.health?.fail_threshold      ?? 2),
        health_gateway:             c?.health?.gateway ?? '',
        telemetry_enabled:          c?.telemetry?.enabled === true,
        telemetry_poll_seconds:     String(c?.telemetry?.poll_seconds     ?? 900),
        maintenance_interval_hours: String(c?.maintenance?.interval_hours ?? 6),
        maintenance_run_on_start:   c?.maintenance?.run_on_start ?? true,
        notif_repeat_suppress_seconds:
            String(c?.notification_defaults?.repeat_suppress_seconds ?? 300),
    };
}

// ---- Main component ---------------------------------------------------------

export default function ServerConfigPage({ open, send, onClose, connStatus, onOpenMatter, onOpenYoLink, onOpenSpecialDates, onOpenSecurityPolicy, onOpenDeviceCatalog, navGuardRef, active }) {
    const { user } = useUser();
    const { t } = useT();

    const [loading,   setLoading]   = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [configRef, setConfigRef] = useState(null);
    const [envFlags,  setEnvFlags]  = useState({ email_password_is_set: false, db_password_is_set: false });
    const [sysInfo,   setSysInfo]   = useState({ appVersion: null, latestVersion: null, updateAvailable: false, schemaVersion: null, sourceRepo: null });

    // Draft state — one object per section
    const [dbDraft,      setDbDraft]      = useState({});
    const [emailDraft,   setEmailDraft]   = useState({});
    const [ttsDraft,     setTtsDraft]     = useState({});
    const [audioDevices,    setAudioDevices]    = useState([]);
    const [defaultDeviceId, setDefaultDeviceId] = useState(null);
    const [volume,          setVolume]          = useState(80);
    const [networkDraft, setNetworkDraft] = useState({});
    const [inviteDraft,  setInviteDraft]  = useState({});
    const [publicUrl,    setPublicUrl]    = useState('');     // auto-detected LAN URL, read-only
    const [policyDraft,  setPolicyDraft]  = useState(null);   // offline_policy
    const [locationDraft, setLocationDraft] = useState({ latitude: '', longitude: '' });
    // Advanced card: session, user-override, watch mode, health, telemetry,
    // maintenance, notification tuning — one flat draft, one save.
    const [advancedDraft, setAdvancedDraft] = useState(null);

    // Saving + error state per section
    const [dbSaving,      setDbSaving]      = useState(false);
    const [emailSaving,   setEmailSaving]   = useState(false);
    const [ttsSaving,     setTtsSaving]     = useState(false);
    const [audioSaving,   setAudioSaving]   = useState(false);
    const [networkSaving, setNetworkSaving] = useState(false);
    const [inviteSaving,  setInviteSaving]  = useState(false);
    const [policySaving,  setPolicySaving]  = useState(false);
    const [locationSaving, setLocationSaving] = useState(false);
    const [advancedSaving, setAdvancedSaving] = useState(false);

    const [dbError,      setDbError]      = useState('');
    const [emailError,   setEmailError]   = useState('');
    const [ttsError,     setTtsError]     = useState('');
    const [audioError,   setAudioError]   = useState('');
    const [networkError, setNetworkError] = useState('');
    const [inviteError,  setInviteError]  = useState('');
    const [policyError,  setPolicyError]  = useState('');
    const [locationError, setLocationError] = useState('');
    const [advancedError, setAdvancedError] = useState('');
    const [locating,      setLocating]      = useState(false);  // browser geolocation in progress
    const [citySearch,    setCitySearch]    = useState('');     // free-text place query
    const [cityResults,   setCityResults]   = useState(null);   // null = not searched; [] = no matches
    const [citySearching, setCitySearching] = useState(false);  // server geocode in progress

    // Restart-in-progress messages
    const [dbRestarting,      setDbRestarting]      = useState(false);
    const [networkRestarting, setNetworkRestarting] = useState(false);

    // Bluetooth — host BLE radio. The adapter list + per-adapter UP/DOWN are
    // host-truth (SYSTEM_BT_INFO_GET). Applying is delegated to the BLE consumer
    // (matterjs-server today), which restarts and so needs a NOPASSWD systemctl
    // rule; `btSetup` carries the deployment paths for the one-time setup helper.
    const [osUser,     setOsUser]     = useState(null);
    const [btSetup,    setBtSetup]    = useState(null);  // { envFile, service } | null
    const [btAdapters, setBtAdapters] = useState(null);  // null = not loaded yet
    const [btAdapter,  setBtAdapter]  = useState(0);     // selected index
    const [btSaving,   setBtSaving]   = useState(false);
    const [btError,    setBtError]    = useState('');
    const [btSetupErr, setBtSetupErr] = useState(false); // service not wired for env file
    const [btPermErr,  setBtPermErr]  = useState(false);

    const osUserForCmd   = osUser || '<your-user>';
    const restartSudoCmd = `echo "${osUserForCmd} ALL=(ALL) NOPASSWD: /usr/bin/systemctl restart matterjs-server" | sudo tee /etc/sudoers.d/matterjs-restart`;

    // Email test
    const [emailTestStatus, setEmailTestStatus] = useState(null); // null | 'sending' | 'ok' | 'error'
    const [emailTestError,  setEmailTestError]  = useState(null);
    const [emailTestSentTo, setEmailTestSentTo] = useState(null);

    // TTS test
    const [ttsTestText,   setTtsTestText]   = useState(() =>
        localStorage.getItem('tts_test_phrase') ?? 'Rapidfyer notification system is working.'
    );
    const [ttsTestStatus, setTtsTestStatus] = useState(null); // null | 'sending' | 'ok' | 'error'
    const [ttsTestError,  setTtsTestError]  = useState(null);

    // Audio device test
    const [audioTestingId, setAudioTestingId] = useState(null); // alsa_device string | null
    const [audioTestError, setAudioTestError] = useState(null);

    // Piper model picker
    const [selectedModel,      setSelectedModel]      = useState(null); // { name, path }
    const [piperModels,        setPiperModels]        = useState([]);
    const [piperModelsLoading, setPiperModelsLoading] = useState(false);
    const [modelSheetOpen,     setModelSheetOpen]     = useState(false);

    // Audio scan
    const [scanning,      setScanning]      = useState(false);
    const [scanResults,   setScanResults]   = useState([]);
    const [scanSheetOpen, setScanSheetOpen] = useState(false);

    // Load config each time the page opens
    useEffect(() => {
        if (!open) return;

        setLoading(true);
        setLoadError(null);
        setDbRestarting(false);
        setNetworkRestarting(false);
        setBtAdapters(null); setBtError(''); setBtSetupErr(false); setBtPermErr(false);
        send(COMMANDS.SYSTEM_BT_INFO_GET)
            .then(r => { setBtAdapters(r.adapters || []); setBtSetup(r.setup ?? null); })
            .catch(() => setBtAdapters([]));

        send(COMMANDS.SYSTEM_CONFIG_GET)
            .then(result => {
                const c = result.config;

                // Deep-clone for dirty comparison
                setConfigRef(JSON.parse(JSON.stringify(c)));
                setEnvFlags({
                    email_password_is_set: result.email_password_is_set,
                    db_password_is_set:    result.db_password_is_set,
                });
                setOsUser(result.os_user ?? null);
                setBtAdapter(c.bluetooth_adapter ?? 0);
                setSysInfo({
                    appVersion:      result.app_version          ?? null,
                    latestVersion:   result.app_latest_version   ?? null,
                    updateAvailable: result.app_update_available ?? false,
                    schemaVersion:   result.schema_version       ?? null,
                    // AGPL s13 source link — a fork running modified code points
                    // this at its own repo via update_check.repo.
                    sourceRepo:      c.update_check?.repo ?? 'lsteere/RapidFyer',
                });
                setDbDraft     ({
                    host:     c.db?.host     ?? '',
                    port:     c.db?.port     ?? 5432,
                    user:     c.db?.user     ?? '',
                    database: c.db?.database ?? '',
                });
                setEmailDraft  ({
                    host:   c.email?.host   ?? '',
                    port:   c.email?.port   ?? 587,
                    secure: c.email?.secure ?? false,
                    user:   c.email?.user   ?? '',
                    from:   c.email?.from   ?? '',
                });
                setTtsDraft({ sounds_dir: c.sounds_dir ?? '' });
                setSelectedModel(c.piper_model
                    ? { name: modelDisplayName(c.piper_model), path: c.piper_model }
                    : null
                );
                setPiperModels([]);
                setAudioDevices(c.audio_devices ?? []);
                setDefaultDeviceId(c.default_audio_device ?? null);
                setVolume(c.default_volume ?? 80);
                setNetworkDraft({ port: c.port ?? 8080, pwaPort: c.pwaPort ?? 8443 });
                setInviteDraft({
                    invite_expiry_days: String(c.invite?.invite_expiry_days ?? 7),
                    reset_expiry_hours: String(c.invite?.reset_expiry_hours ?? 24),
                });
                setPublicUrl(result.public_url_effective ?? '');
                setPolicyDraft(normalizePolicy(c.offline_policy));
                setAdvancedDraft(advancedFromConfig(c));
                setLocationDraft({
                    latitude:  c.location?.latitude  != null ? String(c.location.latitude)  : '',
                    longitude: c.location?.longitude != null ? String(c.location.longitude) : '',
                });
                setLoading(false);
            })
            .catch(e => {
                setLoadError(e.message || t('serverconfig.load_failed'));
                setLoading(false);
            });
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- isDirty per section ------------------------------------------------


    const dbDirty = configRef !== null && JSON.stringify(dbDraft) !== JSON.stringify({
        host:     configRef.db?.host     ?? '',
        port:     configRef.db?.port     ?? 5432,
        user:     configRef.db?.user     ?? '',
        database: configRef.db?.database ?? '',
    });


    const emailDirty = configRef !== null && JSON.stringify(emailDraft) !== JSON.stringify({
        host:   configRef.email?.host   ?? '',
        port:   configRef.email?.port   ?? 587,
        secure: configRef.email?.secure ?? false,
        user:   configRef.email?.user   ?? '',
        from:   configRef.email?.from   ?? '',
    });

    const ttsDirty = configRef !== null && (
        (selectedModel?.path ?? null) !== (configRef.piper_model ?? null) ||
        (ttsDraft.sounds_dir ?? '') !== (configRef.sounds_dir ?? '')
    );

    const audioDirty = configRef !== null && (
        JSON.stringify(audioDevices) !== JSON.stringify(configRef.audio_devices ?? []) ||
        defaultDeviceId !== (configRef.default_audio_device ?? null) ||
        volume !== (configRef.default_volume ?? 80)
    );

    const networkDirty = configRef !== null && JSON.stringify(networkDraft) !== JSON.stringify({
        port:    configRef.port    ?? 8080,
        pwaPort: configRef.pwaPort ?? 8443,
    });

    const inviteDirty = configRef !== null && (
        parseInt(inviteDraft.invite_expiry_days, 10) !== (configRef.invite?.invite_expiry_days ?? 7) ||
        parseInt(inviteDraft.reset_expiry_hours, 10) !== (configRef.invite?.reset_expiry_hours ?? 24)
    );


    const policyDirty = configRef !== null && policyDraft !== null
        && JSON.stringify(policyDraft) !== JSON.stringify(normalizePolicy(configRef.offline_policy));

    const advancedDirty = configRef !== null && advancedDraft !== null
        && JSON.stringify(advancedDraft) !== JSON.stringify(advancedFromConfig(configRef));

    const locationDirty = configRef !== null && (
        (locationDraft.latitude  ?? '') !== (configRef.location?.latitude  != null ? String(configRef.location.latitude)  : '') ||
        (locationDraft.longitude ?? '') !== (configRef.location?.longitude != null ? String(configRef.location.longitude) : '')
    );

    // ---- Unsaved-changes guard ----------------------------------------------
    // Saving stays per-card (each section is its own transaction — restart-class
    // changes must not batch with trivial ones), but leaving the page with ANY
    // section dirty prompts before the drafts are lost.

    const anyDirty = dbDirty || emailDirty || ttsDirty || audioDirty
        || networkDirty || inviteDirty
        || policyDirty || locationDirty || advancedDirty;
    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = anyDirty; }, [anyDirty]);

    const [discardOpen, setDiscardOpen] = useState(false);

    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.
    const pendingNavRef = useRef(null);

    // While this is the ACTIVE (top) page, register a nav guard so the back arrow
    // / browser-back / Home logo / hamburger prompt before discarding unsaved
    // edits. Gated on `active`, not just `open`: the Matter/YoLink sub-pages push
    // on top, and this page must release the shared guard while they're up.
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

    // ---- Save handlers ------------------------------------------------------

    async function saveBtAdapter() {
        setBtSaving(true); setBtError(''); setBtSetupErr(false); setBtPermErr(false);
        try {
            await send(COMMANDS.SYSTEM_SET_BT_ADAPTER, { adapter: btAdapter });
            setConfigRef(prev => ({ ...prev, bluetooth_adapter: btAdapter }));
        } catch (e) {
            if (e.message === 'SETUP_REQUIRED') {
                setBtSetupErr(true);
            } else if (e.message === 'PERMISSION_DENIED') {
                setBtPermErr(true);
            } else {
                setBtError(e.message || t('serverconfig.bt_apply_failed'));
            }
        } finally {
            setBtSaving(false);
        }
    }

    async function saveDb() {
        setDbSaving(true); setDbError('');
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { db: dbDraft } });
            setConfigRef(prev => ({ ...prev, db: { ...prev.db, ...dbDraft } }));
            setDbRestarting(true);
        } catch (e) { setDbError(e.message || t('common.save_failed')); }
        finally { setDbSaving(false); }
    }


    async function saveEmail() {
        setEmailSaving(true); setEmailError('');
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { email: emailDraft } });
            setConfigRef(prev => ({ ...prev, email: { ...prev.email, ...emailDraft } }));
        } catch (e) { setEmailError(e.message || t('common.save_failed')); }
        finally { setEmailSaving(false); }
    }

    async function saveTts() {
        setTtsSaving(true); setTtsError('');
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: {
                piper_model: selectedModel?.path ?? null,
                sounds_dir:  ttsDraft.sounds_dir,
            }});
            setConfigRef(prev => ({
                ...prev,
                piper_model: selectedModel?.path ?? null,
                sounds_dir:  ttsDraft.sounds_dir,
            }));
        } catch (e) { setTtsError(e.message || t('common.save_failed')); }
        finally { setTtsSaving(false); }
    }

    async function saveAudio() {
        setAudioSaving(true); setAudioError('');
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: {
                audio_devices:        audioDevices,
                default_audio_device: defaultDeviceId,
                default_volume:       volume,
            }});
            setConfigRef(prev => ({
                ...prev,
                audio_devices:        JSON.parse(JSON.stringify(audioDevices)),
                default_audio_device: defaultDeviceId,
                default_volume:       volume,
            }));
        } catch (e) { setAudioError(e.message || t('common.save_failed')); }
        finally { setAudioSaving(false); }
    }

    async function savePolicy() {
        setPolicySaving(true); setPolicyError('');
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { offline_policy: policyDraft } });
            setConfigRef(prev => ({ ...prev, offline_policy: JSON.parse(JSON.stringify(policyDraft)) }));
        } catch (e) { setPolicyError(e.message || t('common.save_failed')); }
        finally { setPolicySaving(false); }
    }

    async function saveLocation() {
        setLocationSaving(true); setLocationError('');
        try {
            const lat = locationDraft.latitude  === '' ? null : parseFloat(locationDraft.latitude);
            const lon = locationDraft.longitude === '' ? null : parseFloat(locationDraft.longitude);
            if ((lat == null) !== (lon == null)) throw new Error('Set both latitude and longitude, or neither');
            if (lat != null && (Number.isNaN(lat) || Number.isNaN(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)) {
                throw new Error('Latitude must be -90…90 and longitude -180…180');
            }
            const location_patch = { latitude: lat, longitude: lon };
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { location: location_patch } });
            setConfigRef(prev => ({ ...prev, location: { ...prev.location, ...location_patch } }));
        } catch (e) { setLocationError(e.message || t('common.save_failed')); }
        finally { setLocationSaving(false); }
    }

    // Fill the location fields from the browser's geolocation (still needs Save).
    function handleUseMyLocation() {
        if (!navigator.geolocation) {
            setLocationError(t('serverconfig.geo_unavailable'));
            return;
        }
        setLocating(true); setLocationError('');
        navigator.geolocation.getCurrentPosition(
            pos => {
                setLocationDraft({
                    latitude:  pos.coords.latitude.toFixed(4),
                    longitude: pos.coords.longitude.toFixed(4),
                });
                setLocating(false);
            },
            err => {
                setLocationError(err.message || t('serverconfig.location_failed'));
                setLocating(false);
            },
            { enableHighAccuracy: false, timeout: 10000 }
        );
    }

    // Geocode a typed place (city / ZIP / address) via the server, since the
    // browser cannot use GPS over plain HTTP. Shows candidates to pick from.
    async function handleCitySearch() {
        const query = citySearch.trim();
        if (!query) return;
        setCitySearching(true); setLocationError(''); setCityResults(null);
        try {
            const { results } = await send(COMMANDS.SYSTEM_GEOCODE, { query });
            setCityResults(results || []);
        } catch (e) {
            setLocationError(e.message || t('serverconfig.location_failed'));
        } finally {
            setCitySearching(false);
        }
    }

    // Pick a geocoded candidate — fill the lat/lon draft (still needs Save).
    function handlePickCity(result) {
        setLocationDraft({
            latitude:  String(result.latitude),
            longitude: String(result.longitude),
        });
        setCityResults(null);
        setCitySearch('');
    }

    // Toggle one channel cell in the offline_policy grid.
    function setPolicyCell(tier, phase, channel, val) {
        setPolicyDraft(prev => ({
            ...prev,
            [tier]: { ...prev[tier], [phase]: { ...prev[tier][phase], [channel]: val } },
        }));
    }

    async function saveAdvanced() {
        setAdvancedSaving(true); setAdvancedError('');
        try {
            const d = advancedDraft;
            const patch = {
                session: {
                    token_expiry_days: Math.max(1, parseInt(d.session_token_expiry_days, 10) || 90),
                },
                user_override_default_seconds:
                    Math.max(0, parseInt(d.user_override_minutes, 10) || 0) * 60,
                watches: {
                    execution_mode: d.watch_parallel ? 'parallel' : 'serial',
                },
                health: {
                    poll_seconds:   Math.max(1, parseInt(d.health_poll_seconds, 10)   || 30),
                    fail_threshold: Math.max(1, parseInt(d.health_fail_threshold, 10) || 2),
                    gateway:        d.health_gateway.trim() || null,
                },
                telemetry: {
                    enabled:      !!d.telemetry_enabled,
                    poll_seconds: Math.max(1, parseInt(d.telemetry_poll_seconds, 10) || 900),
                },
                maintenance: {
                    interval_hours: Math.max(1, parseInt(d.maintenance_interval_hours, 10) || 6),
                    run_on_start:   !!d.maintenance_run_on_start,
                },
                notification_defaults: {
                    repeat_suppress_seconds:
                        Math.max(0, parseInt(d.notif_repeat_suppress_seconds, 10) || 0),
                },
            };
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch });
            setConfigRef(prev => ({
                ...prev,
                session:                       { ...prev.session, ...patch.session },
                user_override_default_seconds: patch.user_override_default_seconds,
                watches:                       { ...prev.watches, ...patch.watches },
                health:                        { ...prev.health, ...patch.health },
                telemetry:                     { ...prev.telemetry, ...patch.telemetry },
                maintenance:                   { ...prev.maintenance, ...patch.maintenance },
                notification_defaults:         { ...prev.notification_defaults, ...patch.notification_defaults },
            }));
        } catch (e) { setAdvancedError(e.message || t('common.save_failed')); }
        finally { setAdvancedSaving(false); }
    }

    async function saveNetwork() {
        setNetworkSaving(true); setNetworkError('');
        try {
            const network_patch = {
                port:    Number(networkDraft.port),
                pwaPort: Number(networkDraft.pwaPort),
            };
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: network_patch });
            setConfigRef(prev => ({ ...prev, ...network_patch }));
            setNetworkRestarting(true);
        } catch (e) { setNetworkError(e.message || t('common.save_failed')); }
        finally { setNetworkSaving(false); }
    }

    async function saveInvite() {
        setInviteSaving(true); setInviteError('');
        try {
            const invite_patch = {
                invite_expiry_days: parseInt(inviteDraft.invite_expiry_days, 10),
                reset_expiry_hours: parseInt(inviteDraft.reset_expiry_hours, 10),
            };
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { invite: invite_patch } });
            setConfigRef(prev => ({ ...prev, invite: { ...prev.invite, ...invite_patch } }));
        } catch (e) { setInviteError(e.message || t('common.save_failed')); }
        finally { setInviteSaving(false); }
    }

    async function handleEmailTest() {
        if (!user) return;
        setEmailTestStatus('sending');
        setEmailTestError(null);
        try {
            await send(COMMANDS.NOTIFICATION_TEST, {
                channel_type: 'email',
                user_id:      user.user_id,
                force:        true,
            });
            setEmailTestStatus('ok');
        } catch (e) {
            setEmailTestStatus('error');
            setEmailTestError(e.message);
        }
    }

    async function handleOpenModelPicker() {
        setModelSheetOpen(true);
        setPiperModelsLoading(true);
        try {
            const result = await send(COMMANDS.SYSTEM_PIPER_MODEL_LIST);
            setPiperModels(result.models || []);
        } catch { /* show empty sheet */ }
        finally { setPiperModelsLoading(false); }
    }

    async function handleTtsTest() {
        setTtsTestStatus('sending');
        setTtsTestError(null);
        const defaultDevice = audioDevices.find(d => d.id === defaultDeviceId);
        try {
            await send(COMMANDS.NOTIFICATION_TEST, {
                channel_type: 'audio',
                sound_type:   'tts',
                text:         ttsTestText,
                ...(defaultDevice    ? { alsa_device:  defaultDevice.alsa_device } : {}),
                ...(selectedModel    ? { piper_model:  selectedModel.path }         : {}),
            });
            setTtsTestStatus('ok');
        } catch (e) {
            setTtsTestStatus('error');
            setTtsTestError(e.message);
        }
    }

    async function handleAudioDeviceTest(alsa_device) {
        setAudioTestingId(alsa_device ?? 'default');
        setAudioTestError(null);
        try {
            await send(COMMANDS.NOTIFICATION_TEST, {
                channel_type: 'audio',
                sound_type:   'chime',
                volume,
                ...(alsa_device ? { alsa_device } : {}),
            });
        } catch (e) {
            setAudioTestError(`${alsa_device ?? 'default'}: ${e.message}`);
        } finally {
            setAudioTestingId(null);
        }
    }

    async function handleScan() {
        setScanning(true);
        try {
            const result = await send(COMMANDS.SYSTEM_APLAY_ENUMERATE);
            setScanResults(result.devices || []);
            setScanSheetOpen(true);
        } catch (e) { setAudioError(e.message || t('serverconfig.scan_failed')); }
        finally { setScanning(false); }
    }

    function addScannedDevice(alsa_device) {
        const found = scanResults.find(d => d.alsa_device === alsa_device);
        if (!found) return;
        setAudioDevices(prev => [...prev, {
            id:          alsa_device,
            name:        found.name,
            user_name:   found.name,
            alsa_device: found.alsa_device,
        }]);
        setScanSheetOpen(false);
    }

    // ---- Render -------------------------------------------------------------

    return (
        <Page open={open} title={t('serverconfig.title')} onClose={onClose}>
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

                {/* ── System ───────────────────────────────────────────────── */}
                {sysInfo.appVersion && (
                    <div className="card">
                        <div className="drawer-section-title font-lg dim">{t('matter.system_section')}</div>
                        <div className="drawer-item drawer-item--wrap" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-4)' }}>
                            <span className="font-md" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', flexWrap: 'wrap' }}>
                                {t('matter.version_line', { app: sysInfo.appVersion, schema: sysInfo.schemaVersion })}
                                {sysInfo.updateAvailable && <UpdateBadge version={sysInfo.latestVersion} />}
                            </span>
                            {sysInfo.updateAvailable && (
                                <span style={{ fontSize: 'var(--font-size-md)', color: 'var(--text-muted)' }}>
                                    {t('matter.app_update_hint')}
                                </span>
                            )}
                            {/* AGPL s13: remote users must be offered the source. */}
                            <span style={{ fontSize: 'var(--font-size-md)', color: 'var(--text-muted)' }}>
                                {t('matter.license_line')}{' '}
                                <a
                                    href={`https://github.com/${sysInfo.sourceRepo}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ color: 'var(--accent)' }}
                                >
                                    {t('matter.source_link')}
                                </a>
                            </span>
                        </div>
                    </div>
                )}

                {/* ── Developer (dev tools — only shown if either row is runnable) ── */}
                {(canRun(user, COMMANDS.AUTHZ_GET) || canRun(user, COMMANDS.CATALOG_GET)) && (
                    <CollapseCard title={t('serverconfig.developer')} persistKey="serverconfig.developer">
                        <Gate run={COMMANDS.AUTHZ_GET}>
                            <div
                                className="drawer-item drawer-item--spread"
                                onClick={onOpenSecurityPolicy}
                                style={{ cursor: 'pointer' }}
                            >
                                <span>{t('serverconfig.security_policy')}</span>
                                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-lg)' }}>›</span>
                            </div>
                        </Gate>
                        <Gate run={COMMANDS.CATALOG_GET}>
                            <div
                                className="drawer-item drawer-item--spread"
                                onClick={onOpenDeviceCatalog}
                                style={{ cursor: 'pointer' }}
                            >
                                <span>{t('serverconfig.device_catalog')}</span>
                                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-lg)' }}>›</span>
                            </div>
                        </Gate>
                    </CollapseCard>
                )}

                {/* ── Protocol Adapters ───────────────────────────────────── */}
                <CollapseCard title={t('serverconfig.protocol_adapters')} persistKey="serverconfig.protocol">
                    <div
                        className="drawer-item drawer-item--spread"
                        onClick={onOpenMatter}
                        style={{ cursor: 'pointer' }}
                    >
                        <span>Matter</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-lg)' }}>›</span>
                    </div>
                    <div
                        className="drawer-item drawer-item--spread"
                        onClick={onOpenYoLink}
                        style={{ cursor: 'pointer' }}
                    >
                        <span>YoLink</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-lg)' }}>›</span>
                    </div>
                </CollapseCard>

                {/* ── Database ─────────────────────────────────────────────── */}
                {/* Hidden during the alpha (SQLite-only). Flip to `true` to restore the
                    Postgres connection card — the adapter code is unchanged. */}
                {false && (
                <CollapseCard title={<>{t('serverconfig.database')} {dbDirty && <RestartBadge />}</>} persistKey="serverconfig.database">

                    {[
                        { key: 'host',     label: t('serverconfig.host'),     type: 'text'   },
                        { key: 'port',     label: t('serverconfig.port'),     type: 'number' },
                        { key: 'user',     label: t('serverconfig.user'),     type: 'text'   },
                        { key: 'database', label: t('serverconfig.database'), type: 'text'   },
                    ].map(({ key, label, type }) => (
                        <div key={key} className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                            <span className="dim font-sm">{label}</span>
                            <input
                                type={type}
                                value={dbDraft[key] ?? ''}
                                onChange={e => setDbDraft(prev => ({
                                    ...prev,
                                    [key]: type === 'number' ? Number(e.target.value) : e.target.value,
                                }))}
                            />
                        </div>
                    ))}

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('serverconfig.db_password')}</span>
                        <PasswordField
                            isSet={envFlags.db_password_is_set}
                            envKey="DB_PASSWORD"
                            send={send}
                            onSaved={() => setEnvFlags(prev => ({ ...prev, db_password_is_set: true }))}
                        />
                    </div>

                    <div className="drawer-item">
                        <button className="btn btn-secondary" disabled style={{ opacity: 0.5 }}>
                            {t('serverconfig.test_soon')}
                        </button>
                    </div>

                    <div style={{ padding: '0 var(--space-16) var(--space-12)' }}>
                        <SectionError msg={dbError} />
                        <SaveRow dirty={dbDirty} saving={dbSaving} onSave={saveDb} restarting={dbRestarting} />
                    </div>
                </CollapseCard>
                )}


                {/* ── Network / Ports ─────────────────────────────────────── */}
                <CollapseCard title={<>{t('serverconfig.network_ports')} {networkDirty && <RestartBadge />}</>} persistKey="serverconfig.network">

                    {[
                        { key: 'port',    label: t('serverconfig.client_port') },
                        { key: 'pwaPort', label: t('serverconfig.pwa_port')    },
                    ].map(({ key, label }) => (
                        <div key={key} className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                            <span className="dim font-sm">{label}</span>
                            <input
                                type="number"
                                value={networkDraft[key] ?? ''}
                                onChange={e => setNetworkDraft(prev => ({ ...prev, [key]: Number(e.target.value) }))}
                            />
                        </div>
                    ))}

                    <div style={{ padding: '0 var(--space-16) var(--space-12)' }}>
                        <SectionError msg={networkError} />
                        <SaveRow dirty={networkDirty} saving={networkSaving} onSave={saveNetwork} restarting={networkRestarting} />
                    </div>
                </CollapseCard>

                {/* ── Bluetooth (host BLE radio) ──────────────────────────── */}
                <CollapseCard
                    title={<>Bluetooth {configRef !== null && btAdapter !== (configRef.bluetooth_adapter ?? 0) && <RestartBadge />}</>}
                    persistKey="serverconfig.bluetooth"
                >
                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                        {t('serverconfig.bt_hint')}
                    </div>

                    {btAdapters === null && (
                        <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)' }}>{t('serverconfig.bt_loading_adapters')}</div>
                    )}
                    {btAdapters !== null && btAdapters.length === 0 && (
                        <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)' }}>{t('serverconfig.bt_no_adapters')}</div>
                    )}
                    {btAdapters !== null && btAdapters.map((adapter, idx) => {
                        const isActive   = idx === (configRef?.bluetooth_adapter ?? 0);
                        const isSelected = idx === btAdapter;
                        return (
                            <div
                                key={adapter.name}
                                className="drawer-item"
                                onClick={() => { setBtAdapter(idx); setBtError(''); setBtSetupErr(false); setBtPermErr(false); }}
                                style={{
                                    flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-2)', cursor: 'pointer',
                                    background:  isSelected ? 'var(--accent-bg)' : 'transparent',
                                    borderLeft:  isSelected ? '3px solid var(--accent)' : '3px solid transparent',
                                    paddingLeft: 'var(--space-12)',
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', width: '100%' }}>
                                    <span style={{ fontWeight: 'var(--font-weight-semibold)', fontSize: 'var(--font-size-md)' }}>{adapter.name}</span>
                                    <span style={{
                                        fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-semibold)',
                                        color:      adapter.up ? 'var(--success)'    : 'var(--text-muted)',
                                        background: adapter.up ? 'var(--success-bg)' : 'transparent',
                                        border:     `1px solid ${adapter.up ? 'var(--success-border)' : 'var(--border)'}`,
                                        borderRadius: 'var(--radius-sm)', padding: 'var(--space-2) var(--space-6)',
                                    }}>
                                        {adapter.up ? 'UP' : 'DOWN'}
                                    </span>
                                    <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)' }}>{adapter.bus}</span>
                                    {isActive && (
                                        <span className="badge-warning" style={{ marginLeft: 'auto' }}>{t('serverconfig.bt_active')}</span>
                                    )}
                                </div>
                                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', fontFamily: 'monospace' }}>
                                    {adapter.address}
                                </span>
                            </div>
                        );
                    })}

                    {btAdapters !== null && btAdapters.length > 0 && (
                        <div style={{ padding: 'var(--space-8) var(--space-16) var(--space-12)', display: 'flex', flexDirection: 'column', gap: 'var(--space-8)' }}>
                            {configRef !== null && btAdapter !== (configRef.bluetooth_adapter ?? 0) && (
                                <button
                                    className="btn btn-primary"
                                    style={{ alignSelf: 'flex-start', padding: 'var(--space-4) var(--space-16)', fontSize: 'var(--font-size-md)' }}
                                    onClick={saveBtAdapter}
                                    disabled={btSaving}
                                >
                                    {btSaving ? t('serverconfig.bt_applying') : t('serverconfig.bt_apply_restart')}
                                </button>
                            )}
                            {btError && <SectionError msg={btError} />}

                            {btPermErr && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)',
                                    background: 'var(--bg)', border: '1px solid var(--border)',
                                    borderRadius: 'var(--radius-md)', padding: 'var(--space-10) var(--space-12)', fontSize: 'var(--font-size-md)' }}>
                                    <span style={{ color: 'var(--danger)' }}>{t('serverconfig.bt_perm_denied')}</span>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                                        <code style={{ flex: 1, fontFamily: 'monospace', fontSize: 'var(--font-size-md)', color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                                            {restartSudoCmd}
                                        </code>
                                        <button
                                            className="btn btn-secondary"
                                            style={{ padding: 'var(--space-2) var(--space-10)', fontSize: 'var(--font-size-md)', flexShrink: 0 }}
                                            onClick={() => navigator.clipboard.writeText(restartSudoCmd)}
                                        >
                                            {t('common.copy')}
                                        </button>
                                    </div>
                                </div>
                            )}

                            {btSetupErr && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-8)',
                                    background: 'var(--bg)', border: '1px solid var(--border)',
                                    borderRadius: 'var(--radius-md)', padding: 'var(--space-10) var(--space-12)', fontSize: 'var(--font-size-md)' }}>
                                    <span style={{ color: 'var(--danger)' }}>{t('serverconfig.bt_setup_required')}</span>
                                    {[
                                        `sudo sed -i '/^\\[Service\\]/a EnvironmentFile=-${btSetup?.envFile ?? ''}' ${btSetup?.service ?? ''}`,
                                        `sudo sed -i 's/ --bluetooth-adapter [0-9]*//' ${btSetup?.service ?? ''}`,
                                        'sudo systemctl daemon-reload',
                                        restartSudoCmd,
                                    ].map((cmd, i) => (
                                        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                                            <code style={{ flex: 1, fontFamily: 'monospace', fontSize: 'var(--font-size-sm)', color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                                                {cmd}
                                            </code>
                                            <button
                                                className="btn btn-secondary"
                                                style={{ padding: 'var(--space-2) var(--space-10)', fontSize: 'var(--font-size-sm)', flexShrink: 0 }}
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
                </CollapseCard>

                {/* ── Email (SMTP) ─────────────────────────────────────────── */}
                <CollapseCard title={t('serverconfig.email_smtp')} persistKey="serverconfig.email">

                    {[
                        { key: 'host', label: t('serverconfig.host'), type: 'text'   },
                        { key: 'port', label: t('serverconfig.port'), type: 'number' },
                        { key: 'user', label: t('serverconfig.user'), type: 'text'   },
                        { key: 'from', label: t('serverconfig.from'), type: 'text'   },
                    ].map(({ key, label, type }) => (
                        <div key={key} className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                            <span className="dim font-sm">{label}</span>
                            <input
                                type={type}
                                value={emailDraft[key] ?? ''}
                                onChange={e => setEmailDraft(prev => ({
                                    ...prev,
                                    [key]: type === 'number' ? Number(e.target.value) : e.target.value,
                                }))}
                            />
                        </div>
                    ))}

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('serverconfig.secure_tls')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={!!emailDraft.secure}
                                onChange={e => setEmailDraft(prev => ({ ...prev, secure: e.target.checked }))}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('serverconfig.email_password')}</span>
                        <PasswordField
                            isSet={envFlags.email_password_is_set}
                            envKey="EMAIL_PASSWORD"
                            send={send}
                            onSaved={() => setEnvFlags(prev => ({ ...prev, email_password_is_set: true }))}
                        />
                    </div>

                    <div className="drawer-divider" />
                    <div className="drawer-item" style={{ paddingTop: 'var(--space-12)', paddingBottom: 'var(--space-12)', gap: 'var(--space-12)', flexWrap: 'wrap' }}>
                        <button
                            className="btn btn-primary"
                            onClick={handleEmailTest}
                            disabled={emailTestStatus === 'sending'}
                        >
                            {emailTestStatus === 'sending' ? '…' : t('serverconfig.send_test_email')}
                        </button>
                        {emailTestStatus === 'ok' && (
                            <span className="dim font-sm">{t('serverconfig.sent')}</span>
                        )}
                        {emailTestStatus === 'error' && <InlineTestError msg={emailTestError} />}
                    </div>

                    <div style={{ padding: '0 var(--space-16) var(--space-12)' }}>
                        <SectionError msg={emailError} />
                        <SaveRow dirty={emailDirty} saving={emailSaving} onSave={saveEmail} />
                    </div>
                </CollapseCard>

                {/* ── Voice / TTS ──────────────────────────────────────────── */}
                <CollapseCard title={t('serverconfig.voice_tts')} persistKey="serverconfig.tts">

                    <div className="drawer-item drawer-item--spread">
                        <span style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', flex: 1, minWidth: 0 }}>
                            <span className="dim font-sm">{t('serverconfig.voice_model')}</span>
                            <span style={{
                                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                fontSize: 'var(--font-size-lg)',
                            }}>
                                {selectedModel?.name ?? t('serverconfig.none_selected')}
                            </span>
                        </span>
                        <button
                            className="btn btn-secondary"
                            style={{ flexShrink: 0, padding: 'var(--space-4) var(--space-12)', fontSize: 'var(--font-size-md)' }}
                            onClick={handleOpenModelPicker}
                            disabled={piperModelsLoading}
                        >
                            {piperModelsLoading ? '…' : t('matter.change')}
                        </button>
                    </div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('serverconfig.sounds_dir')}</span>
                        <input
                            type="text"
                            value={ttsDraft.sounds_dir ?? ''}
                            placeholder="./sounds"
                            onChange={e => setTtsDraft(prev => ({ ...prev, sounds_dir: e.target.value }))}
                        />
                    </div>

                    <div style={{ padding: '0 var(--space-16) var(--space-12)' }}>
                        <SectionError msg={ttsError} />
                        <SaveRow dirty={ttsDirty} saving={ttsSaving} onSave={saveTts} />
                    </div>

                    <div className="drawer-divider" />
                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-8)', paddingTop: 'var(--space-12)', paddingBottom: 'var(--space-12)' }}>
                        <span className="dim font-sm">
                            {(() => {
                                const d = audioDevices.find(d => d.id === defaultDeviceId);
                                return d ? t('serverconfig.test_phrase', { device: d.user_name ?? d.name }) : t('serverconfig.test_phrase_default');
                            })()}
                        </span>
                        <input
                            type="text"
                            value={ttsTestText}
                            onChange={e => {
                                setTtsTestText(e.target.value);
                                setTtsTestStatus(null);
                                localStorage.setItem('tts_test_phrase', e.target.value);
                            }}
                            style={{ width: '100%' }}
                        />
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-12)', flexWrap: 'wrap' }}>
                            <button
                                className="btn btn-primary"
                                onClick={handleTtsTest}
                                disabled={ttsTestStatus === 'sending' || !ttsTestText.trim()}
                            >
                                {ttsTestStatus === 'sending' ? '…' : t('serverconfig.test_tts')}
                            </button>
                            {ttsTestStatus === 'ok' && (
                                <span className="dim font-sm">{t('common.done')}</span>
                            )}
                            {ttsTestStatus === 'error' && <InlineTestError msg={ttsTestError} />}
                        </div>
                    </div>
                </CollapseCard>

                {/* ── Audio Devices ────────────────────────────────────────── */}
                <CollapseCard title={t('serverconfig.audio_devices')} persistKey="serverconfig.audio">

                    {audioDevices.length === 0 && (
                        <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)' }}>
                            {t('serverconfig.no_devices')}
                        </div>
                    )}

                    {audioDevices.map((device, idx) => {
                        const is_default = defaultDeviceId === device.id;
                        return (
                            <SwipeRow key={device.id ?? idx} className="drawer-item" style={{ gap: 'var(--space-8)', alignItems: 'center' }}
                                onDelete={() => {
                                    setAudioDevices(prev => prev.filter((_, i) => i !== idx));
                                    if (defaultDeviceId === device.id) setDefaultDeviceId(null);
                                }}>
                                {/* Default radio */}
                                <button
                                    title={is_default ? t('serverconfig.default_device') : t('serverconfig.set_default')}
                                    onClick={() => setDefaultDeviceId(prev => prev === device.id ? null : device.id)}
                                    style={{
                                        width: 18, height: 18, borderRadius: 'var(--radius-round)', flexShrink: 0,
                                        border: `2px solid ${is_default ? 'var(--primary-value)' : 'var(--border)'}`,
                                        background: is_default ? 'var(--primary-value)' : 'transparent',
                                        cursor: 'pointer', padding: 0,
                                    }}
                                />
                                {/* Name input + alsa id */}
                                <span style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', flex: 1, minWidth: 0 }}>
                                    <input
                                        type="text"
                                        value={device.user_name ?? device.name ?? ''}
                                        onChange={e => setAudioDevices(prev => prev.map((d, i) =>
                                            i === idx ? { ...d, user_name: e.target.value } : d
                                        ))}
                                        style={{ width: '100%' }}
                                    />
                                    <span style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-sm)' }}>{device.alsa_device}</span>
                                </span>
                                {/* Test (remove is now swipe-left) */}
                                <span style={{ display: 'flex', gap: 'var(--space-6)', flexShrink: 0 }}>
                                    <button
                                        className="btn"
                                        style={{ padding: 'var(--space-2) var(--space-10)', fontSize: 'var(--font-size-md)' }}
                                        onClick={() => handleAudioDeviceTest(device.alsa_device)}
                                        disabled={!!audioTestingId}
                                    >
                                        {audioTestingId === device.alsa_device ? '…' : t('serverconfig.test')}
                                    </button>
                                </span>
                            </SwipeRow>
                        );
                    })}

                    {audioTestError && (
                        <div style={{ padding: '0 var(--space-16) var(--space-8)', color: 'var(--danger)', fontSize: 'var(--font-size-md)' }}>
                            {audioTestError}
                        </div>
                    )}

                    <div className="drawer-item">
                        <button
                            className="btn btn-secondary"
                            onClick={handleScan}
                            disabled={scanning}
                        >
                            {scanning ? t('serverconfig.scanning') : t('serverconfig.scan')}
                        </button>
                    </div>

                    <div className="drawer-divider" />

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-8)' }}>
                        <span className="dim font-sm">{t('serverconfig.default_volume')}</span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-10)', width: '100%' }}>
                            <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                value={volume}
                                onChange={e => setVolume(Number(e.target.value))}
                                style={{ flex: 1 }}
                            />
                            <span style={{ minWidth: 28, textAlign: 'right', fontSize: 'var(--font-size-md)' }}>{volume}</span>
                        </span>
                        <button
                            className="btn btn-secondary"
                            style={{ padding: 'var(--space-2) var(--space-10)', fontSize: 'var(--font-size-md)' }}
                            disabled={!!audioTestingId}
                            onClick={() => {
                                const defaultDevice = audioDevices.find(d => d.id === defaultDeviceId);
                                handleAudioDeviceTest(defaultDevice?.alsa_device ?? null);
                            }}
                        >
                            {audioTestingId ? '…' : t('serverconfig.test')}
                        </button>
                    </div>

                    <div style={{ padding: '0 var(--space-16) var(--space-12)' }}>
                        <SectionError msg={audioError} />
                        <SaveRow dirty={audioDirty} saving={audioSaving} onSave={saveAudio} />
                    </div>
                </CollapseCard>

                {/* ── Home Location ────────────────────────────────────────── */}
                <CollapseCard title={t('serverconfig.home_location')} persistKey="serverconfig.location">

                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                        {t('serverconfig.location_hint')}
                    </div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('serverconfig.find_by_place')}</span>
                        <div style={{ display: 'flex', gap: 'var(--space-8)', width: '100%' }}>
                            <input
                                type="text"
                                style={{ flex: 1 }}
                                value={citySearch}
                                placeholder={t('serverconfig.place_placeholder')}
                                onChange={e => setCitySearch(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') handleCitySearch(); }}
                            />
                            <button
                                className="btn btn-secondary"
                                onClick={handleCitySearch}
                                disabled={citySearching || !citySearch.trim()}
                            >
                                {citySearching ? t('serverconfig.searching') : t('common.search')}
                            </button>
                        </div>
                    </div>

                    {cityResults != null && (
                        <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 'var(--space-4)' }}>
                            {cityResults.length === 0 ? (
                                <span className="dim font-sm">{t('serverconfig.no_places_found')}</span>
                            ) : cityResults.map((r, i) => (
                                <button
                                    key={i}
                                    className="btn btn-secondary"
                                    style={{ textAlign: 'left', whiteSpace: 'normal', justifyContent: 'flex-start' }}
                                    onClick={() => handlePickCity(r)}
                                >
                                    {r.label}
                                </button>
                            ))}
                        </div>
                    )}

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('serverconfig.latitude')}</span>
                        <input
                            type="number"
                            step="0.0001"
                            value={locationDraft.latitude}
                            placeholder={t('serverconfig.lat_placeholder')}
                            onChange={e => setLocationDraft(prev => ({ ...prev, latitude: e.target.value }))}
                        />
                    </div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('serverconfig.longitude')}</span>
                        <input
                            type="number"
                            step="0.0001"
                            value={locationDraft.longitude}
                            placeholder={t('serverconfig.lng_placeholder')}
                            onChange={e => setLocationDraft(prev => ({ ...prev, longitude: e.target.value }))}
                        />
                    </div>

                    {GEO_AVAILABLE && (
                    <div className="drawer-item">
                        <button className="btn btn-secondary" onClick={handleUseMyLocation} disabled={locating}>
                            {locating ? t('serverconfig.locating') : t('serverconfig.use_my_location')}
                        </button>
                    </div>
                    )}

                    <div style={{ padding: '0 var(--space-16) var(--space-12)' }}>
                        <SectionError msg={locationError} />
                        <SaveRow dirty={locationDirty} saving={locationSaving} onSave={saveLocation} />
                    </div>

                    {onOpenSpecialDates && (
                        <div className="drawer-item">
                            <button className="btn btn-secondary" onClick={onOpenSpecialDates}>
                                {t('serverconfig.special_dates_link')}
                            </button>
                        </div>
                    )}
                </CollapseCard>

                {/* ── Invites & Links ──────────────────────────────────────── */}
                <CollapseCard title={t('serverconfig.invites')} persistKey="serverconfig.invites">

                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                        {t('serverconfig.invites_hint')}
                    </div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('serverconfig.public_url')}</span>
                        <span className="font-md" style={{ wordBreak: 'break-all' }}>
                            {publicUrl || t('serverconfig.public_url_unknown')}
                        </span>
                    </div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('serverconfig.invite_expiry')}</span>
                        <input
                            type="number"
                            min={1}
                            value={inviteDraft.invite_expiry_days ?? ''}
                            onChange={e => setInviteDraft(prev => ({ ...prev, invite_expiry_days: e.target.value }))}
                        />
                    </div>

                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <span className="dim font-sm">{t('serverconfig.reset_expiry')}</span>
                        <input
                            type="number"
                            min={1}
                            value={inviteDraft.reset_expiry_hours ?? ''}
                            onChange={e => setInviteDraft(prev => ({ ...prev, reset_expiry_hours: e.target.value }))}
                        />
                    </div>

                    <div style={{ padding: '0 var(--space-16) var(--space-12)' }}>
                        <SectionError msg={inviteError} />
                        <SaveRow dirty={inviteDirty} saving={inviteSaving} onSave={saveInvite} />
                    </div>
                </CollapseCard>

                {/* ── Offline Device Alerts ────────────────────────────────── */}
                {policyDraft && (
                <CollapseCard title={t('serverconfig.offline_alerts')} persistKey="serverconfig.offline">

                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                        {t('serverconfig.offline_hint')}
                    </div>

                    {OFFLINE_TIERS.map(tier => (
                        <div key={tier.key}>
                            <div className="drawer-divider" />
                            <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 'var(--space-8)' }}>
                                <span className="font-md" style={{ color: tier.color }}>{t(tier.labelKey)}</span>
                                {['offline', 'recovered'].map(phase => (
                                    <div key={phase} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-16)' }}>
                                        <span className="dim font-sm" style={{ width: 90 }}>{t(`serverconfig.phase_${phase}`)}</span>
                                        {['email', 'audio'].map(channel => (
                                            <label key={channel} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={!!policyDraft[tier.key][phase][channel]}
                                                    onChange={e => setPolicyCell(tier.key, phase, channel, e.target.checked)}
                                                />
                                                <span className="font-sm">{t(`serverconfig.ch_${channel}`)}</span>
                                            </label>
                                        ))}
                                    </div>
                                ))}
                                {tier.key === 'critical' && (
                                    <label className="drawer-item drawer-item--spread" style={{ padding: 0 }}>
                                        <span className="font-sm">{t('serverconfig.override_quiet')}</span>
                                        <span className="toggle-switch">
                                            <input
                                                type="checkbox"
                                                checked={!!policyDraft.critical.bypass_quiet_hours}
                                                onChange={e => setPolicyDraft(prev => ({
                                                    ...prev,
                                                    critical: { ...prev.critical, bypass_quiet_hours: e.target.checked },
                                                }))}
                                            />
                                            <span className="toggle-slider" />
                                        </span>
                                    </label>
                                )}
                            </div>
                        </div>
                    ))}

                    <div style={{ padding: 'var(--space-12) var(--space-16)' }}>
                        <SectionError msg={policyError} />
                        <SaveRow dirty={policyDirty} saving={policySaving} onSave={savePolicy} />
                    </div>
                </CollapseCard>
                )}

                {/* ── Advanced ─────────────────────────────────────────────── */}
                {advancedDraft && (
                <CollapseCard title={t('serverconfig.advanced')} persistKey="serverconfig.advanced">

                    <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                        {t('serverconfig.advanced_hint')}
                    </div>

                    {/* General */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim" style={{ padding: 'var(--space-4) var(--space-16)' }}>{t('serverconfig.adv_general')}</div>
                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <FieldInfo labelKey="serverconfig.token_expiry" descKey="serverconfig.help_token_expiry" />
                        <input type="number" min={1} value={advancedDraft.session_token_expiry_days}
                            onChange={e => setAdvancedDraft(p => ({ ...p, session_token_expiry_days: e.target.value }))} />
                    </div>
                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <FieldInfo labelKey="serverconfig.override_default" descKey="serverconfig.help_override_default" />
                        <input type="number" min={0} value={advancedDraft.user_override_minutes}
                            onChange={e => setAdvancedDraft(p => ({ ...p, user_override_minutes: e.target.value }))} />
                    </div>
                    <label className="drawer-item drawer-item--spread">
                        <FieldInfo labelKey="serverconfig.watch_parallel" descKey="serverconfig.help_watch_parallel" className="" />
                        <span className="toggle-switch">
                            <input type="checkbox" checked={!!advancedDraft.watch_parallel}
                                onChange={e => setAdvancedDraft(p => ({ ...p, watch_parallel: e.target.checked }))} />
                            <span className="toggle-slider" />
                        </span>
                    </label>
                    {advancedDraft.watch_parallel && (
                        <div className="drawer-item" style={{ fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                            <span style={{ color: 'var(--warning-fg)', fontWeight: 'var(--font-weight-semibold)' }}>{t('common.warning')}</span>
                            {' '}
                            <span className="dim">{t('serverconfig.watch_execution_warning')}</span>
                        </div>
                    )}

                    {/* Health monitor */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim" style={{ padding: 'var(--space-4) var(--space-16)' }}>{t('serverconfig.adv_health')}</div>
                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <FieldInfo labelKey="serverconfig.adv_health_poll" descKey="serverconfig.help_health_poll" />
                        <input type="number" min={1} value={advancedDraft.health_poll_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, health_poll_seconds: e.target.value }))} />
                    </div>
                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <FieldInfo labelKey="serverconfig.adv_health_threshold" descKey="serverconfig.help_health_threshold" />
                        <input type="number" min={1} value={advancedDraft.health_fail_threshold}
                            onChange={e => setAdvancedDraft(p => ({ ...p, health_fail_threshold: e.target.value }))} />
                    </div>
                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <FieldInfo labelKey="serverconfig.adv_health_gateway" descKey="serverconfig.help_health_gateway" />
                        <input type="text" placeholder={t('serverconfig.adv_health_gateway_ph')} value={advancedDraft.health_gateway}
                            onChange={e => setAdvancedDraft(p => ({ ...p, health_gateway: e.target.value }))} />
                    </div>

                    {/* Telemetry */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim" style={{ padding: 'var(--space-4) var(--space-16)' }}>{t('serverconfig.adv_telemetry')}</div>
                    <label className="drawer-item drawer-item--spread">
                        <FieldInfo labelKey="serverconfig.adv_telemetry_enabled" descKey="serverconfig.help_telemetry_enabled" className="" />
                        <span className="toggle-switch">
                            <input type="checkbox" checked={!!advancedDraft.telemetry_enabled}
                                onChange={e => setAdvancedDraft(p => ({ ...p, telemetry_enabled: e.target.checked }))} />
                            <span className="toggle-slider" />
                        </span>
                    </label>
                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <FieldInfo labelKey="serverconfig.adv_telemetry_poll" descKey="serverconfig.help_telemetry_poll" />
                        <input type="number" min={1} value={advancedDraft.telemetry_poll_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, telemetry_poll_seconds: e.target.value }))} />
                    </div>

                    {/* Log maintenance */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim" style={{ padding: 'var(--space-4) var(--space-16)' }}>{t('serverconfig.adv_maintenance')}</div>
                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <FieldInfo labelKey="serverconfig.adv_maintenance_interval" descKey="serverconfig.help_maintenance_interval" />
                        <input type="number" min={1} value={advancedDraft.maintenance_interval_hours}
                            onChange={e => setAdvancedDraft(p => ({ ...p, maintenance_interval_hours: e.target.value }))} />
                    </div>
                    <label className="drawer-item drawer-item--spread">
                        <FieldInfo labelKey="serverconfig.adv_maintenance_run_on_start" descKey="serverconfig.help_maintenance_run_on_start" className="" />
                        <span className="toggle-switch">
                            <input type="checkbox" checked={!!advancedDraft.maintenance_run_on_start}
                                onChange={e => setAdvancedDraft(p => ({ ...p, maintenance_run_on_start: e.target.checked }))} />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    {/* Notifications */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim" style={{ padding: 'var(--space-4) var(--space-16)' }}>{t('serverconfig.adv_notifications')}</div>
                    <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-6)' }}>
                        <FieldInfo labelKey="serverconfig.adv_notif_suppress" descKey="serverconfig.help_notif_suppress" />
                        <input type="number" min={0} value={advancedDraft.notif_repeat_suppress_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, notif_repeat_suppress_seconds: e.target.value }))} />
                    </div>

                    <div style={{ padding: 'var(--space-12) var(--space-16)' }}>
                        <SectionError msg={advancedError} />
                        <SaveRow dirty={advancedDirty} saving={advancedSaving} onSave={saveAdvanced} />
                    </div>
                </CollapseCard>
                )}

                </>
                )}

            </main>

            <BottomSheet
                open={modelSheetOpen}
                title={t('serverconfig.select_voice_model')}
                options={piperModels.length > 0
                    ? piperModels.map(m => ({ value: m.path, label: m.name }))
                    : piperModelsLoading
                        ? [{ value: '__loading__', label: t('common.loading') }]
                        : [{ value: '__empty__', label: t('serverconfig.no_voice_models') }]
                }
                value={selectedModel?.path ?? null}
                onSelect={path => {
                    const m = piperModels.find(m => m.path === path);
                    if (m) setSelectedModel(m);
                    setModelSheetOpen(false);
                }}
                onClose={() => setModelSheetOpen(false)}
                showCancel
            />

            <BottomSheet
                open={scanSheetOpen}
                title={t('serverconfig.select_audio_device')}
                options={scanResults
                    .filter(d => !audioDevices.some(existing => existing.alsa_device === d.alsa_device))
                    .map(d => ({
                        value: d.alsa_device,
                        label: `${d.name}  (${d.alsa_device})`,
                    }))
                }
                value={null}
                onSelect={addScannedDevice}
                onClose={() => setScanSheetOpen(false)}
                showCancel
            />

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
        </Page>
    );
}
