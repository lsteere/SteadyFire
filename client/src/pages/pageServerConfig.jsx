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

import { useState, useEffect } from 'react';
import { COMMANDS, canRun, userCan, CAP, SWIPE_CANCEL_SECONDS_DEFAULT, SWIPE_HOLD_MS_DEFAULT, HEALTH_TEMP_LIMIT_C_DEFAULT, HEALTH_MEMORY_LOW_PERCENT_DEFAULT, HEALTH_DISK_LOW_PERCENT_DEFAULT, TOGGLE_HOLD_MS_DEFAULT, STATE_VERIFY_HOLD_SECONDS_DEFAULT, OFFLINE_RECHECK_SECONDS_DEFAULT, OFFLINE_RECHECK_MIN_SECONDS, STUCK_MINUTES_DEFAULT, FEATURES, featureOn, RETENTION_DAYS_DEFAULT, retentionDays } from '../../../shared/Shared.js';
import { repeatLimits } from '../../../shared/RoutineBlocks.js';
import { DEFAULT_START_SILENCE_MS } from '../../../shared/Audio.js';
import { useUser }             from '../context/UserContext.js';
import Page                    from '../parts/page.jsx';
import { RestartBadge, SectionError, CommandFixBox, sudoersSetupCmd, SectionHeading, FieldInfo, ToggleRow } from '../parts/configComponents.jsx';
import SaveButton              from '../parts/buttonSave.jsx';
import Sheet             from '../parts/sheet.jsx';
import SwipeRow           from '../parts/rowSwipe.jsx';
import CollapseCard            from '../parts/cardCollapse.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import RemoteAccessCard        from '../cards/cardRemoteAccess.jsx';
import SpecialDatesSection     from '../parts/sectionSpecialDates.jsx';
import ModalConfirm            from '../parts/modalConfirm.jsx';
import Gate                    from '../parts/gate.jsx';
import PasswordInput           from '../parts/inputPassword.jsx';
import { DeleteIcon, CancelIcon } from '../utils/Icons.jsx';
import { appliedAdapter, isAdapterDirty, isAdapterChanged, isAdapterActive } from '../parts/bluetoothAdapter.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useConfigSave }   from '../hooks/useConfigSave.jsx';
import { patchRestarts }   from '../../../shared/ConfigRestart.js';
import { useT }                from '../context/I18nContext.jsx';
import { loadString, saveString } from '../utils/localPrefs.js';
import { toDisplayTemp, fromDisplayTemp, tempUnitLabel } from '../utils/display.js';
import { NAME as BRAND, SLUG } from '../../../shared/Brand.js';
import { serverName, isValidServerName, SERVER_NAME_MAX } from '../../../shared/Manifest.js';
import { defaultNoticeDays, houseNoticeDays } from '../../../shared/DateRules.js';
import { noticeText, noticeOptions } from '../utils/dates.js';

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

// ---- Helpers ----------------------------------------------------------------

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

// Show on Coming Up's two defaults, as the card edits them — each read by the
// one rule the server and every Organizer read it by.
function noticesFromConfig(c) {
    return {
        default_notice_days: defaultNoticeDays(c?.organizer?.default_notice_days),
        house_notice_days:   houseNoticeDays(c?.organizer?.house_notice_days),
    };
}

// Every feature switch as a boolean — absent reads ON (see FEATURES).
function featuresFromConfig(c) {
    return Object.fromEntries(FEATURES.map(k => [k, featureOn(c?.features, k)]));
}

// Write-only password field — shows masked placeholder or "Not set" with a
// Change/Set button that reveals a live input. Part of the page's draft:
// `value` is null while not changing, else what has been typed, and the
// header Save writes it (Config.write routes it to .env). Cancel puts it back.
function PasswordField({ isSet, value, onChange }) {
    const { t } = useT();

    if (value == null) {
        return (
            <div className="row gap-md">
                <span className="font-md flex-1 dim">
                    {isSet ? t('matter.set_masked') : t('matter.not_set')}
                </span>
                <button className="btn btn-secondary font-md py-xs px-md" onClick={() => onChange('')}>
                    {isSet ? t('matter.change') : t('matter.set')}
                </button>
            </div>
        );
    }

    return (
        <div className="row">
            <PasswordInput
                value={value}
                onChange={e => onChange(e.target.value)}
                autoFocus
                className="flex-1"
            />
            <button className="btn btn-icon" title={t('common.cancel')} onClick={() => onChange(null)}><CancelIcon /></button>
        </div>
    );
}

function modelDisplayName(filePath) {
    if (!filePath) return null;
    const filename = filePath.split('/').pop();
    return filename.replace(/\.onnx$/, '').replace(/[_-]/g, ' ').trim();
}

// The User Interface card's draft: how a held button and a swipe-away behave,
// house-wide. Strings for the number inputs.
function uiFromConfig(c) {
    return {
        swipe_cancel_seconds: String(c?.swipe_cancel_seconds ?? SWIPE_CANCEL_SECONDS_DEFAULT),
        toggle_hold_ms:       String(c?.toggle_hold_ms ?? TOGGLE_HOLD_MS_DEFAULT),
        swipe_hold_ms:        String(c?.swipe_hold_ms ?? SWIPE_HOLD_MS_DEFAULT),
    };
}

// The temperature limit is stored in °C and edited in the person's own unit.
// health_temp_unit is the unit the typed number is in, because the unit can
// change while the draft is held: User Settings opens over this page.
function tempLimitText(celsius, settings) {
    return String(Math.round(toDisplayTemp(celsius, settings) * 10) / 10);
}

// Flatten the "advanced" tuning groups into one editable draft. Numeric
// fields are strings for the <input type=number> controls; booleans stay
// boolean. Mirrors config.health / telemetry / notification_defaults and the rest.
function advancedFromConfig(c, settings) {
    return {
        session_token_expiry_days:  String(c?.session?.token_expiry_days ?? 90),
        verify_hold_seconds:        String(c?.state_verification_hold_seconds ?? STATE_VERIFY_HOLD_SECONDS_DEFAULT),
        watch_parallel:             (c?.watches?.execution_mode ?? 'parallel') === 'parallel',
        health_poll_seconds:        String(c?.health?.poll_seconds        ?? 30),
        health_fail_threshold:      String(c?.health?.fail_threshold      ?? 2),
        health_gateway:             c?.health?.gateway ?? '',
        health_temp_limit:          tempLimitText(c?.health?.temp_limit_c ?? HEALTH_TEMP_LIMIT_C_DEFAULT, settings),
        health_temp_unit:           settings?.temperature === 'F' ? 'F' : 'C',
        health_memory_low_percent:  String(c?.health?.memory_low_percent ?? HEALTH_MEMORY_LOW_PERCENT_DEFAULT),
        health_disk_low_percent:    String(c?.health?.disk_low_percent   ?? HEALTH_DISK_LOW_PERCENT_DEFAULT),
        telemetry_enabled:          c?.telemetry?.enabled === true,
        telemetry_poll_seconds:     String(c?.telemetry?.poll_seconds     ?? 900),
        debug_logging:              c?.logging?.debug === true,
        notif_repeat_suppress_seconds:
            String(c?.notification_defaults?.repeat_suppress_seconds ?? 300),
        routines_stuck_minutes:     String(c?.routines?.stuck_minutes ?? STUCK_MINUTES_DEFAULT),
        max_repeat_times:           String(repeatLimits(c?.routines).times),
        max_repeat_seconds:         String(repeatLimits(c?.routines).seconds),
        offline_recheck_enabled:    c?.offline_recheck?.enabled !== false,   // default ON
        offline_recheck_seconds:    String(c?.offline_recheck?.interval_seconds ?? OFFLINE_RECHECK_SECONDS_DEFAULT),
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

export default function ServerConfigPage({ open, send, onClose, onOpenSecurityPolicy, onOpenSeverityColors, onOpenDeviceCatalog, onOpenSubsystem, focus = null, navGuardRef, active, showToast }) {
    const { user, settings } = useUser();
    const { t } = useT();

    // Deep-link focus: the `focus` prop arms one section, once, when the page is
    // pushed (see useFocusTarget).
    const [focused] = useState(focus);
    const focusTokenFor = (section) => (focused === section ? section : null);

    // The Protocol Adapters rows go where the Monitor's protocol icons go, so
    // both route through the app's one table (utils/subsystemRoutes.js).
    const handleOpenSubsystem = (key) => onOpenSubsystem?.(key);

    const [loading,   setLoading]   = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [configRef, setConfigRef] = useState(null);
    const [envFlags,  setEnvFlags]  = useState({ email_password_is_set: false, db_password_is_set: false, debug_forced_by_env: false });
    // Draft state — one object per section
    const [dbDraft,      setDbDraft]      = useState({});
    const [emailDraft,   setEmailDraft]   = useState({});
    const [ttsDraft,     setTtsDraft]     = useState({});
    const [audioDevices,    setAudioDevices]    = useState([]);
    const [defaultDeviceId, setDefaultDeviceId] = useState(null);
    const [volume,          setVolume]          = useState(80);
    const [networkDraft, setNetworkDraft] = useState({});
    const [inviteDraft,  setInviteDraft]  = useState({});
    // Show on Coming Up's two defaults (config.organizer), and which one's
    // picker is open: 'default_notice_days' | 'house_notice_days' | null.
    const [noticeDraft,  setNoticeDraft]  = useState({});
    const [noticePick,   setNoticePick]   = useState(null);
    const [publicUrl,    setPublicUrl]    = useState('');     // auto-detected LAN URL, read-only
    const [locationDraft, setLocationDraft] = useState({ latitude: '', longitude: '', timezone: '' });
    // The Server Name card's one field (config.server_name), as typed.
    const [nameDraft, setNameDraft] = useState('');
    // Advanced card: session, user-override, watch mode, health, telemetry,
    // notification tuning — one flat draft, one save.
    const [advancedDraft, setAdvancedDraft] = useState(null);
    const [uiDraft,       setUiDraft]       = useState(null);
    const [retentionDraft, setRetentionDraft] = useState(null);
    const [featuresDraft, setFeaturesDraft] = useState(null);
    // Scheduling card: the Calendar as last saved ({ sets, enabled, custom,
    // holidays }) and its two drafts. The header Save keeps both — the sets in
    // the config patch, the dates as one list (calendar.setCustom).
    const [calendarRef, setCalendarRef] = useState(null);
    const [setsDraft,   setSetsDraft]   = useState([]);
    const [customDraft, setCustomDraft] = useState([]);
    // Dates the draft removes that something still uses: { uses, go } while
    // the confirm naming them is up.
    const [datesInUse,  setDatesInUse]  = useState(null);
    // A password being changed: null while not, else what has been typed.
    const [dbPassword,    setDbPassword]    = useState(null);
    const [emailPassword, setEmailPassword] = useState(null);

    const [audioError,    setAudioError]    = useState('');   // Scan's — an action
    const [locationError, setLocationError] = useState('');   // the place / zone lookups'
    const [locating,      setLocating]      = useState(false);  // browser geolocation in progress
    const [citySearch,    setCitySearch]    = useState('');     // free-text place query
    const [cityResults,   setCityResults]   = useState(null);   // null = not searched; [] = no matches
    const [citySearching, setCitySearching] = useState(false);  // server geocode in progress
    const [tzPickerOpen,  setTzPickerOpen]  = useState(false);  // searchable IANA zone list
    const [tzResolving,   setTzResolving]   = useState(false);  // server coords→zone lookup

    // Bluetooth — host BLE radio. The adapter list + per-adapter UP/DOWN are
    // host-truth (SYSTEM_BT_INFO_GET).
    const [osUser,      setOsUser]      = useState(null);
    const [sudoersRule, setSudoersRule] = useState(null);  // server-composed NOPASSWD line
    const [btAdapters, setBtAdapters] = useState(null);  // null = not loaded yet
    const [btAdapter,  setBtAdapter]  = useState(null);  // selected address (null = none yet)
    const [btSaving,   setBtSaving]   = useState(false);
    const [btError,    setBtError]    = useState('');
    // What is actually stopping BLE from working, from the server's health probe
    // — shown WITHOUT waiting for a failed save, because the worst gap (no raw
    // radio access) makes discovery return empty rather than error, so there is
    // never a failure to react to. See shared/CommissionReadiness.js.
    const [btGaps,     setBtGaps]     = useState([]);
    const [btPermErr,  setBtPermErr]  = useState(false);
    const [btPowering, setBtPowering] = useState(false);

    // The repair line for a Bluetooth PERMISSION_DENIED. See sudoersSetupCmd
    // for why the rule comes from the server.
    const sudoSetupCmd = sudoersSetupCmd(sudoersRule, osUser);

    // Email test
    const [emailTestStatus, setEmailTestStatus] = useState(null); // null | 'sending' | 'ok' | 'error'
    const [emailTestError,  setEmailTestError]  = useState(null);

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
    // holds the one membership test (LocalAdapter.isEndpointAvailable) — diffing
    // scanResults against audioDevices here would be a second copy of it, free
    // to say a speaker is fine while the adapter has it marked missing.
    //
    // ⚠ Deliberately NOT merged into `audioDevices`. That array is saved
    // straight back to config.json, so a derived flag riding inside it would be
    // written out as a setting.
    const [outputPresent, setOutputPresent] = useState({});

    // The holidays are the server's to compute, so the card shows them as last
    // saved; a read, sent again after a Save that changed the sets.
    function loadCalendar() {
        if (!canRun(user, COMMANDS.CALENDAR_GET_ALL)) return Promise.resolve();
        return send(COMMANDS.CALENDAR_GET_ALL, {}).then(res => {
            const Ref_ = {
                sets:     res.sets || [],
                enabled:  res.holiday_sets || [],
                custom:   res.custom || [],
                holidays: (res.dates || []).filter(d => d.source === 'set'),
            };
            setCalendarRef(Ref_);
            setSetsDraft(Ref_.enabled);
            setCustomDraft(Ref_.custom);
        });
    }

    // Load config each time the page opens
    useEffect(() => {
        if (!open) return;

        loadCalendar().catch(() => setCalendarRef(null));

        setLoading(true);
        setLoadError(null);
        setDbPassword(null);
        setEmailPassword(null);
        setBtAdapters(null); setBtError(''); setBtPermErr(false);
        send(COMMANDS.SYSTEM_BT_INFO_GET)
            .then(r => {
                setBtAdapters(r.adapters || []);
                // Preselect the first radio actually present when nothing has
                // been applied yet, so the Apply button is reachable on a
                // single-adapter host without hunting for it. A radio that has
                // not read its address yet cannot be chosen.
                setBtAdapter(prev => prev ?? r.adapters?.find(a => a.address)?.address ?? null);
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
                // a guess: these two requests race.
                setBtAdapter(prev => appliedAdapter(c) ?? prev);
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
                    require_tls: c.email?.require_tls ?? true,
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
                setNetworkDraft({ pwaPort: c.pwaPort ?? 8443 });
                setInviteDraft({
                    invite_expiry_days: String(c.invite?.invite_expiry_days ?? 7),
                    reset_expiry_hours: String(c.invite?.reset_expiry_hours ?? 24),
                });
                setNoticeDraft(noticesFromConfig(c));
                setPublicUrl(result.public_url_effective ?? '');
                setAdvancedDraft(advancedFromConfig(c, settings));
                setUiDraft(uiFromConfig(c));
                setRetentionDraft(retentionFromConfig(c));
                setFeaturesDraft(featuresFromConfig(c));
                setNameDraft(serverName(c.server_name) ?? '');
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

    // The person's temperature unit changed under the draft: restate the limit
    // in the new one. An untouched limit is read from the config again, so
    // rounding cannot make it look edited.
    const tempUnit = settings?.temperature === 'F' ? 'F' : 'C';
    useEffect(() => {
        if (!advancedDraft || advancedDraft.health_temp_unit === tempUnit) return;
        setAdvancedDraft(d => {
            const Was_  = { temperature: d.health_temp_unit };
            const Now_  = advancedFromConfig(configRef, settings);
            const typed = fromDisplayTemp(d.health_temp_limit, Was_);
            const untouched = d.health_temp_limit === advancedFromConfig(configRef, Was_).health_temp_limit;
            return {
                ...d,
                health_temp_unit:  Now_.health_temp_unit,
                health_temp_limit: untouched ? Now_.health_temp_limit
                    : typed == null ? d.health_temp_limit : tempLimitText(typed, settings),
            };
        });
    }, [advancedDraft?.health_temp_unit, tempUnit]); // eslint-disable-line react-hooks/exhaustive-deps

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
        require_tls: configRef.email?.require_tls ?? true,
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
        pwaPort: configRef.pwaPort ?? 8443,
    });

    const noticesDirty = configRef !== null
        && JSON.stringify(noticeDraft) !== JSON.stringify(noticesFromConfig(configRef));
    const inviteDirty = configRef !== null && (
        parseInt(inviteDraft.invite_expiry_days, 10) !== (configRef.invite?.invite_expiry_days ?? 7) ||
        parseInt(inviteDraft.reset_expiry_hours, 10) !== (configRef.invite?.reset_expiry_hours ?? 24)
    );

    const advancedDirty = configRef !== null && advancedDraft !== null
        && JSON.stringify(advancedDraft) !== JSON.stringify(advancedFromConfig(configRef, settings));

    const uiDirty = configRef !== null && uiDraft !== null
        && JSON.stringify(uiDraft) !== JSON.stringify(uiFromConfig(configRef));

    const featuresDirty = configRef !== null && featuresDraft !== null
        && JSON.stringify(featuresDraft) !== JSON.stringify(featuresFromConfig(configRef));

    const sortedSets  = codes => JSON.stringify([...codes].sort());
    const dateFields  = rows => JSON.stringify(rows.map(r => [r.special_date_cid ?? null, r.name, r.month, r.day, r.year ?? null]));
    const setsDirty   = calendarRef !== null && sortedSets(setsDraft) !== sortedSets(calendarRef.enabled);
    const customDirty = calendarRef !== null && dateFields(customDraft) !== dateFields(calendarRef.custom);

    const retentionDirty = configRef !== null && retentionDraft !== null
        && JSON.stringify(retentionDraft) !== JSON.stringify(retentionFromConfig(configRef));
    const nameDirty = configRef !== null && serverName(nameDraft) !== serverName(configRef.server_name);
    const locationDirty = configRef !== null && (
        (locationDraft.latitude  ?? '') !== (configRef.location?.latitude  != null ? String(configRef.location.latitude)  : '') ||
        (locationDraft.longitude ?? '') !== (configRef.location?.longitude != null ? String(configRef.location.longitude) : '') ||
        (locationDraft.timezone  ?? '') !== (configRef.location?.timezone  ?? '')
    );

    // ---- The page's one Save -------------------------------------------------
    // ★ One header Save for every card (design/Save_Rules_Design.md §4.2). Each
    // card says what it would write — its part of ONE system.config.set patch,
    // and the parts never share a top-level key — and Save sends the changed
    // cards' parts together: the server refuses before it writes anything,
    // writes once, and restarts at most once, after every write.

    const dbChanged    = dbDirty    || !!dbPassword;
    const emailChanged = emailDirty || !!emailPassword;
    const Sections_ = {
        db: { dirty: dbChanged,      patch: () => ({ db: { ...dbDraft, ...(dbPassword ? { password: dbPassword } : {}) } }) },
        email: { dirty: emailChanged,   patch: () => ({ email: { ...emailDraft, ...(emailPassword ? { password: emailPassword } : {}) } }) },
        tts: { dirty: ttsDirty,       patch: () => ({ piper_model: selectedModel?.path ?? null, sounds_dir: ttsDraft.sounds_dir }) },
        audio: { dirty: audioDirty,     patch: audioPatch },
        network: { dirty: networkDirty,   patch: () => ({ pwaPort: Number(networkDraft.pwaPort) }) },
        invite: { dirty: inviteDirty,    patch: () => ({ invite: {
            invite_expiry_days: parseInt(inviteDraft.invite_expiry_days, 10),
            reset_expiry_hours: parseInt(inviteDraft.reset_expiry_hours, 10),
        } }) },
        server_name: { dirty: nameDirty, patch: namePatch },
        location: { dirty: locationDirty,  patch: locationPatch },
        advanced: { dirty: advancedDirty,  patch: advancedPatch },
        ui: { dirty: uiDirty,        patch: uiPatch },
        features: { dirty: featuresDirty,  patch: () => ({ features: featuresDraft }) },
        holidays: { dirty: setsDirty,      patch: () => ({ holiday_sets: setsDraft }) },
        notices: { dirty: noticesDirty,   patch: () => ({ organizer: noticeDraft }) },
        retention: { dirty: retentionDirty, patch: retentionPatch },
    };
    // The user's dates are rows, not config, so they are not a patch part.
    const anyDirty = Object.values(Sections_).some(S_ => S_.dirty) || customDirty;

    // The zone in force — what a timezone change is measured against.
    const currentTz = configRef?.location?.timezone ?? null;

    // Unsaved-changes guard. Gated on `active`, not just `open`: the Matter/
    // YoLink sub-pages push on top, and this page must release the shared guard
    // while they're up — the hook takes `active` for exactly that.
    const { dirtyModal, saved } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty: anyDirty, onClose,
        showToast,
        bodyKey: 'serverconfig.discard_body',
    });
    const { save, saving, restartModal } = useConfigSave({ saved, showToast });

    // A card's "Restart required" badge, by the rule Save asks by. A card that
    // cannot say what it would write yet has nothing to restart for.
    function restartBadge(Section_) {
        try { return Section_.dirty && patchRestarts(Section_.patch(), currentTz) ? <RestartBadge /> : null; }
        catch { return null; }
    }

    async function saveAll() {
        let patch;
        // A card that cannot say what it would write (a half-typed location)
        // refuses the whole Save, before anything is sent.
        try { patch = Object.assign({}, ...Object.values(Sections_).filter(S_ => S_.dirty).map(S_ => S_.patch())); }
        catch (e) { showToast?.(e.message); return; }

        // A date the Save removes may be what a schedule is anchored to. Asked
        // first, so the confirm can name them — and a Save that cannot ask does
        // not go ahead unasked.
        const dropped = customDirty
            ? calendarRef.custom.map(c => c.special_date_cid)
                .filter(cid => !customDraft.some(d => d.special_date_cid === cid))
            : [];
        if (dropped.length > 0) {
            try {
                const { uses } = await send(COMMANDS.CALENDAR_GET_USES, { special_date_cids: dropped });
                if (uses?.length) { setDatesInUse({ uses, go: () => writeAll(patch) }); return; }
            } catch (e) { showToast?.(e.message); return; }
        }
        writeAll(patch);
    }

    function writeAll(patch) {
        save({
            restarts: patchRestarts(patch, currentTz),
            write: async () => {
                // The dates first: they never restart, and a refused one stops
                // the Save before any config is written. Their baseline is the
                // answer, so new rows carry their ids before anything else can
                // fail — or a second Save would add them again.
                if (customDirty) {
                    const res = await send(COMMANDS.CALENDAR_SET_CUSTOM, {
                        custom: customDraft.map(({ _key, ...row }) => row),
                    });
                    setCalendarRef(prev => ({ ...prev, custom: res.custom || [] }));
                    setCustomDraft(res.custom || []);
                }
                if (Object.keys(patch).length > 0) {
                    await send(COMMANDS.SYSTEM_CONFIG_SET, { patch });
                    afterSave(patch);
                    if (patch.holiday_sets) {
                        setCalendarRef(prev => ({ ...prev, enabled: patch.holiday_sets }));
                        loadCalendar().catch(() => {});
                    }
                }
            },
        });
    }

    // The saved patch becomes the baseline every card compares against. Each
    // part is at most two levels deep, and an array (the speakers) is replaced
    // whole. The passwords never enter it: they live in .env only.
    function afterSave(patch) {
        const { password: _dbPw, ...db }    = patch.db    ?? {};
        const { password: _emPw, ...email } = patch.email ?? {};
        const Clean_ = { ...patch, ...(patch.db ? { db } : {}), ...(patch.email ? { email } : {}) };
        setConfigRef(prev => {
            const next = { ...prev };
            for (const [k, v] of Object.entries(Clean_)) {
                next[k] = v && typeof v === 'object' && !Array.isArray(v) && prev?.[k] && typeof prev[k] === 'object'
                    ? { ...prev[k], ...v } : JSON.parse(JSON.stringify(v));
            }
            return next;
        });
        if (dbPassword)    { setDbPassword(null);    setEnvFlags(prev => ({ ...prev, db_password_is_set:    true })); }
        if (emailPassword) { setEmailPassword(null); setEnvFlags(prev => ({ ...prev, email_password_is_set: true })); }
        // The drafts take the values as written, so a card is clean against them.
        if (patch.audio_devices) setAudioDevices(patch.audio_devices);
        if (patch.retention_days) setRetentionDraft(retentionFromConfig({ ...configRef, ...patch }));
    }

    // The adapter actually in force, or null if none ever was. Derived ONCE and
    // read everywhere — the card's badge, its row highlight and its Apply button
    // all have to agree about whether anything has been applied, and they did
    // not when each re-derived it with its own `?? 0`. See bluetoothAdapter.js.
    const btApplied = appliedAdapter(configRef);
    const btDirty   = configRef !== null && isAdapterDirty(btAdapter, btApplied);

    // ---- Save handlers ------------------------------------------------------

    // Switch the pairing radio on. The answer is the radio read back, so a
    // request BlueZ took and did not act on says so instead of "done" — or,
    // while Matter has the radio open, that the server is restarting to switch
    // it on, which the health check after the restart reads back.
    async function turnBtOn() {
        setBtPowering(true); setBtError(''); setBtPermErr(false);
        try {
            const r = await send(COMMANDS.SYSTEM_BT_POWER_ON);
            if (r?.restarting) { showToast?.(t('serverconfig.bt_on_restarting')); return; }
            if (!r?.powered) { setBtError(t('serverconfig.bt_still_off')); return; }
            // The gap list is the health check's, which runs on its own clock;
            // the radio was just read back on, so this card stops saying off.
            setBtGaps(gaps => gaps.filter(gap => gap !== 'radio_off'));
            const info = await send(COMMANDS.SYSTEM_BT_INFO_GET);
            setBtAdapters(info.adapters || []);
            setBtAdapter(prev => prev ?? info.adapters?.find(a => a.address)?.address ?? null);
        } catch (e) {
            if (e.message === 'PERMISSION_DENIED') setBtPermErr(true);
            else setBtError(e.message || t('serverconfig.bt_still_off'));
        } finally {
            setBtPowering(false);
        }
    }

    async function saveBtAdapter() {
        setBtSaving(true); setBtError(''); setBtPermErr(false);
        try {
            const r = await send(COMMANDS.SYSTEM_SET_BT_ADAPTER, { adapter: btAdapter });
            setConfigRef(prev => ({ ...prev, bluetooth_adapter: btAdapter }));
            if (r?.restarting) showToast?.(t('matter.restarting'));
        } catch (e) {
            if (e.message === 'PERMISSION_DENIED') {
                setBtPermErr(true);
            } else {
                setBtError(e.message || t('serverconfig.bt_apply_failed'));
            }
        } finally {
            setBtSaving(false);
        }
    }

    function audioPatch() {
        // ⚠ A NUMBER FIELD HANDS BACK A STRING, and this array is written
        // straight into config.json — a file a human also edits by hand, so
        // it must not accumulate "500" where every other value is 500.
        // Cleared, negative and unparseable all mean no pad. Written back to
        // the draft as well as sent (afterSave): leaving the string there
        // would leave the card permanently dirty against the numbers it saved.
        const Devices_ = audioDevices.map(d => ({
            ...d,
            start_silence_ms: Math.max(0, Math.round(Number(d.start_silence_ms)) || 0),
        }));
        return {
            audio_devices:        Devices_,
            default_audio_device: defaultDeviceId,
            default_volume:       volume,
        };
    }

    // The server's name: trimmed, and none at all when blank (the brand alone).
    function namePatch() {
        if (!isValidServerName(nameDraft)) {
            throw new Error(t('serverconfig.server_name_too_long', { max: SERVER_NAME_MAX }));
        }
        return { server_name: serverName(nameDraft) };
    }

    function locationPatch() {
        const lat = locationDraft.latitude  === '' ? null : parseFloat(locationDraft.latitude);
        const lon = locationDraft.longitude === '' ? null : parseFloat(locationDraft.longitude);
        if ((lat == null) !== (lon == null)) throw new Error('Set both latitude and longitude, or neither');
        if (lat != null && (Number.isNaN(lat) || Number.isNaN(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)) {
            throw new Error('Latitude must be -90…90 and longitude -180…180');
        }
        const location_patch = { latitude: lat, longitude: lon };
        // Only sent when it actually changed: the server restarts on a new
        // zone, and re-saving the coordinates must not take the server down
        // for a value nobody touched.
        const tz_changed = (locationDraft.timezone ?? '') !== (configRef.location?.timezone ?? '');
        if (tz_changed) location_patch.timezone = locationDraft.timezone;
        return { location: location_patch };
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
    // ⚠ A failure LEAVES THE ZONE ALONE. The server may have no internet (a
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

    function uiPatch() {
        const d = uiDraft;
        return {
            // Floor at 1: 0 would be a swipe that deletes with no way back.
            swipe_cancel_seconds:
                Math.max(1, parseInt(d.swipe_cancel_seconds, 10) || SWIPE_CANCEL_SECONDS_DEFAULT),
            // 0 is allowed (a tap); capped so a typo cannot make every
            // toggle in the house unusable.
            toggle_hold_ms: (() => {
                const n = parseInt(d.toggle_hold_ms, 10);
                return Number.isFinite(n) && n >= 0 ? Math.min(n, 5000) : TOGGLE_HOLD_MS_DEFAULT;
            })(),
            // 0 is allowed (slide on touch); capped so a typo cannot make
            // every swipe in the house unreachable.
            swipe_hold_ms: (() => {
                const n = parseInt(d.swipe_hold_ms, 10);
                return Number.isFinite(n) && n >= 0 ? Math.min(n, 2000) : SWIPE_HOLD_MS_DEFAULT;
            })(),
        };
    }

    function advancedPatch() {
        const d = advancedDraft;
        return {
            session: {
                token_expiry_days: Math.max(1, parseInt(d.session_token_expiry_days, 10) || 90),
            },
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
                // Floor above 0 — a limit of 0 would never fire. Stored to
                // 0.01 °C so a whole-degree °F limit reads back as typed.
                temp_limit_c: (() => {
                    const c = fromDisplayTemp(d.health_temp_limit, { temperature: d.health_temp_unit });
                    return c != null && c > 0 ? Math.round(c * 100) / 100 : HEALTH_TEMP_LIMIT_C_DEFAULT;
                })(),
                memory_low_percent: Math.min(99, Math.max(1, parseInt(d.health_memory_low_percent, 10) || HEALTH_MEMORY_LOW_PERCENT_DEFAULT)),
                disk_low_percent:   Math.min(99, Math.max(1, parseInt(d.health_disk_low_percent, 10)   || HEALTH_DISK_LOW_PERCENT_DEFAULT)),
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
            offline_recheck: {
                enabled:          !!d.offline_recheck_enabled,
                interval_seconds: Math.max(OFFLINE_RECHECK_MIN_SECONDS,
                    parseInt(d.offline_recheck_seconds, 10) || OFFLINE_RECHECK_SECONDS_DEFAULT),
            },
            discovery: {
                // Floor at 10s: the mDNS browse is a ~3s one-shot, so polling
                // faster would stack overlapping scans.
                poll_seconds: Math.max(10, parseInt(d.discovery_poll_seconds, 10) || 60),
            },
        };
    }

    function retentionPatch() {
        const d = retentionDraft;
        return {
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
        <Page open={open} title={t('serverconfig.title')} onClose={onClose}
            actions={<SaveButton onSave={saveAll} ready={anyDirty} saving={saving} />}>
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

                {/* ── Server Name ──────────────────────────────────────────── */}
                {/* First, because it is what tells this server from another on
                    the same phone: the name under the home-screen icon, in the
                    tab title and in the Home header (shared/Manifest.js). Its
                    own card since 2026-11-23 — it was a row on Home Location,
                    which it has nothing to do with. */}
                <CollapseCard title={t('serverconfig.server_name')} persistKey="serverconfig.server_name"
                    help={
                        <HelpButton title={t('serverconfig.server_name')}>
                            <HelpBody lead={t('serverconfig.server_name_hint')} />
                        </HelpButton>
                    }>
                    <div className="drawer-item drawer-item--stack">
                        <input
                            type="text"
                            value={nameDraft}
                            maxLength={SERVER_NAME_MAX}
                            placeholder={t('serverconfig.server_name_placeholder')}
                            aria-label={t('serverconfig.server_name')}
                            onChange={e => setNameDraft(e.target.value)}
                        />
                    </div>
                </CollapseCard>

                {/* ── User Interface ──────────────────────────────────────── */}
                {uiDraft && (
                <CollapseCard title={t('serverconfig.ui')} persistKey="serverconfig.ui"
                    help={
                        <HelpButton title={t('serverconfig.ui')}>
                            <HelpBody lead={t('serverconfig.ui_hint')} />
                        </HelpButton>
                    }>

                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.swipe_cancel" descKey="serverconfig.help_swipe_cancel" />
                        <input type="number" min={1} value={uiDraft.swipe_cancel_seconds}
                            onChange={e => setUiDraft(p => ({ ...p, swipe_cancel_seconds: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.swipe_hold" descKey="serverconfig.help_swipe_hold" />
                        <input type="number" min={0} max={2000} step={50} value={uiDraft.swipe_hold_ms}
                            onChange={e => setUiDraft(p => ({ ...p, swipe_hold_ms: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.toggle_hold" descKey="serverconfig.help_toggle_hold" />
                        <input type="number" min={0} max={5000} step={100} value={uiDraft.toggle_hold_ms}
                            onChange={e => setUiDraft(p => ({ ...p, toggle_hold_ms: e.target.value }))} />
                    </div>
                </CollapseCard>
                )}

                {/* ── Advanced Features ─────────────────────────────────────
                    The Features switches: off on a fresh install so a new user
                    is not offered them (the Organizer and device discovery
                    excepted). An editor feature's switch hides the OFFER only —
                    anything already built with it still shows and still runs;
                    an activity's switch (discovery, OS updates) stops
                    it. Its own draft and save section. */}
                {featuresDraft && (
                <CollapseCard title={t('serverconfig.features')} persistKey="serverconfig.features"
                    focus={focusTokenFor('features')}
                    help={
                        <HelpButton title={t('serverconfig.features')}>
                            <HelpBody lead={t('serverconfig.features_hint')} />
                        </HelpButton>
                    }>
                    {FEATURES.map(k => (
                        <ToggleRow key={k} labelKey={`serverconfig.feature_${k}`} descKey={`serverconfig.help_feature_${k}`}
                            checked={featuresDraft[k]}
                            onChange={e => setFeaturesDraft(p => ({ ...p, [k]: e.target.checked }))} />
                    ))}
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
                <CollapseCard title={<>{t('serverconfig.database')} {restartBadge(Sections_.db)}</>} persistKey="serverconfig.database">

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
                        <PasswordField isSet={envFlags.db_password_is_set} value={dbPassword} onChange={setDbPassword} />
                    </div>

                    <div className="drawer-item">
                        <button className="btn btn-secondary" disabled style={{ opacity: 0.5 }}>
                            {t('serverconfig.test_soon')}
                        </button>
                    </div>
                </CollapseCard>
                )}

                {/* ── Network / Ports ─────────────────────────────────────── */}
                <CollapseCard title={<>{t('serverconfig.network_ports')} {restartBadge(Sections_.network)}</>} persistKey="serverconfig.network">

                    {[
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
                </CollapseCard>

                {/* ── Remote Access (its own card; acts at once, no Save) ──── */}
                {/* Only on the house's own servers — remoteAccessOffered in
                    server/classes/Config.js, delivered with the user row. */}
                {settings?.remote_access_offered && (
                    <RemoteAccessCard open={open} send={send} focus={focusTokenFor('remote_access')} />
                )}

                {/* ── Bluetooth (host BLE radio) ──────────────────────────── */}
                <CollapseCard
                    title={<>Bluetooth {isAdapterChanged(btAdapter, btApplied) && <RestartBadge />}</>}
                    persistKey="serverconfig.bluetooth"
                    focus={focusTokenFor('bluetooth')}
                    help={
                        <HelpButton title="Bluetooth">
                            <HelpBody lead={t('serverconfig.bt_hint')} />
                        </HelpButton>
                    }
                >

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

                    {/* A radio that is off is the one gap this card can fix by
                        itself: rfkill's switch through the sudoers rule, the
                        power through BlueZ. */}
                    {btGaps.includes('radio_off') && (
                        <div className="px-lg pb-md">
                            <button
                                className="btn btn-primary"
                                style={{ padding: 'var(--space-xs) var(--space-lg)', fontSize: 'var(--font-size-md)' }}
                                onClick={turnBtOn}
                                disabled={btPowering}
                            >
                                {btPowering ? t('serverconfig.bt_turning_on') : t('serverconfig.bt_turn_on')}
                            </button>
                        </div>
                    )}

                    {/* The one gap the app can never fix for itself: granting a
                        capability needs root, and the server deliberately holds
                        no such privilege. So it hands over the command instead. */}
                    {btGaps.includes('no_capability') && (
                        <div className="px-lg pb-md">
                            <CommandFixBox
                                msg={t('serverconfig.bt_no_capability_fix')}
                                commands={[
                                    'sudo setcap cap_net_raw,cap_net_admin+eip "$(readlink -f "$(command -v node)")"',
                                    `sudo systemctl restart ${SLUG}-server`,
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
                    {/* ⚠ Chosen by ADDRESS, never the hci number or the map
                        index. Both numbers move — the row position the moment a
                        host has hci1 without hci0, the hci number between boots
                        when a dongle sits beside the built-in radio. A radio
                        that has not read its address yet cannot be chosen. */}
                    {btAdapters !== null && btAdapters.map((adapter) => {
                        const isActive   = isAdapterActive(adapter.address, btApplied);
                        const isSelected = !!adapter.address && adapter.address === btAdapter;
                        return (
                            <div
                                key={adapter.name}
                                className="drawer-item drawer-item--stack"
                                onClick={() => { if (!adapter.address) return; setBtAdapter(adapter.address); setBtError(''); setBtPermErr(false); }}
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
                                    {adapter.address ?? '—'}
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

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('serverconfig.require_tls')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={!!emailDraft.require_tls}
                                onChange={e => setEmailDraft(prev => ({ ...prev, require_tls: e.target.checked }))}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>
                    <p className="dim font-sm">{t('serverconfig.require_tls_hint')}</p>

                    <div className="drawer-item drawer-item--stack">
                        <span className="dim font-sm">{t('serverconfig.email_password')}</span>
                        <PasswordField isSet={envFlags.email_password_is_set} value={emailPassword} onChange={setEmailPassword} />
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
                    title={<>{t('serverconfig.home_location')} {restartBadge(Sections_.location)}</>}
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
                    </div>
                </CollapseCard>

                {/* ── Scheduling ───────────────────────────────────────────── */}
                {/* Sibling of Home Location, not a row inside it: both feed the
                    scheduler, but coordinates answer "when is sunset here" while
                    special dates answer "what does this household observe" —
                    which is not a question a latitude can answer. */}
                <CollapseCard title={t('serverconfig.scheduling')} persistKey="serverconfig.scheduling"
                    focus={focusTokenFor('scheduling')}
                    help={
                        <HelpButton title={t('serverconfig.scheduling')}>
                            <HelpBody lead={t('serverconfig.scheduling_hint')} />
                        </HelpButton>
                    }>

                    {calendarRef && (
                        <SpecialDatesSection
                            sets={calendarRef.sets}
                            enabled={setsDraft}
                            onEnabledChange={setSetsDraft}
                            custom={customDraft}
                            onCustomChange={setCustomDraft}
                            holidays={calendarRef.holidays}
                            setsDirty={setsDirty}
                        />
                    )}

                    {/* Show on Coming Up's defaults (design/Dates_Design.md §17).
                        A new reminder COPIES its default when it is made; a
                        holiday or special date follows its default LIVE for
                        anyone who has not chosen — so the two hints differ. */}
                    <div className="drawer-divider" />
                    <SectionHeading>{t('serverconfig.coming_up_defaults')}</SectionHeading>
                    {[
                        { key: 'default_notice_days', label: 'serverconfig.notice_reminders', hint: 'serverconfig.notice_reminders_hint' },
                        { key: 'house_notice_days',   label: 'serverconfig.notice_house',     hint: 'serverconfig.notice_house_hint' },
                    ].map(Row_ => (
                        <div key={Row_.key} className="drawer-item drawer-item--spread pointer" onClick={() => setNoticePick(Row_.key)}>
                            <span className="col gap-xs">
                                <span>{t(Row_.label)}</span>
                                <span className="font-sm dim">{t(Row_.hint)}</span>
                            </span>
                            <span className="row gap-sm">
                                <span className="dim font-sm">{noticeText(noticeDraft[Row_.key], t)}</span>
                                <span className="dim">›</span>
                            </span>
                        </div>
                    ))}
                </CollapseCard>

                {/* ── Invites & Links ──────────────────────────────────────── */}
                <CollapseCard title={t('serverconfig.invites')} persistKey="serverconfig.invites"
                    help={
                        <HelpButton title={t('serverconfig.invites')}>
                            <HelpBody lead={t('serverconfig.invites_hint')} />
                        </HelpButton>
                    }>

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
                </CollapseCard>

                {/* ── Data Retention ───────────────────────────────────────── */}
                {/* How long each history is kept, beside the sweep that deletes
                    what is older — one card, because the days mean nothing
                    without the sweep that applies them. */}
                {retentionDraft && (
                <CollapseCard title={t('serverconfig.retention')} persistKey="serverconfig.retention"
                    help={
                        <HelpButton title={t('serverconfig.retention')}>
                            <HelpBody lead={t('serverconfig.retention_hint')} />
                        </HelpButton>
                    }>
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
                </CollapseCard>
                )}

                {/* ── Advanced ─────────────────────────────────────────────── */}
                {advancedDraft && (
                <CollapseCard title={t('serverconfig.advanced')} persistKey="serverconfig.advanced"
                    help={
                        <HelpButton title={t('serverconfig.advanced')}>
                            <HelpBody lead={t('serverconfig.advanced_hint')} />
                        </HelpButton>
                    }>

                    {/* Logging */}
                    <div className="drawer-divider" />
                    <SectionHeading>{t('serverconfig.adv_logging')}</SectionHeading>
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

                    {/* General */}
                    <div className="drawer-divider" />
                    <SectionHeading>{t('serverconfig.adv_general')}</SectionHeading>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.token_expiry" descKey="serverconfig.help_token_expiry" />
                        <input type="number" min={1} value={advancedDraft.session_token_expiry_days}
                            onChange={e => setAdvancedDraft(p => ({ ...p, session_token_expiry_days: e.target.value }))} />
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
                    <SectionHeading>{t('serverconfig.adv_health')}</SectionHeading>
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
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_temp_limit" labelVars={{ unit: tempUnitLabel(settings) }}
                            descKey="serverconfig.help_temp_limit" />
                        <input type="number" min={1} step={0.5} value={advancedDraft.health_temp_limit}
                            onChange={e => setAdvancedDraft(p => ({ ...p, health_temp_limit: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_memory_low" descKey="serverconfig.help_memory_low" />
                        <input type="number" min={1} max={99} value={advancedDraft.health_memory_low_percent}
                            onChange={e => setAdvancedDraft(p => ({ ...p, health_memory_low_percent: e.target.value }))} />
                    </div>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_disk_low" descKey="serverconfig.help_disk_low" />
                        <input type="number" min={1} max={99} value={advancedDraft.health_disk_low_percent}
                            onChange={e => setAdvancedDraft(p => ({ ...p, health_disk_low_percent: e.target.value }))} />
                    </div>

                    {/* Telemetry */}
                    <div className="drawer-divider" />
                    <SectionHeading>{t('serverconfig.adv_telemetry')}</SectionHeading>
                    <ToggleRow labelKey="serverconfig.adv_telemetry_enabled" descKey="serverconfig.help_telemetry_enabled"
                        checked={!!advancedDraft.telemetry_enabled}
                        onChange={e => setAdvancedDraft(p => ({ ...p, telemetry_enabled: e.target.checked }))} />
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_telemetry_poll" descKey="serverconfig.help_telemetry_poll" />
                        <input type="number" min={1} value={advancedDraft.telemetry_poll_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, telemetry_poll_seconds: e.target.value }))} />
                    </div>

                    {/* Notifications */}
                    <div className="drawer-divider" />
                    <SectionHeading>{t('serverconfig.adv_notifications')}</SectionHeading>
                    <div className="drawer-item drawer-item--stack">
                        <FieldInfo labelKey="serverconfig.adv_notif_suppress" descKey="serverconfig.help_notif_suppress" />
                        <input type="number" min={0} value={advancedDraft.notif_repeat_suppress_seconds}
                            onChange={e => setAdvancedDraft(p => ({ ...p, notif_repeat_suppress_seconds: e.target.value }))} />
                    </div>

                    {/* Routines */}
                    <div className="drawer-divider" />
                    <SectionHeading>{t('serverconfig.adv_routines')}</SectionHeading>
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

                    {/* Offline devices */}
                    <div className="drawer-divider" />
                    <SectionHeading>{t('serverconfig.adv_offline_recheck')}</SectionHeading>
                    <ToggleRow labelKey="serverconfig.adv_offline_recheck_enabled" descKey="serverconfig.help_offline_recheck_enabled"
                        checked={!!advancedDraft.offline_recheck_enabled}
                        onChange={e => setAdvancedDraft(p => ({ ...p, offline_recheck_enabled: e.target.checked }))} />
                    {advancedDraft.offline_recheck_enabled && (
                        <div className="drawer-item drawer-item--stack">
                            <FieldInfo labelKey="serverconfig.adv_offline_recheck_interval" descKey="serverconfig.help_offline_recheck_interval" />
                            <input type="number" min={OFFLINE_RECHECK_MIN_SECONDS} value={advancedDraft.offline_recheck_seconds}
                                onChange={e => setAdvancedDraft(p => ({ ...p, offline_recheck_seconds: e.target.value }))} />
                        </div>
                    )}

                    {/* Device discovery — the switch is a Feature (Advanced
                        Features card); the interval shows only while it is on,
                        as the switch stands in the draft. */}
                    {featuresDraft?.discovery && (<>
                        <div className="drawer-divider" />
                        <SectionHeading>{t('serverconfig.adv_discovery')}</SectionHeading>
                        <div className="drawer-item drawer-item--stack">
                            <FieldInfo labelKey="serverconfig.adv_discovery_poll" descKey="serverconfig.help_discovery_poll" />
                            <input type="number" min={10} value={advancedDraft.discovery_poll_seconds}
                                onChange={e => setAdvancedDraft(p => ({ ...p, discovery_poll_seconds: e.target.value }))} />
                        </div>
                    </>)}
                </CollapseCard>
                )}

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

                </>
                )}

            </main>

            <Sheet
                open={noticePick != null}
                title={t(noticePick === 'house_notice_days' ? 'serverconfig.notice_house' : 'serverconfig.notice_reminders')}
                options={noticeOptions(t)}
                value={noticePick ? noticeDraft[noticePick] : null}
                onSelect={v => setNoticeDraft(prev => ({ ...prev, [noticePick]: v }))}
                onClose={() => setNoticePick(null)}
            />

            <Sheet
                open={tzPickerOpen}
                title={t('serverconfig.timezone')}
                options={getTimezoneOptions()}
                value={locationDraft.timezone || null}
                onSelect={v => setLocationDraft(prev => ({ ...prev, timezone: v }))}
                onClose={() => setTzPickerOpen(false)}
                showCancel
                searchable
            />

            <Sheet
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

            <Sheet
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

            {restartModal}
            <ModalConfirm
                open={!!datesInUse}
                title={t('specialdates.in_use_title')}
                body={<>
                    <p className="mb-sm">{t('specialdates.in_use_body')}</p>
                    <ul className="pl-lg mb-sm">
                        {(datesInUse?.uses ?? []).map(u => (
                            <li key={`${u.special_date_cid}|${u.owner_cid}`}>
                                {t('specialdates.in_use_line', {
                                    date:  calendarRef?.custom.find(c => c.special_date_cid === u.special_date_cid)?.name ?? '?',
                                    owner: u.name,
                                })}
                            </li>
                        ))}
                    </ul>
                </>}
                confirmLabel={t('common.remove')}
                onConfirm={() => { const { go } = datesInUse; setDatesInUse(null); go(); }}
                onCancel={() => setDatesInUse(null)}
            />
            {/* Discard unsaved changes — owned by useDirtyNavGuard */}
            {dirtyModal}
        </Page>
    );
}
