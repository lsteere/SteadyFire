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
//   focus      — deep-link section to scroll to on open (e.g. 'bluetooth')

import { useState, useRef, useEffect, useId } from 'react';
import { COMMANDS, canRun, userCan, CAP, SWIPE_CANCEL_SECONDS_DEFAULT, STATE_VERIFY_HOLD_SECONDS_DEFAULT, STUCK_MINUTES_DEFAULT, FEATURES, featureOn, RETENTION_DAYS_DEFAULT, retentionDays } from '../../../shared/Shared.js';
import { repeatLimits } from '../../../shared/RoutineBlocks.js';
import { DEFAULT_START_SILENCE_MS } from '../../../shared/Audio.js';
import { useUser }             from '../context/UserContext.js';
import Page                    from '../parts/page.jsx';
import { RestartBadge, SectionError, SaveRow, CommandFixBox, sudoersSetupCmd } from '../parts/configComponents.jsx';
import BottomSheet             from '../parts/bottomSheet.jsx';
import SwipeRow           from '../parts/swipeRow.jsx';
import CollapseCard            from '../parts/collapseCard.jsx';
import ModalConfirm            from '../parts/modalConfirm.jsx';
import Gate                    from '../parts/gate.jsx';
import PasswordInput           from '../parts/passwordInput.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import { DeleteIcon }          from '../utils/Icons.jsx';
import { subsystemRoute }      from '../utils/subsystemRoutes.js';
import SubsystemStatusStrip    from '../parts/subsystemStatusStrip.jsx';
import { useSystemStatus }     from '../hooks/useSystemStatus.js';
import { formatBytes }         from '../utils/display.js';
import { appliedAdapter, isAdapterDirty, isAdapterActive } from '../parts/bluetoothAdapter.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }                from '../context/I18nContext.jsx';
import { loadString, saveString } from '../utils/localPrefs.js';
import { NAME as BRAND, REPO } from '../../../shared/Brand.js';

// The IANA zone list, built once on first use. ~400 entries and constant for
// the life of the tab, so it is not worth rebuilding per render — and not worth
// the Intl call at module load either, since most visits never open the picker.
let _tzOptions = null;
function getTimezoneOptions() {
    if (!_tzOptions) {
        _tzOptions = Intl.supportedValuesOf('timeZone').map(tz => ({ value: tz, label: tz }));
    }
    return _tzOptions;
}

// Browser geolocation is only exposed in a secure context (HTTPS or localhost).
// Over plain HTTP the "Use My Location" button is a dead end, so hide it there.
const GEO_AVAILABLE =
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    !!navigator.geolocation;

// The three power actions, in ascending order of how hard they are to undo:
// restart drops a socket, reboot takes the machine away for a minute, shutdown
// ends it until a person is physically present. `word` is set only on the last
// one — it makes ModalConfirm demand the word be typed, which is friction worth
// spending exactly where a mis-tap costs a walk to the Pi and nowhere else.
//
// One table because the three differ only in these fields; three copies of the
// same button/confirm/status plumbing is how they drift apart.
const POWER_ACTIONS = [
    {
        action:  'restart',
        command: COMMANDS.SYSTEM_RESTART,
        label:   'serverconfig.power_restart',
        desc:    'serverconfig.power_restart_desc',
        title:   'serverconfig.power_restart_title',
        body:    'serverconfig.power_restart_body',
        done:    'serverconfig.power_restarting',
        danger:  false,
    },
    {
        action:  'reboot',
        command: COMMANDS.SYSTEM_REBOOT,
        label:   'serverconfig.power_reboot',
        desc:    'serverconfig.power_reboot_desc',
        title:   'serverconfig.power_reboot_title',
        body:    'serverconfig.power_reboot_body',
        done:    'serverconfig.power_rebooting',
        danger:  true,
    },
    {
        action:  'shutdown',
        command: COMMANDS.SYSTEM_SHUTDOWN,
        label:   'serverconfig.power_shutdown',
        desc:    'serverconfig.power_shutdown_desc',
        title:   'serverconfig.power_shutdown_title',
        body:    'serverconfig.power_shutdown_body',
        done:    'serverconfig.power_off',
        danger:  true,
        word:    'serverconfig.power_shutdown_word',
    },
];

// ---- Helpers ----------------------------------------------------------------

function UpdateBadge({ version }) {
    const { t } = useT();
    return (
        <span className="badge-warning">
            {t('matter.update_available', { version })}
        </span>
    );
}

// Inline test-result error (email/TTS test buttons). minWidth:0 lets it shrink
// inside a flex row and overflowWrap breaks long unbreakable strings (paths and
// URLs like http://127.0.0.1:5000) so the message never runs off the right edge.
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
        <span className={className} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
            {t(labelKey)}
            <HelpButton title={t(labelKey)}>
                <HelpBody lead={t(descKey)} />
            </HelpButton>
        </span>
    );
}

// Every feature switch as a boolean — absent reads ON (see FEATURES).
function featuresFromConfig(c) {
    return Object.fromEntries(FEATURES.map(k => [k, featureOn(c?.features, k)]));
}

// A label + switch row. The association is EXPLICIT (htmlFor/id) and has to
// stay that way: a <label> forwards a click to its FIRST labelable descendant,
// and FieldInfo's ⓘ is a <button> — labelable, and earlier in the row than the
// checkbox. Implicit wrapping made every tap on the switch open the help sheet
// instead of toggling it.
function ToggleRow({ labelKey, descKey, checked, onChange, disabled = false }) {
    const id = useId();
    return (
        <label className="drawer-item drawer-item--spread" htmlFor={id}>
            <FieldInfo labelKey={labelKey} descKey={descKey} className="" />
            <span className="toggle-switch">
                <input id={id} type="checkbox" checked={checked} onChange={onChange} disabled={disabled} />
                <span className="toggle-slider" />
            </span>
        </label>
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
            <div className="row gap-md">
                <span className="font-md flex-1 dim">
                    {isSet ? t('matter.set_masked') : t('matter.not_set')}
                </span>
                <button
                    className="btn btn-secondary font-md py-xs px-md"
                    onClick={() => { setDraft(''); setError(''); setChanging(true); }}
                >
                    {isSet ? t('matter.change') : t('matter.set')}
                </button>
            </div>
        );
    }

    return (
        <div className="col gap-sm">
            <div className="row">
                <PasswordInput
                    value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && draft) handleSave(); }}
                    autoFocus
                    className="flex-1"
                />
                <button
                    className="btn btn-primary font-md py-xs px-md"
                    onClick={handleSave}
                    disabled={saving || !draft}
                >
                    {saving ? '…' : t('common.save')}
                </button>
                <button
                    className="btn btn-secondary font-md py-xs px-md"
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

// Flatten the "advanced" tuning groups into one editable draft. Numeric
// fields are strings for the <input type=number> controls; booleans stay
// boolean. Mirrors config.health / telemetry / notification_defaults and the rest.
function advancedFromConfig(c) {
    return {
        session_token_expiry_days:  String(c?.session?.token_expiry_days ?? 90),
        user_override_minutes:      String(Math.round((c?.user_override_default_seconds ?? 0) / 60)),
        swipe_cancel_seconds:       String(c?.swipe_cancel_seconds ?? SWIPE_CANCEL_SECONDS_DEFAULT),
        verify_hold_seconds:        String(c?.state_verification_hold_seconds ?? STATE_VERIFY_HOLD_SECONDS_DEFAULT),
        watch_parallel:             (c?.watches?.execution_mode ?? 'parallel') === 'parallel',
        health_poll_seconds:        String(c?.health?.poll_seconds        ?? 30),
        health_fail_threshold:      String(c?.health?.fail_threshold      ?? 2),
        health_gateway:             c?.health?.gateway ?? '',
        telemetry_enabled:          c?.telemetry?.enabled === true,
        telemetry_poll_seconds:     String(c?.telemetry?.poll_seconds     ?? 900),
        debug_logging:              c?.logging?.debug === true,
        notif_repeat_suppress_seconds:
            String(c?.notification_defaults?.repeat_suppress_seconds ?? 300),
        routines_stuck_minutes:     String(c?.routines?.stuck_minutes ?? STUCK_MINUTES_DEFAULT),
        max_repeat_times:           String(repeatLimits(c?.routines).times),
        max_repeat_seconds:         String(repeatLimits(c?.routines).seconds),
        discovery_enabled:          c?.discovery?.enabled !== false,   // default ON
        discovery_poll_seconds:     String(c?.discovery?.poll_seconds ?? 60),
    };
}

// The Data Retention card's draft: days per log table (config.retention_days)
// plus the sweep that applies them (config.maintenance). Strings for the number
// inputs, as above.
function retentionFromConfig(c) {
    return {
        days: Object.fromEntries(Object.entries(retentionDays(c?.retention_days))
            .map(([table, n]) => [table, String(n)])),
        interval_hours: String(c?.maintenance?.interval_hours ?? 6),
        run_on_start:   c?.maintenance?.run_on_start ?? true,
    };
}

// ---- Main component ---------------------------------------------------------

// One RAM or disk row on the System card. The percentage is used over
// used + available — for RAM that is used over total; for disk it is `df`'s Use%,
// which leaves out the blocks only root may write.
function ResourceLine({ figures, lineKey }) {
    const { t } = useT();
    const { total, used, available } = figures;
    const percent = Math.round(100 * used / ((used + available) || 1));
    return (
        <div>
            <div className="font-md">
                {t(lineKey, { used: formatBytes(used), total: formatBytes(total), percent })}
            </div>
            <div className="font-md">
                {t('matter.available_line', { available: formatBytes(available) })}
            </div>
        </div>
    );
}

export default function ServerConfigPage({ open, send, onClose, onOpenSpecialDates, onOpenSecurityPolicy, onOpenSeverityColors, onOpenDeviceCatalog, onOpenSubsystem, onOpenCid, focus = null, navGuardRef, active }) {
    const { user } = useUser();
    const { t } = useT();

    // Deep-link focus. The `focus` prop arms a section once, when the page is
    // pushed; tapping a monitor icon for a section on THIS page re-arms it with
    // a fresh token so the same target scrolls again (see useFocusTarget).
    const focusSeq = useRef(0);
    const [focusKey, setFocusKey] = useState(focus ? `${focus}#0` : null);
    const requestFocus  = (section) => setFocusKey(`${section}#${++focusSeq.current}`);
    const focusTokenFor = (section) => (focusKey?.startsWith(`${section}#`) ? focusKey : null);

    // Subsystem monitor deep links. Several subsystems are configured on THIS
    // page, so those scroll in place rather than pushing a second copy of Server
    // Config over the one already open; everything else routes through the app.
    //
    // ⚠ WHICH ONES IS DERIVED, not listed here. This used to name bluetooth and
    // local_audio by hand, so a subsystem whose card lives on this page reached
    // it only if it had been added in both places — and the route table is
    // already the thing that knows a destination is a section of this page.
    const handleOpenSubsystem = (key) => {
        const Route_ = subsystemRoute(key);
        if (Route_?.page === 'server_config' && Route_.focus) requestFocus(Route_.focus);
        else onOpenSubsystem?.(key);
    };

    const [loading,   setLoading]   = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [configRef, setConfigRef] = useState(null);
    const [envFlags,  setEnvFlags]  = useState({ email_password_is_set: false, db_password_is_set: false, debug_forced_by_env: false });
    // The System Monitor's tick. The strip renders most of it; the System card
    // reads `host` (RAM and disk) from the same answer, so both update together.
    const systemStatus = useSystemStatus(send, open && active);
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
    const [locationDraft, setLocationDraft] = useState({ latitude: '', longitude: '', timezone: '' });
    // Advanced card: session, user-override, watch mode, health, telemetry,
    // notification tuning — one flat draft, one save.
    const [advancedDraft, setAdvancedDraft] = useState(null);
    const [retentionDraft, setRetentionDraft] = useState(null);
    const [featuresDraft, setFeaturesDraft] = useState(null);

    // Saving + error state per section
    const [dbSaving,      setDbSaving]      = useState(false);
    const [emailSaving,   setEmailSaving]   = useState(false);
    const [ttsSaving,     setTtsSaving]     = useState(false);
    const [audioSaving,   setAudioSaving]   = useState(false);
    const [networkSaving, setNetworkSaving] = useState(false);
    const [inviteSaving,  setInviteSaving]  = useState(false);
    const [locationSaving, setLocationSaving] = useState(false);
    // The zone is the one field in this card that cannot be swapped live — the
    // server restarts to apply it (see Config.write), so this card gets the same
    // badge the ports card has.
    const [locationRestarting, setLocationRestarting] = useState(false);
    const [advancedSaving, setAdvancedSaving] = useState(false);
    const [retentionSaving, setRetentionSaving] = useState(false);
    const [featuresSaving, setFeaturesSaving] = useState(false);

    const [dbError,      setDbError]      = useState('');
    const [emailError,   setEmailError]   = useState('');
    const [ttsError,     setTtsError]     = useState('');
    const [audioError,   setAudioError]   = useState('');
    const [networkError, setNetworkError] = useState('');
    const [inviteError,  setInviteError]  = useState('');
    const [locationError, setLocationError] = useState('');
    const [advancedError, setAdvancedError] = useState('');
    const [featuresError, setFeaturesError] = useState('');
    const [retentionError, setRetentionError] = useState('');
    const [locating,      setLocating]      = useState(false);  // browser geolocation in progress
    const [citySearch,    setCitySearch]    = useState('');     // free-text place query
    const [cityResults,   setCityResults]   = useState(null);   // null = not searched; [] = no matches
    const [citySearching, setCitySearching] = useState(false);  // server geocode in progress
    const [tzPickerOpen,  setTzPickerOpen]  = useState(false);  // searchable IANA zone list
    const [tzResolving,   setTzResolving]   = useState(false);  // server coords→zone lookup

    // Restart-in-progress messages
    const [dbRestarting,      setDbRestarting]      = useState(false);
    const [networkRestarting, setNetworkRestarting] = useState(false);

    // Bluetooth — host BLE radio. The adapter list + per-adapter UP/DOWN are
    // host-truth (SYSTEM_BT_INFO_GET). Applying is delegated to the BLE consumer
    // (matterjs-server today), which restarts and so needs a NOPASSWD systemctl
    // rule; `btSetup` carries the deployment paths for the one-time setup helper.
    const [osUser,      setOsUser]      = useState(null);
    const [sudoersRule, setSudoersRule] = useState(null);  // server-composed NOPASSWD line
    const [btSetup,    setBtSetup]    = useState(null);  // { envFile, service } | null
    const [btAdapters, setBtAdapters] = useState(null);  // null = not loaded yet
    const [btAdapter,  setBtAdapter]  = useState(null);  // selected hci id (null = none yet)
    const [btSaving,   setBtSaving]   = useState(false);
    const [btError,    setBtError]    = useState('');
    const [btSetupErr, setBtSetupErr] = useState(false); // service not wired for env file
    // What is actually stopping BLE from working, from the server's health probe
    // — shown WITHOUT waiting for a failed save, because the worst gap (no raw
    // radio access) makes discovery return empty rather than error, so there is
    // never a failure to react to. See shared/CommissionReadiness.js.
    const [btGaps,     setBtGaps]     = useState([]);
    const [btPermErr,  setBtPermErr]  = useState(false);

    // The repair line for any PERMISSION_DENIED — Bluetooth apply, reboot or
    // shutdown. See sudoersSetupCmd for why the rule comes from the server.
    const sudoSetupCmd = sudoersSetupCmd(sudoersRule, osUser);

    // Power — restart the server, reboot or shut down the machine.
    const [powerConfirm, setPowerConfirm] = useState(null); // 'restart' | 'reboot' | 'shutdown' | null
    const [powerStatus,  setPowerStatus]  = useState(null); // action that was accepted
    const [powerError,   setPowerError]   = useState('');
    const [powerPermErr, setPowerPermErr] = useState(false);

    // Email test
    const [emailTestStatus, setEmailTestStatus] = useState(null); // null | 'sending' | 'ok' | 'error'
    const [emailTestError,  setEmailTestError]  = useState(null);
    const [emailTestSentTo, setEmailTestSentTo] = useState(null);

    // TTS test
    const [ttsTestText,   setTtsTestText]   = useState(() =>
        loadString('tts_test_phrase', `${BRAND} notification system is working.`)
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

    // config id -> is that speaker still plugged in. From the SERVER, which
    // holds the one membership test (Local.isEndpointAvailable) — diffing
    // scanResults against audioDevices here would be a second copy of it, free
    // to say a speaker is fine while the adapter has it marked missing.
    //
    // ⚠ Deliberately NOT merged into `audioDevices`. That array is saved
    // straight back to config.json, so a derived flag riding inside it would be
    // written out as a setting.
    const [outputPresent, setOutputPresent] = useState({});

    // Load config each time the page opens
    useEffect(() => {
        if (!open) return;

        setLoading(true);
        setLoadError(null);
        setDbRestarting(false);
        setNetworkRestarting(false);
        setLocationRestarting(false);
        setBtAdapters(null); setBtError(''); setBtSetupErr(false); setBtPermErr(false);
        setPowerConfirm(null); setPowerStatus(null); setPowerError(''); setPowerPermErr(false);
        send(COMMANDS.SYSTEM_BT_INFO_GET)
            .then(r => {
                setBtAdapters(r.adapters || []);
                // Preselect the first radio actually present when nothing has
                // been applied yet, so the Apply button is reachable on a
                // single-adapter host without hunting for it.
                setBtAdapter(prev => prev ?? r.adapters?.[0]?.hci_id ?? null);
                setBtSetup(r.setup ?? null);
                setBtGaps(r.gaps || []);
            })
            .catch(() => { setBtAdapters([]); setBtGaps([]); });

        send(COMMANDS.SYSTEM_CONFIG_GET)
            .then(result => {
                const c = result.config;

                // Deep-clone for dirty comparison
                setConfigRef(JSON.parse(JSON.stringify(c)));
                setEnvFlags({
                    email_password_is_set: result.email_password_is_set,
                    db_password_is_set:    result.db_password_is_set,
                    debug_forced_by_env:   result.debug_forced_by_env,
                });
                setOsUser(result.os_user ?? null);
                setSudoersRule(result.sudoers_rule ?? null);
                // The DRAFT selection, which may legitimately default to the
                // first adapter so a fresh install has something to apply. The
                // APPLIED value is a different question and must never default
                // (btApplied) — conflating the two is what hid the Apply button.
                //
                // ⚠ Falls back to whatever the adapter load preselected, NOT to
                // 0: these two requests race, and 0 is a guess that a host with
                // only hci1 gets wrong.
                setBtAdapter(prev => appliedAdapter(c) ?? prev);
                setSysInfo({
                    appVersion:      result.app_version          ?? null,
                    latestVersion:   result.app_latest_version   ?? null,
                    updateAvailable: result.app_update_available ?? false,
                    schemaVersion:   result.schema_version       ?? null,
                    // AGPL s13 source link — a fork running modified code points
                    // this at its own repo via update_check.repo.
                    sourceRepo:      c.update_check?.repo ?? REPO,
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
                // A missing speaker is worth knowing about WITHOUT pressing
                // Scan — the whole failure is that nobody goes looking. Silent
                // on error: an unreadable probe leaves every row unmarked,
                // which reads as "fine", and guessing "missing" from a failed
                // request would flag every speaker on a transient.
                readOutputs().catch(() => {});
                setVolume(c.default_volume ?? 80);
                setNetworkDraft({ port: c.port ?? 8080, pwaPort: c.pwaPort ?? 8443 });
                setInviteDraft({
                    invite_expiry_days: String(c.invite?.invite_expiry_days ?? 7),
                    reset_expiry_hours: String(c.invite?.reset_expiry_hours ?? 24),
                });
                setPublicUrl(result.public_url_effective ?? '');
                setAdvancedDraft(advancedFromConfig(c));
                setRetentionDraft(retentionFromConfig(c));
                setFeaturesDraft(featuresFromConfig(c));
                setLocationDraft({
                    latitude:  c.location?.latitude  != null ? String(c.location.latitude)  : '',
                    longitude: c.location?.longitude != null ? String(c.location.longitude) : '',
                    // Always a real zone: SYSTEM_CONFIG_GET fills in the one in
                    // force when config.json names none.
                    timezone:  c.location?.timezone ?? '',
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

    const advancedDirty = configRef !== null && advancedDraft !== null
        && JSON.stringify(advancedDraft) !== JSON.stringify(advancedFromConfig(configRef));

    const featuresDirty = configRef !== null && featuresDraft !== null
        && JSON.stringify(featuresDraft) !== JSON.stringify(featuresFromConfig(configRef));

    const retentionDirty = configRef !== null && retentionDraft !== null
        && JSON.stringify(retentionDraft) !== JSON.stringify(retentionFromConfig(configRef));
    const locationDirty = configRef !== null && (
        (locationDraft.latitude  ?? '') !== (configRef.location?.latitude  != null ? String(configRef.location.latitude)  : '') ||
        (locationDraft.longitude ?? '') !== (configRef.location?.longitude != null ? String(configRef.location.longitude) : '') ||
        (locationDraft.timezone  ?? '') !== (configRef.location?.timezone  ?? '')
    );

    // Moving the coordinates re-arms the sun times in place; changing the ZONE
    // restarts. Separated so the badge only warns about the field that earns it.
    const locationTzDirty = configRef !== null
        && (locationDraft.timezone ?? '') !== (configRef.location?.timezone ?? '');

    // ---- Unsaved-changes guard ----------------------------------------------
    // Saving stays per-card (each section is its own transaction — restart-class
    // changes must not batch with trivial ones), but leaving the page with ANY
    // section dirty prompts before the drafts are lost.

    const anyDirty = dbDirty || emailDirty || ttsDirty || audioDirty
        || networkDirty || inviteDirty
        || locationDirty || advancedDirty || featuresDirty || retentionDirty;
    // Unsaved-changes guard. Gated on `active`, not just `open`: the Matter/
    // YoLink sub-pages push on top, and this page must release the shared guard
    // while they're up — the hook takes `active` for exactly that.
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty: anyDirty, onClose,
        bodyKey: 'serverconfig.discard_body',
    });

    // The adapter actually in force, or null if none ever was. Derived ONCE and
    // read everywhere — the card's badge, its row highlight and its Apply button
    // all have to agree about whether anything has been applied, and they did
    // not when each re-derived it with its own `?? 0`. See _bluetoothAdapter.js.
    const btApplied = appliedAdapter(configRef);
    const btDirty   = configRef !== null && isAdapterDirty(btAdapter, btApplied);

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

    // ---- Power --------------------------------------------------------------

    // Success here means "accepted and permitted", not "finished" — the server
    // is about to stop answering, so there is no completion to wait for. The
    // buttons stay disabled afterwards rather than resetting: re-arming a
    // shutdown button on a page whose server is already going down would only
    // ever produce a confusing failure.
    async function runPower(spec) {
        setPowerConfirm(null);
        setPowerError(''); setPowerPermErr(false);
        try {
            await send(spec.command);
            setPowerStatus(spec);
        } catch (e) {
            if (e.message === 'PERMISSION_DENIED') setPowerPermErr(true);
            else setPowerError(e.message || t('serverconfig.power_failed'));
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
            // ⚠ A NUMBER FIELD HANDS BACK A STRING, and this array is written
            // straight into config.json — a file a human also edits by hand, so
            // it must not accumulate "500" where every other value is 500.
            // Cleared, negative and unparseable all mean no pad. Written back to
            // state as well as sent: leaving the string in the draft would leave
            // the card permanently dirty against the numbers it just saved.
            const Devices_ = audioDevices.map(d => ({
                ...d,
                start_silence_ms: Math.max(0, Math.round(Number(d.start_silence_ms)) || 0),
            }));
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: {
                audio_devices:        Devices_,
                default_audio_device: defaultDeviceId,
                default_volume:       volume,
            }});
            setAudioDevices(Devices_);
            setConfigRef(prev => ({
                ...prev,
                audio_devices:        JSON.parse(JSON.stringify(Devices_)),
                default_audio_device: defaultDeviceId,
                default_volume:       volume,
            }));
        } catch (e) { setAudioError(e.message || t('common.save_failed')); }
        finally { setAudioSaving(false); }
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
            // Only sent when it actually changed: the server restarts on a new
            // zone, and re-saving the coordinates must not take the house down
            // for a value nobody touched.
            const tz_changed = (locationDraft.timezone ?? '') !== (configRef.location?.timezone ?? '');
            if (tz_changed) location_patch.timezone = locationDraft.timezone;

            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { location: location_patch } });
            setConfigRef(prev => ({ ...prev, location: { ...prev.location, ...location_patch } }));
            if (tz_changed) setLocationRestarting(true);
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
                // ⚠ Spread, not replace: this card carries a third field now,
                // and an object literal here silently blanked the timezone.
                setLocationDraft(prev => ({
                    ...prev,
                    latitude:  pos.coords.latitude.toFixed(4),
                    longitude: pos.coords.longitude.toFixed(4),
                }));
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

    // Fill the timezone draft from a pair of coordinates.
    //
    // ★ ONE resolver, both callers: picking a geocoded place and pressing the
    // button beside the hand-typed fields. It fills the DRAFT and nothing else —
    // the zone still takes a Save, and that Save restarts the server, so this
    // must never be something a coordinate change does on its own.
    //
    // ⚠ A failure LEAVES THE ZONE ALONE. The house may have no internet (a
    // supported state), and a lookup that blanked the field on the way past
    // would turn "I could not reach the service" into "your schedules now run on
    // no stated clock". The zone in the draft is always a real zone; the worst a
    // failure can do is leave the one already there.
    async function resolveTimezone(latitude, longitude) {
        setTzResolving(true);
        try {
            const { timezone } = await send(COMMANDS.SYSTEM_TIMEZONE_AT, { latitude, longitude });
            if (timezone) setLocationDraft(prev => ({ ...prev, timezone }));
        } catch (e) {
            setLocationError(e.message || t('serverconfig.timezone_lookup_failed'));
        } finally {
            setTzResolving(false);
        }
    }

    // Derive the zone from whatever coordinates are in the draft right now —
    // the hand-typed path, where nothing was geocoded to derive it from.
    function handleDeriveTimezone() {
        const lat = parseFloat(locationDraft.latitude);
        const lon = parseFloat(locationDraft.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            setLocationError(t('serverconfig.timezone_needs_coords'));
            return;
        }
        setLocationError('');
        resolveTimezone(lat, lon);
    }

    // Pick a geocoded candidate — fill the lat/lon draft (still needs Save).
    function handlePickCity(result) {
        setLocationDraft(prev => ({
            ...prev,
            latitude:  String(result.latitude),
            longitude: String(result.longitude),
        }));
        setCityResults(null);
        setCitySearch('');
        // Naming the place answers both halves of "where is this house" — the
        // user should not then have to find their own zone in a list of ~400.
        resolveTimezone(result.latitude, result.longitude);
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
                // Floor at 1: 0 would be a swipe that deletes with no way back.
                swipe_cancel_seconds:
                    Math.max(1, parseInt(d.swipe_cancel_seconds, 10) || SWIPE_CANCEL_SECONDS_DEFAULT),
                // 0 is allowed: the first matching report confirms the command.
                state_verification_hold_seconds: (() => {
                    const n = parseInt(d.verify_hold_seconds, 10);
                    return Number.isFinite(n) && n >= 0 ? n : STATE_VERIFY_HOLD_SECONDS_DEFAULT;
                })(),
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
                logging: {
                    debug: !!d.debug_logging,
                },
                notification_defaults: {
                    repeat_suppress_seconds:
                        Math.max(0, parseInt(d.notif_repeat_suppress_seconds, 10) || 0),
                },
                // Floor at 1: a limit of 0 would be a Repeat that cannot be saved.
                routines: {
                    stuck_minutes:      Math.max(1, parseInt(d.routines_stuck_minutes, 10) || STUCK_MINUTES_DEFAULT),
                    max_repeat_times:   Math.max(1, parseInt(d.max_repeat_times, 10)   || repeatLimits(null).times),
                    max_repeat_seconds: Math.max(1, parseInt(d.max_repeat_seconds, 10) || repeatLimits(null).seconds),
                },
                discovery: {
                    enabled:      !!d.discovery_enabled,
                    // Floor at 10s: the mDNS browse is a ~3s one-shot, so polling
                    // faster would stack overlapping scans.
                    poll_seconds: Math.max(10, parseInt(d.discovery_poll_seconds, 10) || 60),
                },
            };
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch });
            setConfigRef(prev => ({
                ...prev,
                session:                       { ...prev.session, ...patch.session },
                user_override_default_seconds: patch.user_override_default_seconds,
                swipe_cancel_seconds:          patch.swipe_cancel_seconds,
                state_verification_hold_seconds: patch.state_verification_hold_seconds,
                watches:                       { ...prev.watches, ...patch.watches },
                health:                        { ...prev.health, ...patch.health },
                telemetry:                     { ...prev.telemetry, ...patch.telemetry },
                logging:                       { ...prev.logging, ...patch.logging },
                notification_defaults:         { ...prev.notification_defaults, ...patch.notification_defaults },
                routines:                      { ...prev.routines, ...patch.routines },
                discovery:                     { ...prev.discovery, ...patch.discovery },
            }));
        } catch (e) { setAdvancedError(e.message || t('common.save_failed')); }
        finally { setAdvancedSaving(false); }
    }

    async function saveRetention() {
        setRetentionSaving(true); setRetentionError('');
        try {
            const d = retentionDraft;
            const patch = {
                // A blank or 0 falls back to the default rather than emptying
                // the table at the next sweep — retentionDays is the same rule
                // the sweep reads with.
                retention_days: retentionDays(Object.fromEntries(
                    Object.entries(d.days).map(([table, v]) => [table, parseInt(v, 10)]))),
                maintenance: {
                    interval_hours: Math.max(1, parseInt(d.interval_hours, 10) || 6),
                    run_on_start:   !!d.run_on_start,
                },
            };
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch });
            setConfigRef(prev => ({
                ...prev,
                retention_days: patch.retention_days,
                maintenance:    { ...prev.maintenance, ...patch.maintenance },
            }));
            // Re-seed so a blank field shows the default it was saved as.
            setRetentionDraft(retentionFromConfig({ ...configRef, ...patch }));
        } catch (e) { setRetentionError(e.message || t('common.save_failed')); }
        finally { setRetentionSaving(false); }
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

    async function saveFeatures() {
        setFeaturesSaving(true); setFeaturesError('');
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { features: featuresDraft } });
            setConfigRef(prev => ({ ...prev, features: { ...featuresDraft } }));
        } catch (e) { setFeaturesError(e.message || t('common.save_failed')); }
        finally { setFeaturesSaving(false); }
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
            // No sound named on purpose: this button tests a SPEAKER, and the
            // server plays its configured default. A name here would be a
            // second place a sound is spelled, which is how it came to be
            // spelled wrong.
            await send(COMMANDS.NOTIFICATION_TEST, {
                channel_type: 'audio',
                volume,
                ...(alsa_device ? { alsa_device } : {}),
            });
        } catch (e) {
            setAudioTestError(`${alsa_device ?? 'default'}: ${e.message}`);
        } finally {
            setAudioTestingId(null);
        }
    }

    // The one call that answers both "what could I add" and "is what I have
    // still there". Scan opens the sheet with it; the page load just reads the
    // presence half. Two callers, one answer — the alternative was a second
    // request whose reply could disagree with this one.
    async function readOutputs() {
        const result = await send(COMMANDS.SYSTEM_APLAY_ENUMERATE);
        setScanResults(result.devices || []);
        setOutputPresent(Object.fromEntries(
            (result.configured || []).map(c => [c.id, c.present !== false])));
        return result;
    }

    async function handleScan() {
        setScanning(true);
        try {
            await readOutputs();
            setScanSheetOpen(true);
        } catch (e) { setAudioError(e.message || t('serverconfig.scan_failed')); }
        finally { setScanning(false); }
    }

    // One definition of removing a speaker, called by both the row's Remove
    // button and its swipe.
    //
    // Clearing the default when it was this device is the part that matters: a
    // default_audio_device pointing at an output that no longer exists resolves
    // to no annunciator and no config device, so an alert action that names no
    // device of its own has nowhere to sound. (Null is the safe direction —
    // _sendAudio then falls back to every configured device rather than none.)
    // Staged like every other edit on this card; nothing leaves until Save.
    function removeAudioDevice(idx) {
        const gone = audioDevices[idx];
        setAudioDevices(prev => prev.filter((_, i) => i !== idx));
        if (gone && gone.id === defaultDeviceId) setDefaultDeviceId(null);
    }

    function addScannedDevice(alsa_device) {
        const found = scanResults.find(d => d.alsa_device === alsa_device);
        if (!found) return;
        setAudioDevices(prev => [...prev, {
            id:               alsa_device,
            name:             found.name,
            user_name:        found.name,
            alsa_device:      found.alsa_device,
            // Padded from the start rather than at 0 — see DEFAULT_START_SILENCE_MS.
            // The row below it is where the admin tunes it by ear.
            start_silence_ms: DEFAULT_START_SILENCE_MS,
        }]);
        setScanSheetOpen(false);
    }

    // ---- Render -------------------------------------------------------------

    return (
        <Page open={open} title={t('serverconfig.title')} onClose={onClose}>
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

                {/* ── System ───────────────────────────────────────────────── */}
                {sysInfo.appVersion && (
                    <div className="card">
                        <div className="drawer-section-title font-lg dim">{t('matter.system_section')}</div>
                        <div className="drawer-item drawer-item--stack">
                            {/* Each pair is one block, so the stack's gap falls
                                BETWEEN groups rather than inside one. */}
                            <div>
                                <div className="font-md row wrap">
                                    {t('matter.version_line', { app: sysInfo.appVersion })}
                                    {sysInfo.updateAvailable && <UpdateBadge version={sysInfo.latestVersion} />}
                                </div>
                                <div className="font-md">
                                    {t('matter.schema_line', { schema: sysInfo.schemaVersion })}
                                </div>
                            </div>
                            {sysInfo.updateAvailable && (
                                <span className="font-md dim">
                                    {t('matter.app_update_hint')}
                                </span>
                            )}
                            {/* Blank until the first tick answers. */}
                            {systemStatus?.host && (<>
                                <ResourceLine figures={systemStatus.host.memory} lineKey="matter.ram_line" />
                                {systemStatus.host.disk
                                    ? <ResourceLine figures={systemStatus.host.disk} lineKey="matter.disk_line" />
                                    : <span className="font-md dim">{t('matter.disk_unreadable')}</span>}
                            </>)}
                            {/* AGPL s13: remote users must be offered the source.
                                mt-md on top of the stack's gap is one blank line. */}
                            <span className="font-md dim mt-md">
                                {t('matter.license_line')}{' '}
                                <a
                                    href={`https://github.com/${sysInfo.sourceRepo}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-accent"
                                >
                                    {t('matter.source_link')}
                                </a>
                            </span>
                        </div>
                    </div>
                )}

                {/* ── Power ────────────────────────────────────────────────── */}
                {/* Directly under System: both are about this machine rather than
                    about configuring anything, so they read as a pair. Collapsed
                    like the rest, so a shutdown button is never one stray tap
                    away — it takes opening the card first, and then the confirm. */}
                {POWER_ACTIONS.some(p => canRun(user, p.command)) && (
                <CollapseCard title={t('serverconfig.power')} persistKey="serverconfig.power">

                    <div className="drawer-item font-md dim">
                        {t('serverconfig.power_hint')}
                    </div>

                    {POWER_ACTIONS.map(spec => (
                        <Gate key={spec.action} run={spec.command}>
                            <div className="drawer-item drawer-item--stack">
                                <button
                                    className={`btn ${spec.danger ? 'btn-danger' : 'btn-secondary'} font-md py-xs px-lg`}
                                    style={{ alignSelf: 'flex-start' }}
                                    onClick={() => setPowerConfirm(spec)}
                                    disabled={!!powerStatus}
                                >
                                    {t(spec.label)}
                                </button>
                                <span className="font-md dim">{t(spec.desc)}</span>
                            </div>
                        </Gate>
                    ))}

                    <div className="col py-md px-lg">
                        {powerStatus && (
                            <span className="text-warning font-md">{t(powerStatus.done)}</span>
                        )}
                        <SectionError msg={powerError} />
                        {powerPermErr && (
                            <CommandFixBox
                                msg={t('serverconfig.power_perm_denied')}
                                commands={[sudoSetupCmd]}
                            />
                        )}
                    </div>
                </CollapseCard>
                )}

                {/* ── System Monitor ───────────────────────────────────────── */}
                {/* Two cards from one component — Subsystem Status and Service
                    Status — sitting under System because they report on this
                    server. Same component the Home page can show; the icons
                    deep-link to whatever configures them. Reaching this page
                    already proves admin, so no Gate. */}
                <SubsystemStatusStrip
                    open={open && active}
                    send={send}
                    subsystems={systemStatus ? (systemStatus.subsystems || []) : null}
                    inventory={systemStatus?.inventory || null}
                    firmware={systemStatus?.firmware || null}
                    onOpenSubsystem={handleOpenSubsystem}
                    onOpenCid={onOpenCid}
                />

                {/* ── Server Settings ──────────────────────────────────────
                    Names the run of cards from here down, the way System
                    Monitor names its two. Everything above it REPORTS — what
                    this machine is, what it can be told to do, how its
                    subsystems and services are faring — and everything below it
                    is a setting somebody edits and saves. That break had no
                    word on it, so the page read as one long undivided list.

                    Deliberately NOT tied to the Developer card below it, which
                    is capability-gated: this heads every card down to Advanced,
                    all of which an admin without dev tools still sees. Same
                    element and classes as the Monitor's own header — one
                    grammar for "a section of this page starts here". */}
                <div className="grid-section-header font-lg">
                    {t('serverconfig.settings_section')}
                </div>

                {/* ── Developer ─────────────────────────────────────────────
                    ★ Gated on the CAPABILITY, not on whether two particular
                    commands happen to be runnable. The old test —
                    canRun(AUTHZ_GET) || canRun(CATALOG_GET) — was an inference
                    that anyone able to run either must be a developer. True
                    today, and silently false the moment either command is
                    retuned in the policy: the card would appear for admins with
                    nothing in the code saying it should. Ask the question the
                    card is actually asking. */}
                {userCan(user, CAP.DEV_TOOLS) && (
                    <CollapseCard title={t('serverconfig.developer')} persistKey="serverconfig.developer">
                        <Gate run={COMMANDS.AUTHZ_GET}>
                            <div
                                className="drawer-item drawer-item--spread"
                                onClick={onOpenSecurityPolicy}
                            >
                                <span>{t('serverconfig.security_policy')}</span>
                                <span className="font-lg dim">›</span>
                            </div>
                        </Gate>
                        <div
                            className="drawer-item drawer-item--spread"
                            onClick={onOpenSeverityColors}
                        >
                            <span>{t('serverconfig.severity_colors')}</span>
                            <span className="font-lg dim">›</span>
                        </div>
                        <Gate run={COMMANDS.CATALOG_GET}>
                            <div
                                className="drawer-item drawer-item--spread"
                                onClick={onOpenDeviceCatalog}
                            >
                                <span>{t('serverconfig.device_catalog')}</span>
                                <span className="font-lg dim">›</span>
                            </div>
                        </Gate>
                    </CollapseCard>
                )}

                {/* ── Protocol Adapters ───────────────────────────────────── */}
                {/* These rows and the monitor's protocol icons go to the same
                    pages, so both go through onOpenSubsystem — one route table. */}
                <CollapseCard title={t('serverconfig.protocol_adapters')} persistKey="serverconfig.protocol">
                    <div
                        className="drawer-item drawer-item--spread"
                        onClick={() => handleOpenSubsystem('matter')}
                    >
                        <span>Matter</span>
                        <span className="font-lg dim">›</span>
                    </div>
                    <div
                        className="drawer-item drawer-item--spread"
                        onClick={() => handleOpenSubsystem('yolink')}
                    >
                        <span>YoLink</span>
                        <span className="font-lg dim">›</span>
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
                        <div key={key} className="drawer-item drawer-item--stack">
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

                    <div className="drawer-item drawer-item--stack">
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

                    <div className="pt-0 px-lg pb-md">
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
                        <div key={key} className="drawer-item drawer-item--stack">
                            <span className="dim font-sm">{label}</span>
                            <input
                                type="number"
                                value={networkDraft[key] ?? ''}
                                onChange={e => setNetworkDraft(prev => ({ ...prev, [key]: Number(e.target.value) }))}
                            />
                        </div>
                    ))}

                    <div className="pt-0 px-lg pb-md">
                        <SectionError msg={networkError} />
                        <SaveRow dirty={networkDirty} saving={networkSaving} onSave={saveNetwork} restarting={networkRestarting} />
                    </div>
                </CollapseCard>

                {/* ── Bluetooth (host BLE radio) ──────────────────────────── */}
                <CollapseCard
                    title={<>Bluetooth {btDirty && <RestartBadge />}</>}
                    persistKey="serverconfig.bluetooth"
                    focus={focusTokenFor('bluetooth')}
                >
                    <div className="drawer-item font-md dim">
                        {t('serverconfig.bt_hint')}
                    </div>

                    {/* Standing problems, stated before the user tries anything.
                        A radio the server has no raw access to does not fail —
                        it scans and finds nothing — so waiting for an error
                        means waiting forever. `no_radio` is excluded: the
                        "No adapters found" line below already says it, and
                        saying it twice on one card reads as two faults. */}
                    {btGaps.filter(gap => gap !== 'no_radio').map(gap => (
                        <div key={gap} className="drawer-item font-md text-warning">
                            {`⚠ ${t(`monitor.gap_${gap}`)}`}
                        </div>
                    ))}

                    {/* The one gap the app can never fix for itself: granting a
                        capability needs root, and the server deliberately holds
                        no such privilege. So it hands over the command instead. */}
                    {btGaps.includes('no_capability') && (
                        <div className="px-lg pb-md">
                            <CommandFixBox
                                msg={t('serverconfig.bt_no_capability_fix')}
                                commands={[
                                    'sudo setcap cap_net_raw,cap_net_admin+eip "$(readlink -f "$(command -v node)")"',
                                    'sudo systemctl restart matterjs-server',
                                ]}
                            />
                        </div>
                    )}

                    {btAdapters === null && (
                        <div className="drawer-item font-md dim">{t('serverconfig.bt_loading_adapters')}</div>
                    )}
                    {btAdapters !== null && btAdapters.length === 0 && (
                        <div className="drawer-item font-md dim">{t('serverconfig.bt_no_adapters')}</div>
                    )}
                    {/* ⚠ Keyed on adapter.hci_id, never the map index. The row
                        POSITION and the adapter's IDENTITY are different numbers
                        the moment a host has hci1 without hci0 — and the one the
                        middleware wants is the identity. */}
                    {btAdapters !== null && btAdapters.map((adapter) => {
                        const isActive   = isAdapterActive(adapter.hci_id, btApplied);
                        const isSelected = adapter.hci_id === btAdapter;
                        return (
                            <div
                                key={adapter.name}
                                className="drawer-item drawer-item--stack"
                                onClick={() => { setBtAdapter(adapter.hci_id); setBtError(''); setBtSetupErr(false); setBtPermErr(false); }}
                                style={{ cursor: 'pointer', background:  isSelected ? 'var(--accent-bg)' : 'transparent', borderLeft:  isSelected ? '3px solid var(--accent)' : '3px solid transparent', paddingLeft: 'var(--space-md)' }}
                            >
                                <div className="row w-full">
                                    <span className="font-md fw-semibold">{adapter.name}</span>
                                    <span style={{
                                        fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-semibold)',
                                        color:      adapter.up ? 'var(--success)'    : 'var(--text-muted)',
                                        background: adapter.up ? 'var(--success-bg)' : 'transparent',
                                        border:     `1px solid ${adapter.up ? 'var(--success-border)' : 'var(--border)'}`,
                                        borderRadius: 'var(--radius-sm)', padding: 'var(--space-xs) var(--space-sm)',
                                    }}>
                                        {adapter.up ? 'UP' : 'DOWN'}
                                    </span>
                                    <span className="font-md dim">{adapter.bus}</span>
                                    {isActive && (
                                        <span className="badge-warning ml-auto">{t('serverconfig.bt_active')}</span>
                                    )}
                                </div>
                                <span className="dim mono" style={{ fontSize: 'var(--font-size-md)' }}>
                                    {adapter.address}
                                </span>
                            </div>
                        );
                    })}

                    {btAdapters !== null && btAdapters.length > 0 && (
                        <div className="col pt-sm px-lg pb-md">
                            {btDirty && (
                                <button
                                    className="btn btn-primary"
                                    style={{ alignSelf: 'flex-start', padding: 'var(--space-xs) var(--space-lg)', fontSize: 'var(--font-size-md)' }}
                                    onClick={saveBtAdapter}
                                    disabled={btSaving}
                                >
                                    {btSaving ? t('serverconfig.bt_applying') : t('serverconfig.bt_apply_restart')}
                                </button>
                            )}
                            {btError && <SectionError msg={btError} />}

                            {btPermErr && (
                                <CommandFixBox
                                    msg={t('serverconfig.bt_perm_denied')}
                                    commands={[sudoSetupCmd]}
                                />
                            )}

                            {btSetupErr && (
                                <CommandFixBox
                                    msg={t('serverconfig.bt_setup_required')}
                                    commands={[
                                        `sudo sed -i '/^\\[Service\\]/a EnvironmentFile=-${btSetup?.envFile ?? ''}' ${btSetup?.service ?? ''}`,
                                        `sudo sed -i 's/ --bluetooth-adapter [0-9]*//' ${btSetup?.service ?? ''}`,
                                        'sudo systemctl daemon-reload',
                                        sudoSetupCmd,
                                    ]}
                                />
                            )}
                        </div>
                    )}
                </CollapseCard>

                {/* ── Email (SMTP) ─────────────────────────────────────────── */}
                <CollapseCard
                    title={t('serverconfig.email_smtp')}
                    persistKey="serverconfig.email"
                    focus={focusTokenFor('email')}
                >

                    {[
                        { key: 'host', label: t('serverconfig.host'), type: 'text'   },
                        { key: 'port', label: t('serverconfig.port'), type: 'number' },
                        { key: 'user', label: t('serverconfig.user'), type: 'text'   },
                        { key: 'from', label: t('serverconfig.from'), type: 'text'   },
                    ].map(({ key, label, type }) => (
                        <div key={key} className="drawer-item drawer-item--stack">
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

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('serverconfig.email_password')}</span>
                        <PasswordField
                            isSet={envFlags.email_password_is_set}
                            envKey="EMAIL_PASSWORD"
                            send={send}
                            onSaved={() => setEnvFlags(prev => ({ ...prev, email_password_is_set: true }))}
                        />
                    </div>

                    <div className="drawer-divider" />
                    <div className="drawer-item" style={{ paddingTop: 'var(--space-md)', paddingBottom: 'var(--space-md)', gap: 'var(--space-md)', flexWrap: 'wrap' }}>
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

                    <div className="pt-0 px-lg pb-md">
                        <SectionError msg={emailError} />
                        <SaveRow dirty={emailDirty} saving={emailSaving} onSave={saveEmail} />
                    </div>
                </CollapseCard>

                {/* ── Audio Devices ────────────────────────────────────────── */}
                <CollapseCard
                    title={t('serverconfig.audio_devices')}
                    persistKey="serverconfig.audio"
                    focus={focusTokenFor('audio')}
                >

                    {audioDevices.length === 0 && (
                        <div className="drawer-item font-md dim">
                            {t('serverconfig.no_devices')}
                        </div>
                    )}

                    {audioDevices.map((device, idx) => {
                        const is_default = defaultDeviceId === device.id;
                        return (
                            /* ★ THE FOUR CONTROLS SHARE ONE LINE; the detail sits
                               under it. Radio, name, Test and Remove are the things
                               a person DOES to a speaker, and they read as a set
                               only if they sit on one baseline — with the name in a
                               column of its own the buttons centred against the
                               whole stack instead, drifting further off the name
                               with every line added below it. stretch (not the
                               --stack default of flex-start) is what lets that
                               inner row span the card so Test and Remove stay at
                               the right edge. */
                            <SwipeRow key={device.id ?? idx} className="drawer-item drawer-item--stack"
                                style={{ gap: 'var(--space-xs)', alignItems: 'stretch' }}
                                onDelete={() => removeAudioDevice(idx)}
                                undoLabel="common.removing">

                                {/* .row centres its children on each other — the one
                                    rule this line needs, and it already exists. */}
                                <span className="row">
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
                                    <input
                                        type="text"
                                        value={device.user_name ?? device.name ?? ''}
                                        onChange={e => setAudioDevices(prev => prev.map((d, i) =>
                                            i === idx ? { ...d, user_name: e.target.value } : d
                                        ))}
                                        className="grow"
                                    />
                                    {/* ⚠ THIS ROW CANNOT BE SWIPED, so Remove is a BUTTON.
                                        A swipe only arms on a press that does NOT land on a
                                        control (isControlTarget), and this row is a radio, a
                                        text input spanning the width, and a Test button —
                                        every pixel of it is a control, so the gesture had
                                        nowhere to start and the only way to delete a speaker
                                        was unreachable. The name here has to stay a real
                                        <input> (it is edited in place), so the usual fix of
                                        keeping the wide element plain content is not open to
                                        this row. Same resolution the location rows reached
                                        from the other direction: when a row cannot carry the
                                        gesture, the action becomes a button.
                                        onDelete stays on the SwipeRow — it costs nothing and
                                        still works from the thin strip below the input. */}
                                    <button
                                        className="btn font-md py-xs px-md shrink-0"
                                        onClick={() => handleAudioDeviceTest(device.alsa_device)}
                                        disabled={!!audioTestingId}
                                    >
                                        {audioTestingId === device.alsa_device ? '…' : t('serverconfig.test')}
                                    </button>
                                    <button
                                        className="btn btn-icon shrink-0"
                                        title={t('serverconfig.remove_device')}
                                        aria-label={t('serverconfig.remove_device')}
                                        onClick={() => removeAudioDevice(idx)}
                                    >
                                        <DeleteIcon />
                                    </button>
                                </span>

                                {/* ★ The device id, or — when the speaker has
                                    gone — what happened to it. One line, not
                                    two: the alsa id is diagnostic detail and
                                    "this is not plugged in" outranks it.
                                    Stated in WORDS with the ⚠ mark, never by
                                    color alone. */}
                                {outputPresent[device.id] === false ? (
                                    <span className="font-sm text-attention">
                                        ⚠ {t('serverconfig.output_missing')} · {device.alsa_device}
                                    </span>
                                ) : (
                                    <span className="font-sm dim">{device.alsa_device}</span>
                                )}

                                {/* ★ TUNED PER SPEAKER BECAUSE IT IS A FACT ABOUT THE
                                    SPEAKER. How long a sink takes to wake — an HDMI
                                    display negotiating its signal path, a USB amp
                                    coming out of idle — differs per device and can
                                    only be found by ear, which is why it sits under
                                    that device's own Test button rather than being
                                    one global figure. Left bare it reads 0 and the
                                    opening of every sound is clipped.

                                    wrap: the label carries a unit and an ⓘ, so on a
                                    narrow phone the field drops to its own line
                                    rather than off the right edge. */}
                                <span className="row wrap">
                                    <FieldInfo labelKey="serverconfig.start_silence"
                                        descKey="serverconfig.help_start_silence" />
                                    <input
                                        type="number"
                                        min={0}
                                        max={3000}
                                        step={50}
                                        value={device.start_silence_ms ?? 0}
                                        onChange={e => setAudioDevices(prev => prev.map((d, i) =>
                                            i === idx ? { ...d, start_silence_ms: e.target.value } : d
                                        ))}
                                        style={{ width: '5rem', textAlign: 'right' }}
                                    />
                                </span>
                            </SwipeRow>
                        );
                    })}

                    {audioTestError && (
                        <div className="font-md text-danger pt-0 px-lg pb-sm">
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

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('serverconfig.default_volume')}</span>
                        <span className="row gap-md w-full">
                            <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                value={volume}
                                onChange={e => setVolume(Number(e.target.value))}
                                className="flex-1"
                            />
                            <span style={{ minWidth: 28, textAlign: 'right', fontSize: 'var(--font-size-md)' }}>{volume}</span>
                        </span>
                        <button
                            className="btn btn-secondary font-md py-xs px-md"
                            disabled={!!audioTestingId}
                            onClick={() => {
                                const defaultDevice = audioDevices.find(d => d.id === defaultDeviceId);
                                handleAudioDeviceTest(defaultDevice?.alsa_device ?? null);
                            }}
                        >
                            {audioTestingId ? '…' : t('serverconfig.test')}
                        </button>
                    </div>

                    <div className="pt-0 px-lg pb-md">
                        <SectionError msg={audioError} />
                        <SaveRow dirty={audioDirty} saving={audioSaving} onSave={saveAudio} />
                    </div>
                </CollapseCard>

                {/* ── Voice / TTS ──────────────────────────────────────────── */}
                <CollapseCard
                    title={t('serverconfig.voice_tts')}
                    persistKey="serverconfig.tts"
                    focus={focusTokenFor('tts')}
                >

                    <div className="drawer-item drawer-item--spread">
                        <span className="col gap-xs grow">
                            <span className="dim font-sm">{t('serverconfig.voice_model')}</span>
                            <span style={{
                                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                fontSize: 'var(--font-size-lg)',
                            }}>
                                {selectedModel?.name ?? t('serverconfig.none_selected')}
                            </span>
                        </span>
                        <button
                            className="btn btn-secondary font-md shrink-0 py-xs px-md"
                            onClick={handleOpenModelPicker}
                            disabled={piperModelsLoading}
                        >
                            {piperModelsLoading ? '…' : t('matter.change')}
                        </button>
                    </div>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('serverconfig.sounds_dir')}</span>
                        <input
                            type="text"
                            value={ttsDraft.sounds_dir ?? ''}
                            placeholder="./sounds"
                            onChange={e => setTtsDraft(prev => ({ ...prev, sounds_dir: e.target.value }))}
                        />
                    </div>

                    <div className="pt-0 px-lg pb-md">
                        <SectionError msg={ttsError} />
                        <SaveRow dirty={ttsDirty} saving={ttsSaving} onSave={saveTts} />
                    </div>

                    <div className="drawer-divider" />
                    <div className="drawer-item drawer-item--stack pt-md pb-md">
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
                                saveString('tts_test_phrase', e.target.value);
                            }}
                            className="w-full"
                        />
                        <div className="row wrap gap-md">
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

                {/* ── Home Location ────────────────────────────────────────── */}
                <CollapseCard
                    title={<>{t('serverconfig.home_location')} {locationTzDirty && <RestartBadge />}</>}
                    persistKey="serverconfig.location"
                    focus={focusTokenFor('location')}
                >

                    <div className="drawer-item font-md dim">
                        {t('serverconfig.location_hint')}
                    </div>

                    {/* Said in bold, and said here, because the consequence is
                        invisible everywhere else: a schedule set to sunrise
                        saves cleanly, looks entirely normal on its card, and
                        never fires. The Broken inventory now reports each one,
                        but this is the screen that can prevent it. */}
                    <div className="drawer-item font-md fw-semibold">
                        {t('serverconfig.location_sun_warning')}
                    </div>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('serverconfig.find_by_place')}</span>
                        <div style={{ display: 'flex', gap: 'var(--space-sm)', width: '100%' }}>
                            <input
                                type="text"
                                className="flex-1"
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
                        <div className="drawer-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 'var(--space-xs)' }}>
                            {cityResults.length === 0 ? (
                                <span className="dim font-sm">{t('serverconfig.no_places_found')}</span>
                            ) : cityResults.map((r, i) => (
                                <button
                                    key={i}
                                    className="btn btn-secondary"
                                    style={{ textAlign: 'left', justifyContent: 'flex-start' }}
                                    onClick={() => handlePickCity(r)}
                                >
                                    {r.label}
                                </button>
                            ))}
                        </div>
                    )}

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('serverconfig.latitude')}</span>
                        <input
                            type="number"
                            step="0.0001"
                            value={locationDraft.latitude}
                            placeholder={t('serverconfig.lat_placeholder')}
                            onChange={e => setLocationDraft(prev => ({ ...prev, latitude: e.target.value }))}
                        />
                    </div>

                    <div className="drawer-item drawer-item--stack">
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

                    <div className="drawer-divider" />

                    {/* ★ BELOW the coordinates, because that is the direction the
                        answer flows: a place or a lat/lon names the zone, never
                        the other way round.

                        ★ The zone belongs on THIS card at all, rather than on a
                        person's settings page (migration 2087), because sunset
                        and 8:00 PM are one clock and the coordinates above
                        answer the first half of it. A per-user zone could only
                        ever restyle a timestamp — the schedule engines have
                        always run on the server's — so the two disagreed on
                        screen. */}
                    <div className="drawer-item drawer-item--spread">
                        <span className="col gap-xs grow">
                            <span className="dim font-sm">{t('serverconfig.timezone')}</span>
                            <span className="ellipsis font-lg">
                                {tzResolving
                                    ? t('serverconfig.timezone_resolving')
                                    : (locationDraft.timezone || t('serverconfig.none_selected'))}
                            </span>
                        </span>
                        <button
                            className="btn btn-secondary font-md shrink-0 py-xs px-md"
                            onClick={() => setTzPickerOpen(true)}
                        >
                            {t('common.edit')}
                        </button>
                    </div>

                    <div className="drawer-item font-md dim">
                        {t('serverconfig.timezone_hint')}
                    </div>

                    {/* Sits under the zone it fills, not with "Use my location"
                        under the coordinates: each button belongs to the field it
                        writes. Neither saves — the zone especially, since saving
                        that one restarts the server. */}
                    <div className="drawer-item">
                        <button
                            className="btn btn-secondary"
                            onClick={handleDeriveTimezone}
                            disabled={tzResolving || !locationDraft.latitude || !locationDraft.longitude}
                        >
                            {tzResolving
                                ? t('serverconfig.timezone_resolving')
                                : t('serverconfig.timezone_from_coords')}
                        </button>
                    </div>

                    <div className="pt-0 px-lg pb-md">
                        <SectionError msg={locationError} />
                        <SaveRow dirty={locationDirty} saving={locationSaving} onSave={saveLocation}
                                 restarting={locationRestarting} />
                    </div>
                </CollapseCard>

                {/* ── Scheduling ───────────────────────────────────────────── */}
                {/* Sibling of Home Location, not a row inside it: both feed the
                    scheduler, but coordinates answer "when is sunset here" while
                    special dates answer "what does this household observe" —
                    which is not a question a latitude can answer. */}
                <CollapseCard title={t('serverconfig.scheduling')} persistKey="serverconfig.scheduling">

                    <div className="drawer-item font-md dim">
                        {t('serverconfig.scheduling_hint')}
                    </div>

                    <Gate run={COMMANDS.CALENDAR_GET_ALL}>
                        <div
                            className="drawer-item drawer-item--spread"
                            onClick={onOpenSpecialDates}
                        >
                            <span>{t('serverconfig.special_dates')}</span>
                            <span className="font-lg dim">›</span>
                        </div>
                    </Gate>
                </CollapseCard>

                {/* ── Invites & Links ──────────────────────────────────────── */}
                <CollapseCard title={t('serverconfig.invites')} persistKey="serverconfig.invites">

                    <div className="drawer-item font-md dim">
                        {t('serverconfig.invites_hint')}
                    </div>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('serverconfig.public_url')}</span>
                        <span className="font-md" style={{ wordBreak: 'break-all' }}>
                            {publicUrl || t('serverconfig.public_url_unknown')}
                        </span>
                    </div>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('serverconfig.invite_expiry')}</span>
                        <input
                            type="number"
                            min={1}
                            value={inviteDraft.invite_expiry_days ?? ''}
                            onChange={e => setInviteDraft(prev => ({ ...prev, invite_expiry_days: e.target.value }))}
                        />
                    </div>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('serverconfig.reset_expiry')}</span>
                        <input
                            type="number"
                            min={1}
                            value={inviteDraft.reset_expiry_hours ?? ''}
                            onChange={e => setInviteDraft(prev => ({ ...prev, reset_expiry_hours: e.target.value }))}
                        />
                    </div>

                    <div className="pt-0 px-lg pb-md">
                        <SectionError msg={inviteError} />
                        <SaveRow dirty={inviteDirty} saving={inviteSaving} onSave={saveInvite} />
                    </div>
                </CollapseCard>

                {/* ── Data Retention ───────────────────────────────────────── */}
                {/* How long each history is kept, beside the sweep that deletes
                    what is older — one card, because the days mean nothing
                    without the sweep that applies them. */}
                {retentionDraft && (
                <CollapseCard title={t('serverconfig.retention')} persistKey="serverconfig.retention">
                    <div className="drawer-item font-md dim">
                        {t('serverconfig.retention_hint')}
                    </div>
                    {Object.keys(RETENTION_DAYS_DEFAULT).map(table => (
                        <div key={table} className="drawer-item drawer-item--stack">
                            <FieldInfo labelKey={`serverconfig.retention_${table}`} descKey={`serverconfig.help_retention_${table}`} />
                            <input type="number" min={1} value={retentionDraft.days[table]}
                                onChange={e => setRetentionDraft(p => ({ ...p, days: { ...p.days, [table]: e.target.value } }))} />
                        </div>
                    ))}
                    <div className="drawer-divider" />
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.retention_sweep_interval" descKey="serverconfig.help_retention_sweep_interval" />
                        <input type="number" min={1} value={retentionDraft.interval_hours}
                            onChange={e => setRetentionDraft(p => ({ ...p, interval_hours: e.target.value }))} />
                    </div>
                    <ToggleRow labelKey="serverconfig.retention_run_on_start" descKey="serverconfig.help_retention_run_on_start"
                        checked={!!retentionDraft.run_on_start}
                        onChange={e => setRetentionDraft(p => ({ ...p, run_on_start: e.target.checked }))} />
                    <div className="py-md px-lg">
                        <SectionError msg={retentionError} />
                        <SaveRow dirty={retentionDirty} saving={retentionSaving} onSave={saveRetention} />
                    </div>
                </CollapseCard>
                )}

                {/* ── Features ─────────────────────────────────────────────── */}
                {/* The advanced editor features, off on a fresh install so a new
                    user is not offered them. A switch hides the OFFER only —
                    anything already built with it still shows and still runs. */}
                {featuresDraft && (
                <CollapseCard title={t('serverconfig.features')} persistKey="serverconfig.features">
                    <div className="drawer-item font-md dim">
                        {t('serverconfig.features_hint')}
                    </div>
                    {FEATURES.map(k => (
                        <ToggleRow key={k} labelKey={`serverconfig.feature_${k}`} descKey={`serverconfig.help_feature_${k}`}
                            checked={featuresDraft[k]}
                            onChange={e => setFeaturesDraft(p => ({ ...p, [k]: e.target.checked }))} />
                    ))}
                    <div className="py-md px-lg">
                        <SectionError msg={featuresError} />
                        <SaveRow dirty={featuresDirty} saving={featuresSaving} onSave={saveFeatures} />
                    </div>
                </CollapseCard>
                )}

                {/* ── Advanced ─────────────────────────────────────────────── */}
                {advancedDraft && (
                <CollapseCard title={t('serverconfig.advanced')} persistKey="serverconfig.advanced">

                    <div className="drawer-item font-md dim">
                        {t('serverconfig.advanced_hint')}
                    </div>

                    {/* General */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim py-xs px-lg">{t('serverconfig.adv_general')}</div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.token_expiry" descKey="serverconfig.help_token_expiry" />
                        <input type="number" min={1} value={advancedDraft.session_token_expiry_days}
                            onChange={e => setAdvancedDraft(p => ({ ...p, session_token_expiry_days: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.override_default" descKey="serverconfig.help_override_default" />
                        <input type="number" min={0} value={advancedDraft.user_override_minutes}
                            onChange={e => setAdvancedDraft(p => ({ ...p, user_override_minutes: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.swipe_cancel" descKey="serverconfig.help_swipe_cancel" />
                        <input type="number" min={1} value={advancedDraft.swipe_cancel_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, swipe_cancel_seconds: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.verify_hold" descKey="serverconfig.help_verify_hold" />
                        <input type="number" min={0} value={advancedDraft.verify_hold_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, verify_hold_seconds: e.target.value }))} />
                    </div>
                    <ToggleRow labelKey="serverconfig.watch_parallel" descKey="serverconfig.help_watch_parallel"
                        checked={!!advancedDraft.watch_parallel}
                        onChange={e => setAdvancedDraft(p => ({ ...p, watch_parallel: e.target.checked }))} />
                    {advancedDraft.watch_parallel && (
                        <div className="drawer-item font-md">
                            <span className="fw-semibold text-warning">{t('common.warning')}</span>
                            {' '}
                            <span className="dim">{t('serverconfig.watch_execution_warning')}</span>
                        </div>
                    )}

                    {/* Health monitor */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim py-xs px-lg">{t('serverconfig.adv_health')}</div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_health_poll" descKey="serverconfig.help_health_poll" />
                        <input type="number" min={1} value={advancedDraft.health_poll_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, health_poll_seconds: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_health_threshold" descKey="serverconfig.help_health_threshold" />
                        <input type="number" min={1} value={advancedDraft.health_fail_threshold}
                            onChange={e => setAdvancedDraft(p => ({ ...p, health_fail_threshold: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_health_gateway" descKey="serverconfig.help_health_gateway" />
                        <input type="text" placeholder={t('serverconfig.adv_health_gateway_ph')} value={advancedDraft.health_gateway}
                            onChange={e => setAdvancedDraft(p => ({ ...p, health_gateway: e.target.value }))} />
                    </div>

                    {/* Telemetry */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim py-xs px-lg">{t('serverconfig.adv_telemetry')}</div>
                    <ToggleRow labelKey="serverconfig.adv_telemetry_enabled" descKey="serverconfig.help_telemetry_enabled"
                        checked={!!advancedDraft.telemetry_enabled}
                        onChange={e => setAdvancedDraft(p => ({ ...p, telemetry_enabled: e.target.checked }))} />
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_telemetry_poll" descKey="serverconfig.help_telemetry_poll" />
                        <input type="number" min={1} value={advancedDraft.telemetry_poll_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, telemetry_poll_seconds: e.target.value }))} />
                    </div>

                    {/* Logging */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim py-xs px-lg">{t('serverconfig.adv_logging')}</div>
                    <ToggleRow labelKey="serverconfig.adv_debug_logging" descKey="serverconfig.help_debug_logging"
                        checked={envFlags.debug_forced_by_env || !!advancedDraft.debug_logging}
                        disabled={envFlags.debug_forced_by_env}
                        onChange={e => setAdvancedDraft(p => ({ ...p, debug_logging: e.target.checked }))} />
                    {/* ⚠ A switch that cannot be thrown has to say who is holding
                        it. The env var wins at boot, so without this the toggle
                        reads as stuck. */}
                    {envFlags.debug_forced_by_env && (
                        <div className="drawer-item font-md dim">{t('serverconfig.debug_forced_hint')}</div>
                    )}

                    {/* Notifications */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim py-xs px-lg">{t('serverconfig.adv_notifications')}</div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_notif_suppress" descKey="serverconfig.help_notif_suppress" />
                        <input type="number" min={0} value={advancedDraft.notif_repeat_suppress_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, notif_repeat_suppress_seconds: e.target.value }))} />
                    </div>

                    {/* Routines */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim py-xs px-lg">{t('serverconfig.adv_routines')}</div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_stuck_minutes" descKey="serverconfig.help_stuck_minutes" />
                        <input type="number" min={1} value={advancedDraft.routines_stuck_minutes}
                            onChange={e => setAdvancedDraft(p => ({ ...p, routines_stuck_minutes: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_max_repeat_times" descKey="serverconfig.help_max_repeat_times" />
                        <input type="number" min={1} value={advancedDraft.max_repeat_times}
                            onChange={e => setAdvancedDraft(p => ({ ...p, max_repeat_times: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_max_repeat_seconds" descKey="serverconfig.help_max_repeat_seconds" />
                        <input type="number" min={1} value={advancedDraft.max_repeat_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, max_repeat_seconds: e.target.value }))} />
                    </div>

                    {/* Device discovery */}
                    <div className="drawer-divider" />
                    <div className="drawer-section-title font-sm dim py-xs px-lg">{t('serverconfig.adv_discovery')}</div>
                    <ToggleRow labelKey="serverconfig.adv_discovery_enabled" descKey="serverconfig.help_discovery_enabled"
                        checked={!!advancedDraft.discovery_enabled}
                        onChange={e => setAdvancedDraft(p => ({ ...p, discovery_enabled: e.target.checked }))} />
                    {advancedDraft.discovery_enabled && (
                        <div className="drawer-item drawer-item--stack">
                            <FieldInfo labelKey="serverconfig.adv_discovery_poll" descKey="serverconfig.help_discovery_poll" />
                            <input type="number" min={10} value={advancedDraft.discovery_poll_seconds}
                                onChange={e => setAdvancedDraft(p => ({ ...p, discovery_poll_seconds: e.target.value }))} />
                        </div>
                    )}

                    <div className="py-md px-lg">
                        <SectionError msg={advancedError} />
                        <SaveRow dirty={advancedDirty} saving={advancedSaving} onSave={saveAdvanced} />
                    </div>
                </CollapseCard>
                )}

                </>
                )}

            </main>

            <BottomSheet
                open={tzPickerOpen}
                title={t('serverconfig.timezone')}
                options={getTimezoneOptions()}
                value={locationDraft.timezone || null}
                onSelect={v => setLocationDraft(prev => ({ ...prev, timezone: v }))}
                onClose={() => setTzPickerOpen(false)}
                showCancel
                searchable
            />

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

            {/* Power confirmation. Shutdown additionally requires the word to be
                typed — see POWER_ACTIONS. */}
            <ModalConfirm
                open={!!powerConfirm}
                title={powerConfirm ? t(powerConfirm.title) : ''}
                body={powerConfirm ? t(powerConfirm.body) : ''}
                confirmLabel={powerConfirm ? t(powerConfirm.label) : ''}
                danger={powerConfirm?.danger ?? true}
                confirmWord={powerConfirm?.word ? t(powerConfirm.word) : undefined}
                onConfirm={() => runPower(powerConfirm)}
                onCancel={() => setPowerConfirm(null)}
            />

            {/* Discard unsaved changes — owned by useDirtyNavGuard */}
            {dirtyModal}
        </Page>
    );
}
