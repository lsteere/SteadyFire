// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// App.jsx
// ============================================================================
// Root component. Owns all application state and orchestrates:
//   • WebSocket connection via useWebSocket hook
//   • Server-push event routing (device.added/removed/updated, cluster.stateChange)
//   • Node list state and real-time patching
//   • Page navigation via a single page stack
//   • Toast notifications

import { useState, useCallback, useEffect, useRef, lazy } from 'react';
import { useWebSocket }    from './hooks/useWebSocket.js';
import { COMMANDS, EVENTS, canRun, userCan, CAP, DISCLAIMER_VERSION } from '../../shared/Shared.js';
import { parseId, ENTITY }  from '../../shared/cid.js';
import { NavContext }  from './context/NavContext.js';
import { UserContext } from './context/UserContext.js';
import { TimerEventsContext } from './context/TimerEventsContext.js';
import { NotesEventsContext } from './context/NotesEventsContext.js';
import { NotificationEventsContext } from './context/NotificationEventsContext.js';
import { LabelProvider } from './context/LabelContext.jsx';
import { SeverityProvider } from './context/SeverityContext.jsx';
import { useT } from './context/I18nContext.jsx';
import { getStoredEmail, clearEmail } from './utils/userIdentity.js';
import { retryChunk } from './utils/chunkRecovery.js';
import { subsystemRoute } from './utils/subsystemRoutes.js';
import LoginPage          from './components/pageLogin.jsx';
import SetPasswordPage    from './components/pageSetPassword.jsx';
import DisclaimerPage     from './components/pageDisclaimer.jsx';

import Header                    from './components/_header.jsx';
import ConnectionNotice          from './components/_connectionNotice.jsx';
import Toast                     from './components/_toast.jsx';
import QuickCaptureFab           from './components/_quickCaptureFab.jsx';
import NavViewport              from './components/_navViewport.jsx';
// What a run-list link IS — needed here to route a tapped row to its editor.
import { itemKind, itemId }      from './components/_routineLink.js';

// Route pages are lazy-loaded — each becomes its own chunk fetched on first
// navigation, keeping the initial bundle small. The Suspense boundary lives in
// _navViewport.jsx. LoginPage/SetPasswordPage stay eager (auth entry, rendered
// before the shell). ModalCommission is lazy too, which pulls the jsqr QR
// library into its chunk so it only loads when the commission modal opens.
//
// Every one of them goes through lazyPage rather than lazy directly: a tab open
// across a rebuild asks for a chunk hash the server no longer has, and
// chunkRecovery.js turns that 404 into a reload instead of a crash screen. The
// import() call stays literal at each site so the bundler can still see it.
const lazyPage = (load) => lazy(() => retryChunk(load));

const DevicesPage          = lazyPage(() => import('./components/pageDevices.jsx'));
const HomePage             = lazyPage(() => import('./components/pageHome.jsx'));
const ModalCommission      = lazyPage(() => import('./components/_modalCommission.jsx'));
const ServiceDetailPage    = lazyPage(() => import('./components/pageServiceDetail.jsx'));
const ContainerDetailPage  = lazyPage(() => import('./components/pageContainerDetail.jsx'));
const DevicePropertiesPage = lazyPage(() => import('./components/pageDeviceProperties.jsx'));
const DeviceControlPage    = lazyPage(() => import('./components/pageDeviceControl.jsx'));
const WatchManagerPage     = lazyPage(() => import('./components/pageWatches.jsx'));
const LocationManagerPage  = lazyPage(() => import('./components/pageLocations.jsx'));
const RoutineManagerPage   = lazyPage(() => import('./components/pageRoutines.jsx'));
const RoutineEditPage      = lazyPage(() => import('./components/pageRoutineEdit.jsx'));
const WatchEditPage        = lazyPage(() => import('./components/pageWatchEdit.jsx'));
const ServiceBehaviorsPage = lazyPage(() => import('./components/pageServiceBehaviors.jsx'));
const ScheduleManagerPage  = lazyPage(() => import('./components/pageSchedules.jsx'));
const ScheduleAllowEditPage = lazyPage(() => import('./components/pageScheduleAllowEdit.jsx'));
const CurvesPage           = lazyPage(() => import('./components/pageCurves.jsx'));
const CurveEditPage        = lazyPage(() => import('./components/pageCurveEdit.jsx'));
const SpecialDatesPage     = lazyPage(() => import('./components/pageSpecialDates.jsx'));
const UserSettingsPage     = lazyPage(() => import('./components/pageUserSettings.jsx'));
const AccountPage          = lazyPage(() => import('./components/pageAccount.jsx'));
const ServerConfigPage     = lazyPage(() => import('./components/pageServerConfig.jsx'));
const SecurityPolicyPage   = lazyPage(() => import('./components/pageSecurityPolicy.jsx'));
const SeverityColorsPage   = lazyPage(() => import('./components/pageSeverityColors.jsx'));
const DeviceCatalogPage    = lazyPage(() => import('./components/pageDeviceCatalog.jsx'));
const MatterConfigPage     = lazyPage(() => import('./components/pageMatterConfig.jsx'));
const YoLinkConfigPage     = lazyPage(() => import('./components/pageYoLinkConfig.jsx'));
const UserAdminPage        = lazyPage(() => import('./components/pageUserAdmin.jsx'));
const UserEditPage         = lazyPage(() => import('./components/pageUserEdit.jsx'));
const AlertsPage           = lazyPage(() => import('./components/pageAlerts.jsx'));
const AlertEditPage        = lazyPage(() => import('./components/pageAlertEdit.jsx'));
const ModeEditPage         = lazyPage(() => import('./components/pageModeEdit.jsx'));
const NotesPage            = lazyPage(() => import('./components/pageNotes.jsx'));

import { applyClusterStateToEndpoints, applyClusterStateToDevices, nodeCidOf, firstServiceEpFilter } from './utils/helpers.js';
import { useNavStack, STACK_KEY } from './hooks/useNavStack.js';

const CACHE_PREFIX     = 'auto_cache_';
const CACHE_VERSION    = '1';
const CACHE_VERSION_KEY = CACHE_PREFIX + 'version';

// Wipe the cache if a schema-incompatible build is loaded. Anything cached
// under the previous version is unreadable to the new code, so drop it once.
if (localStorage.getItem(CACHE_VERSION_KEY) !== CACHE_VERSION) {
    clearCache();
    localStorage.setItem(CACHE_VERSION_KEY, CACHE_VERSION);
}

// The app cache is backed by localStorage (not sessionStorage) so it survives a
// full browser restart / PWA relaunch — otherwise the signed-in `user` is lost
// on restart and, while offline, the app can't re-auth to recover it, so every
// user-scoped view (notes, favorites, …) renders empty. Session-scoped state
// that must reset each launch (hasConnectedBefore, the nav stack) uses
// sessionStorage directly and is intentionally NOT routed through here.
function readCache(key, fallback) {
    try {
        const raw = localStorage.getItem(CACHE_PREFIX + key);
        return raw === null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
}
function writeCache(key, value) {
    try { localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(value)); } catch {}
}
// Drop every cached value (device data, user, hasConnectedBefore, …). Used on a
// schema-version bump and on sign-out. Clears both stores: the cache proper
// lives in localStorage, but the session-scoped hasConnectedBefore flag shares
// CACHE_PREFIX in sessionStorage and must be wiped on sign-out too.
function clearCache() {
    for (const store of [localStorage, sessionStorage]) {
        for (const k of Object.keys(store)) {
            if (k.startsWith(CACHE_PREFIX)) store.removeItem(k);
        }
    }
}

// ---- Route guard ------------------------------------------------------------
// Central page → command requirement map, the navigation twin of the per-item
// menu gates. A page keyed to a command the user can't run (canRun over the
// policy-resolved allowed_commands list) can't be pushed, restored from a
// cached stack, or kept after a live role downgrade. Pages absent from the map
// are open to every signed-in user. UI-only — the server still rejects every
// command the page would send.
const PAGE_COMMAND = {
    commission:        COMMANDS.MATTER_COMMISSION,
    container:         COMMANDS.GROUP_UPDATE,
    control:           COMMANDS.NODE_GET_CONTROL,
    properties:        COMMANDS.NODE_GET_DETAILS,
    location:          COMMANDS.LOCATION_UPDATE,
    routine:           COMMANDS.ROUTINE_UPDATE,
    routine_edit:      COMMANDS.ROUTINE_UPDATE,
    service_behaviors: COMMANDS.ROUTINE_GET_WATCHES,
    watches:           COMMANDS.WATCH_GET_ALL,
    watch_edit:        COMMANDS.WATCH_GET_ALL,
    schedules:         COMMANDS.SCHEDULE_ALLOW_GET_ALL,
    schedule_edit:     COMMANDS.SCHEDULE_ALLOW_GET_ALL,
    curves:            COMMANDS.CURVE_GET_ALL,
    curve_edit:        COMMANDS.CURVE_GET_ALL,
    special_dates:     COMMANDS.CALENDAR_GET_ALL,
    alerts:            COMMANDS.ALERT_LIST,
    alert_edit:        COMMANDS.ALERT_LIST,
    mode_edit:         COMMANDS.MODE_UPDATE,
    server_config:     COMMANDS.SYSTEM_CONFIG_GET,
    matter_config:     COMMANDS.SYSTEM_CONFIG_GET,
    yolink_config:     COMMANDS.SYSTEM_CONFIG_GET,
    security_policy:   COMMANDS.AUTHZ_GET,
    device_catalog:    COMMANDS.CATALOG_GET,
    user_admin:        COMMANDS.USER_GET_ALL,
    user_edit:         COMMANDS.USER_GET_ALL,
};

// The same guard for pages that have NO command of their own to key on.
// Severity Colours is a developer tool that never talks to the server — it
// writes a local CSS trial and offers "Copy CSS" — so there is no command whose
// permission could stand in for it, and keying it to an unrelated dev command
// would be a coupling nobody could explain later. It reaches the same answer by
// asking the capability directly.
//
// ⚠ Do not use this where a command exists. A page guarded by the command it
// actually sends can never drift from what the server will accept; a page
// guarded by a capability can.
const PAGE_CAPABILITY = {
    severity_colors: CAP.DEV_TOOLS,
};

function pageAllowed(user, descriptor) {
    const page = descriptor?.page;
    if (PAGE_CAPABILITY[page]) return userCan(user, PAGE_CAPABILITY[page]);
    return canRun(user, PAGE_COMMAND[page]);
}

export default function App() {
    const { t } = useT();
    // ---- Theme -------------------------------------------------------------
    // localStorage is a paint-optimization cache only — prevents flicker on
    // load before server settings arrive. Server settings are authoritative.
    const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'light');

    useEffect(() => {
        const root = document.documentElement.style;
        const body = document.body.style;
        if (theme === 'light') {
            // Align the UA colour-scheme with the app theme so native chrome
            // (scrollbars, form-control internals, caret, autofill) renders light
            // too, instead of staying pinned to the CSS `:root { color-scheme: dark }`
            // default. App-drawn text/icons are anchored to theme tokens (see
            // body/.btn colour in index.css), so this now governs only native chrome.
            root.setProperty('color-scheme', 'light');
            root.setProperty('--bg',               '#ffffff');
            body.setProperty('--bg',               '#ffffff');
            root.setProperty('--surface',          '#f8f9fa');
            body.setProperty('--surface',          '#f8f9fa');
            root.setProperty('--surface2',         '#f0f0f0');
            body.setProperty('--surface2',         '#f0f0f0');
            root.setProperty('--border',           '#e0e0e0');
            body.setProperty('--border',           '#e0e0e0');
            root.setProperty('--text',             '#1a1a1a');
            body.setProperty('--text',             '#1a1a1a');
            root.setProperty('--text-bright',      '#000000');
            body.setProperty('--text-bright',      '#000000');
            root.setProperty('--text-muted',       '#888888');
            body.setProperty('--text-muted',       '#888888');
            root.setProperty('--online-badge-bg',  '#e8f5e9');
            body.setProperty('--online-badge-bg',  '#e8f5e9');
            root.setProperty('--card-online',      '#c8e6c9');
            body.setProperty('--card-online',      '#c8e6c9');
            root.setProperty('--offline-badge-bg', '#ffebee');
            body.setProperty('--offline-badge-bg', '#ffebee');
            root.setProperty('--card-offline',     '#ffcdd2');
            body.setProperty('--card-offline',     '#ffcdd2');
            root.setProperty('--endpoint-border',  '#bbdefb');
            body.setProperty('--endpoint-border',  '#bbdefb');
            root.setProperty('--table-divider',    '#e0e0e0');
            body.setProperty('--table-divider',    '#e0e0e0');
            root.setProperty('--primary-value',    '#ff8f00');
            body.setProperty('--primary-value',    '#ff8f00');
            root.setProperty('--wifi-bar-active',  '#888888');
            body.setProperty('--wifi-bar-active',  '#888888');
            root.setProperty('--toggle-track',     '#888888');
            body.setProperty('--toggle-track',     '#888888');
            root.setProperty('--fab-shadow',       'rgba(0,0,0,0.12)');
            body.setProperty('--fab-shadow',       'rgba(0,0,0,0.12)');
            root.setProperty('--svg-icon-filter',  'none');
            body.setProperty('--svg-icon-filter',  'none');
            root.setProperty('--card-shadow',      '0 1px 3px rgba(0,0,0,0.08), 0 1px 1px rgba(0,0,0,0.05)');
            body.setProperty('--card-shadow',      '0 1px 3px rgba(0,0,0,0.08), 0 1px 1px rgba(0,0,0,0.05)');
        } else {
            // Remove all overrides — CSS file dark defaults take over
            const props = ['--bg','--surface','--surface2','--border','--text','--text-bright',
                '--text-muted','--online-badge-bg','--card-online','--offline-badge-bg',
                '--card-offline','--endpoint-border','--table-divider','--primary-value',
                '--wifi-bar-active','--toggle-track','--fab-shadow','--card-shadow','--svg-icon-filter'];
            for (const p of props) { root.removeProperty(p); body.removeProperty(p); }
            // Drop the light override so the CSS `:root { color-scheme: dark }` default resumes.
            root.removeProperty('color-scheme');
        }
        // Keep localStorage in sync as a paint-optimization cache
        localStorage.setItem('theme', theme);
    }, [theme]);

    // ---- User account & settings -------------------------------------------
    // Cached (localStorage, via readCache) so a reload or full restart restores
    // identity instantly and the app works offline before the WS can re-auth.
    const [user,       setUser]       = useState(() => readCache('user', null));
    const [needsLogin, setNeedsLogin] = useState(false);
    // Is an AI agent actually connected to this box (an 'ai' account holding a
    // live session token)? Gates the whole AI surface on the Notes page. Not
    // cached and defaults FALSE: showing a chat window that turns out to point
    // at nothing is worse than showing it one round-trip late.
    const [aiAgent,    setAiAgent]    = useState(false);
    const [needsPasswordSetup, setNeedsPasswordSetup] = useState(false);
    const [setupUserId,        setSetupUserId]         = useState(null);
    const [inviteToken,        setInviteToken]         = useState(null);
    const inviteTokenRef = useRef(null);

    // Deep-link target from a notification (?device=<node_cid>) — opens that
    // device's page once the list has loaded. Captured at mount, applied later.
    const deepLinkDeviceRef = useRef(null);

    // Invite / password-reset landing: if the URL carries ?invite=<token>, jump
    // straight to the set-password screen (the token identifies the account).
    // Strip the token from the URL so it isn't bookmarked or left in history.
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const token  = params.get('invite');
        const device = params.get('device');
        if (token) {
            inviteTokenRef.current = token;
            setInviteToken(token);
            setNeedsPasswordSetup(true);
        }
        if (device) deepLinkDeviceRef.current = device;
        if (token || device) window.history.replaceState({}, '', window.location.pathname);
    }, []);

    useEffect(() => { writeCache('user', user); }, [user]);

    // Optimistic setting update — immediately reflects in UI, then confirms with server.
    // Accepts either a single key/value pair or a patch object for atomic multi-key updates.
    async function updateSetting(keyOrPatch, value) {
        if (!user) return;
        const patch = typeof keyOrPatch === 'string' ? { [keyOrPatch]: value } : keyOrPatch;

        setUser(prev => ({ ...prev, settings: { ...prev.settings, ...patch } }));
        if ('theme' in patch) { setTheme(patch.theme); localStorage.setItem('theme', patch.theme); }

        try {
            const result = await send(COMMANDS.USER_UPDATE, {
                user_id:  user.user_id,
                settings: patch,
            });
            setUser(result.user);
            setTheme(result.user.settings.theme);
            localStorage.setItem('theme', result.user.settings.theme);
        } catch {
            // Server update failed — local optimistic state remains acceptable
        }
    }

    function toggleTheme() {
        updateSetting('theme', theme === 'dark' ? 'light' : 'dark').catch(() => {});
    }

    // Favorites coexist at device/group OR service (endpoint_cid) granularity.
    // A device and its services are alternative representations, so favoriting
    // one clears the others via `exclusiveWith` (favoriting a service drops the
    // parent device favorite; favoriting the whole device drops its services').
    async function toggleFavorite(cid, { exclusiveWith = [] } = {}) {
        if (!user) return;
        const user_id = user.user_id;
        if (favorites.has(cid)) {
            setFavorites(prev => { const next = new Set(prev); next.delete(cid); return next; });
            setFavoritesOrder(prev => prev.filter(c => c !== cid));
            await send(COMMANDS.FAVORITE_REMOVE, { user_id, cid }).catch(() => {
                setFavorites(prev => new Set([...prev, cid])); // rollback
                setFavoritesOrder(prev => [...prev, cid]);
            });
        } else {
            const drop = exclusiveWith.filter(c => favorites.has(c));
            setFavorites(prev => { const next = new Set(prev); drop.forEach(c => next.delete(c)); next.add(cid); return next; });
            setFavoritesOrder(prev => [...prev.filter(c => !drop.includes(c)), cid]);
            await send(COMMANDS.FAVORITE_ADD, { user_id, cid }).catch(() => {
                setFavorites(prev => { const next = new Set(prev); next.delete(cid); drop.forEach(c => next.add(c)); return next; }); // rollback
                setFavoritesOrder(prev => [...prev.filter(c => c !== cid), ...drop]);
            });
            for (const c of drop) send(COMMANDS.FAVORITE_REMOVE, { user_id, cid: c }).catch(() => {});
        }
    }

    // ---- Connection state --------------------------------------------------
    const [connected, setConnected] = useState(false);
    const [connStatus, setConnStatus] = useState('connecting');
    const [adapterInfo, setAdapterInfo] = useState(null);

    // ---- Domain data -------------------------------------------------------
    const [endpoints,     setEndpoints]     = useState(() => readCache('endpoints', []));
    const [devices,       setDevices]       = useState(() => readCache('devices',   []));
    const [groups,        setGroups]        = useState(() => readCache('groups',    []));
    const [locations,     setLocations]     = useState(() => readCache('locations', []));
    // location_id of the most recently created location, so a device's location
    // picker can auto-select it after the user returns from the location editor.
    const [lastCreatedLocationId, setLastCreatedLocationId] = useState(null);
    const [routines,      setRoutines]      = useState(() => readCache('routines',  []));
    const [alerts,        setAlerts]        = useState(() => readCache('alerts',    []));
    const [watches,      setWatches]      = useState(() => readCache('watches',  []));
    // The severity matrix. Cached like the rest of the domain data so a reload
    // paints correctly before the socket answers — without it every card would
    // resolve to level 0 for a beat and briefly look healthy.
    // ids of the most recently created routine/alert/watch/mode, so a picker can
    // auto-link them on return from the corresponding editor.
    const [lastCreatedRoutineId, setLastCreatedRoutineId] = useState(null);
    const [lastCreatedAlertId,   setLastCreatedAlertId]   = useState(null);
    const [lastCreatedWatchId, setLastCreatedWatchId] = useState(null);
    const [lastCreatedModeId,    setLastCreatedModeId]    = useState(null);
    const [lastCreatedScheduleId, setLastCreatedScheduleId] = useState(null);
    const [lastCreatedCurveId, setLastCreatedCurveId] = useState(null);
    const [favorites,      setFavorites]      = useState(() => new Set(readCache('favorites', [])));
    const [favoritesOrder, setFavoritesOrder] = useState(() => readCache('favoritesOrder', []));
    const [modes,         setModes]         = useState(() => readCache('modes',     []));
    const [activeModeCid, setActiveModeCid] = useState(() => readCache('activeModeCid', null));

    useEffect(() => { writeCache('endpoints',      endpoints);      }, [endpoints]);
    useEffect(() => { writeCache('devices',        devices);        }, [devices]);
    useEffect(() => { writeCache('groups',         groups);         }, [groups]);
    useEffect(() => { writeCache('locations',      locations);      }, [locations]);
    useEffect(() => { writeCache('routines',       routines);       }, [routines]);
    useEffect(() => { writeCache('alerts',         alerts);         }, [alerts]);
    useEffect(() => { writeCache('watches',       watches);       }, [watches]);
    useEffect(() => { writeCache('favorites',      [...favorites]); }, [favorites]);
    useEffect(() => { writeCache('favoritesOrder', favoritesOrder); }, [favoritesOrder]);
    useEffect(() => { writeCache('modes',          modes);          }, [modes]);
    useEffect(() => { writeCache('activeModeCid',  activeModeCid);  }, [activeModeCid]);

    // ---- Page stack --------------------------------------------------------
    // Navigation stack + browser-history sync lives in useNavStack. The restore
    // orchestration (firstConnect / endpoint-deferred) stays here since it
    // depends on App connection + endpoint state.
    const {
        pageStack,
        pushPage: pushPageUnguarded,
        popPage,
        goHome,
        applyRestoredStack,
        navGuardRef,
    } = useNavStack();

    // Route guard, entry side: refuse to push a page the user's policy doesn't
    // allow (see PAGE_COMMAND). Every navigation in the app funnels through
    // this wrapper — App's open* helpers and pages via useNav().pushPage.
    const pushPage = (descriptor) => {
        if (!pageAllowed(user, descriptor)) return;
        pushPageUnguarded(descriptor);
    };

    // Route guard, backstop: if the stack ever contains a forbidden page —
    // a stale cached stack restored from a previous role, or a live role
    // downgrade while the page is open — collapse to home.
    useEffect(() => {
        if (user && pageStack.some(p => !pageAllowed(user, p))) goHome();
    }, [user, pageStack]);

    // Upsert a saved routine into the list so other surfaces stay in sync.
    // A brand-new routine also arms the action pickers' "＋ New routine…" return.
    const upsertRoutine = (saved) => setRoutines(prev => {
        const i = prev.findIndex(r => r.routine_cid === saved.routine_cid);
        if (i === -1) { setLastCreatedRoutineId(saved.routine_cid); return [...prev, saved]; }
        const next = [...prev];
        next[i] = { ...next[i], ...saved };
        return next;
    });

    // Same for alerts (the alert editor calls onSaved with the full alert).
    const upsertAlert = (saved) => setAlerts(prev => {
        const i = prev.findIndex(a => a.alert_id === saved.alert_id);
        if (i === -1) { setLastCreatedAlertId(saved.alert_id); return [...prev, saved]; }
        const next = [...prev];
        next[i] = { ...next[i], ...saved };
        return next;
    });

    // Upsert a saved watch (watch) into the list so other surfaces stay in sync.
    // A brand-new watch also arms the routine editor's "＋ New watch…" return.
    const upsertWatch = (saved) => setWatches(prev => {
        const i = prev.findIndex(t => t.watch_cid === saved.watch_cid);
        if (i === -1) { setLastCreatedWatchId(saved.watch_cid); return [...prev, saved]; }
        const next = [...prev];
        next[i] = { ...next[i], ...saved };
        return next;
    });

    // An editor's "Delete …" footer pruned a record — drop it from the shared
    // list and pop back to the manager (which already reflects the removal).
    const removeWatch = (watch_cid) => { setWatches(prev => prev.filter(t => t.watch_cid !== watch_cid)); popPage(); };
    const removeRoutine = (routine_cid) => { setRoutines(prev => prev.filter(r => r.routine_cid !== routine_cid)); popPage(); };
    const removeAlert   = (alert_id)    => { setAlerts(prev => prev.filter(a => a.alert_id !== alert_id));       popPage(); };

    // Upsert a saved mode into the list. A brand-new mode arms the watch editor's
    // "＋ New mode…" return, and the very first mode created is auto-activated
    // (matching the previous inline-editor behavior).
    const upsertMode = (saved) => {
        const isNew = !modes.some(m => m.mode_cid === saved.mode_cid);
        setModes(prev => {
            const i = prev.findIndex(m => m.mode_cid === saved.mode_cid);
            if (i === -1) { setLastCreatedModeId(saved.mode_cid); return [...prev, saved]; }
            const next = [...prev];
            next[i] = { ...next[i], ...saved };
            return next;
        });
        if (isNew && modes.length === 0) send(COMMANDS.MODE_SET, { mode_cid: saved.mode_cid }).catch(() => {});
    };

    // Once devices are loaded for a signed-in user, honour a ?device deep link
    // (from a notification) by opening that device's page.
    useEffect(() => {
        const node_cid = deepLinkDeviceRef.current;
        if (!node_cid || !user || !(devices?.length)) return;
        deepLinkDeviceRef.current = null;
        openDeviceOrService(node_cid);
    }, [devices, user]); // eslint-disable-line react-hooks/exhaustive-deps

    // Endpoint-dependent restore — properties needs endpoints loaded to merge
    // primary_attrs. If a saved stack contains 'properties', defer the restore.
    const pendingRestore = useRef(null);

    // Page-stack restore must run only once on initial mount, never on
    // subsequent reconnects (those would clobber the user's current navigation
    // and pollute browser history).
    const restoredOnceRef = useRef(false);

    useEffect(() => {
        if (endpoints.length === 0 || !pendingRestore.current) return;
        const stack = pendingRestore.current;
        pendingRestore.current = null;
        applyRestoredStack(stack);
    }, [endpoints]);

    // ---- Live state patch refs (set by the pages themselves) ---------------
    const devicePatchRef  = useRef(null); // updated by ServiceDetailPage
    const controlPatchRef = useRef(null); // updated by DeviceControlPage
    const propsPatchRef   = useRef(null); // updated by DevicePropertiesPage
    // Pub/sub channel for TIMER_UPDATED / TIMER_FIRED / TIMER_CANCELLED. Any
    // component that needs to react to timer activity registers via
    // useSubscribeTimerEvents(); we fan every timer event to the whole Set.
    const timerListenersRef = useRef(new Set());
    const subscribeTimerEvents = useCallback(fn => {
        timerListenersRef.current.add(fn);
        return () => timerListenersRef.current.delete(fn);
    }, []);
    // Pub/sub channel for CHAT_MESSAGE (a new AI-conversation message).
    const notesListenersRef = useRef(new Set());
    const subscribeNotesEvents = useCallback(fn => {
        notesListenersRef.current.add(fn);
        return () => notesListenersRef.current.delete(fn);
    }, []);
    // Pub/sub channel for NOTIFICATION_POSTED / NOTIFICATION_ACKED (inbox card).
    const notificationListenersRef = useRef(new Set());
    const subscribeNotificationEvents = useCallback(fn => {
        notificationListenersRef.current.add(fn);
        return () => notificationListenersRef.current.delete(fn);
    }, []);

    // ---- Authoritative single-device refresh -------------------------------

    /**
     * Re-fetch ONE device and drop it into the list, replacing whatever the
     * optimistic patch guessed.
     *
     * ★ THE PATCHES ARE A GUESS AND THIS IS THE ANSWER. A broadcast carries the
     * fields that changed, so applying it means re-deriving, on this side, what
     * the server's projection would have said — for every field, forever. That
     * is the same one-truth-in-N-places disease the naming work just finished
     * unpicking, and it had already produced a bug: a device rename painted its
     * name onto the first service, because the handler still believed the two
     * were one thing. Patch for the instant feel, then ask.
     *
     * ⚠ EDIT PATHS ONLY — never protocol traffic. `status`, `enabled` and
     * cluster state fire per device on every boot sync and every offline flap;
     * a refetch on those would be a request storm for data the in-place patch
     * already handles correctly. What earns a refetch is a person having just
     * saved something, which is rare, deliberate, and exactly when a stale card
     * is most visible.
     *
     * Failure is silent by design: the optimistic patch is already on screen and
     * is right in the ordinary case, so a dropped refresh costs the derived
     * wording until the next one, not a broken view.
     */
    const refreshDevice = useCallback((device_cid) => {
        if (!device_cid) return;
        send(COMMANDS.DEVICE_GET, { device_cid })
            .then(result => {
                const fresh = result?.device;
                if (!fresh?.device_cid) return;
                // ⚠ MERGED, NOT REPLACED. DEVICE_GET and DEVICE_GET_ALL are two
                // projections of one row and they are NOT key-for-key identical:
                // the list adds `is_new` and `date_commissioned`, which the
                // single-device shape has never carried. Assigning `fresh` over
                // the row would drop them — a freshly-commissioned device would
                // silently leave the home page's "Newly Commissioned" section
                // the first time anybody renamed it.
                //
                // The merge is the right shape even if the two were identical
                // today: the fields this refresh is authoritative about are
                // exactly the ones it sends, and a key it does not send is a key
                // it has no opinion on.
                setDevices(prev => prev.map(d =>
                    d.device_cid === fresh.device_cid ? { ...d, ...fresh } : d
                ));
            })
            .catch(() => {});
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- Remove device ---------------------------------------------------------

    // ---- Toast -------------------------------------------------------------
    const [toastMsg,     setToastMsg]     = useState('');
    const [toastVisible, setToastVisible] = useState(false);
    const toastTimerRef = { current: null };

    function showToast(msg) {
        setToastMsg(msg);
        setToastVisible(true);
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToastVisible(false), 4500);
    }

    // ---- Discovery (commissionable devices "waiting to be added") ----------
    // Single source held here, shared by Home + Devices. DISCOVERY_CHANGED bumps
    // the tick; the effect below (after send exists) refetches discovery.list.
    const [discovered,    setDiscovered]    = useState([]);
    const [discoveryTick, setDiscoveryTick] = useState(0);

    // ---- WebSocket ---------------------------------------------------------

    const handleEvent = useCallback((event, data) => {
        if (
            event === EVENTS.DEVICE_ADDED ||
            event === EVENTS.DEVICE_REMOVED ||
            event === EVENTS.DEVICE_LIST_CHANGED
        ) {
            // Re-fetch the device list and endpoint list on structural changes.
            // A freshly-commissioned device is surfaced by its server-set is_new
            // flag (the home page's "Newly Commissioned Devices" section), so no
            // client-side diffing is needed here — just take the fresh list.
            send(COMMANDS.DEVICE_GET_ALL)
                .then(result => setDevices(result.devices || []))
                .catch(() => {});
            send(COMMANDS.ENDPOINT_GET_ALL)
                .then(result => setEndpoints(result.endpoints || []))
                .catch(() => {});
            // Group membership changes also broadcast DEVICE_LIST_CHANGED — keep
            // the raw groups list (used by home, watches, routines) in sync too.
            send(COMMANDS.GROUP_GET_ALL)
                .then(result => setGroups(result.groups || []))
                .catch(() => {});
        } else if (event === EVENTS.SERVICE_UPDATED) {
            setDevices(prev => prev.map(d => {
                if (!d.services?.some(s => s.endpoint_cid === data.endpoint_cid)) return d;
                return {
                    ...d,
                    services: d.services.map(s =>
                        s.endpoint_cid === data.endpoint_cid
                            ? { ...s, name: data.name }
                            : s
                    ),
                };
            }));
            setEndpoints(prev => prev.map(ep =>
                ep.endpoint_cid === data.endpoint_cid
                    ? { ...ep, name: data.name }
                    : ep
            ));
        } else if (event === EVENTS.DEVICE_UPDATED) {
            if (data.status !== undefined) {
                if (data.status === 1) {
                    // Re-fetch on coming online to restore fresh data
                    send(COMMANDS.DEVICE_GET_ALL)
                        .then(result => setDevices(result.devices || []))
                        .catch(() => {});
                    send(COMMANDS.ENDPOINT_GET_ALL)
                        .then(result => setEndpoints(result.endpoints || []))
                        .catch(() => {});
                } else {
                    // Offline — patch status in-place on all rows for this node
                    setDevices(prev => prev.map(d =>
                        d.node_cid === data.node_cid ? { ...d, status: data.status } : d
                    ));
                    setEndpoints(prev => prev.map(ep =>
                        ep.node_cid === data.node_cid ? { ...ep, status: data.status } : ep
                    ));
                }

                // A node status change moves it in and out of the unavailable_cids
                // the server derives for any routine or watch that references it.
                // Re-fetch both so the home screen issues list reflects it at once.
                send(COMMANDS.ROUTINE_GET_ALL)
                    .then(result => setRoutines(result.routines || []))
                    .catch(() => {});
                send(COMMANDS.WATCH_GET_ALL)
                    .then(result => setWatches(result.watches || []))
                    .catch(() => {});
            } else if (data.offline_acked !== undefined) {
                // An offline issue was acknowledged (or cleared) — patch the flag
                // in place, keyed on node_cid like the offline-status patch above.
                // Drives the home page's Current Issues filter; the card/page,
                // which read status, are unaffected and keep showing offline.
                setDevices(prev => prev.map(d =>
                    d.node_cid === data.node_cid ? { ...d, offline_acked: data.offline_acked } : d
                ));
            } else if (data.enabled !== undefined) {
                // A device was taken out of service (or put back). Patched in
                // place, keyed on node_cid — `status` is untouched on purpose,
                // because the device's reachability has not changed and the two
                // must not be conflated on this side either.
                //
                // Watches and routines are re-fetched for the same reason a
                // status change re-fetches them: an out-of-service device fires
                // nothing, so anything that references it has stopped working
                // and the home page's issue lists have to say so.
                setDevices(prev => prev.map(d =>
                    d.node_cid === data.node_cid ? { ...d, enabled: data.enabled } : d
                ));
                send(COMMANDS.ROUTINE_GET_ALL)
                    .then(result => setRoutines(result.routines || []))
                    .catch(() => {});
                send(COMMANDS.WATCH_GET_ALL)
                    .then(result => setWatches(result.watches || []))
                    .catch(() => {});
            } else if (data.service_enabled !== undefined) {
                // ONE SERVICE was taken out of service (or put back) — the
                // second, independent level of the flag above (migration 2009).
                // Keyed on endpoint_cid, and it must NOT touch the device's own
                // `enabled`: a card shows both facts at once, so folding either
                // into the other would erase which of them the user actually set.
                setDevices(prev => prev.map(d => {
                    if (!d.services?.some(s => s.endpoint_cid === data.endpoint_cid)) return d;
                    return {
                        ...d,
                        services: d.services.map(s =>
                            s.endpoint_cid === data.endpoint_cid
                                ? { ...s, enabled: data.service_enabled }
                                : s
                        ),
                    };
                }));
                // Same reason the device-level branch refetches: a muted service
                // fires nothing, so records pointing at it have stopped working.
                send(COMMANDS.ROUTINE_GET_ALL)
                    .then(result => setRoutines(result.routines || []))
                    .catch(() => {});
                send(COMMANDS.WATCH_GET_ALL)
                    .then(result => setWatches(result.watches || []))
                    .catch(() => {});
            } else if (data.is_new !== undefined) {
                // A newly-commissioned device was acknowledged — patch the flag in
                // place, keyed on node_cid, so it leaves the home page's "Newly
                // Commissioned Devices" section without a full refetch.
                setDevices(prev => prev.map(d =>
                    d.node_cid === data.node_cid ? { ...d, is_new: data.is_new } : d
                ));
            } else if (data.device_cid) {
                // When a service is updated (service_image, etc.), Kits that contain that
                // service need to be rebuilt since they're constructed dynamically from the
                // underlying services. Refetch the full device list to rebuild Kits.
                if (data.endpoint_cid && data.service_image !== undefined) {
                    send(COMMANDS.DEVICE_GET_ALL)
                        .then(result => setDevices(result.devices || []))
                        .catch(() => {});
                    return;
                }

                // User-facing fields updated (name, location_id, importance,
                // service-level updates). Patched in place so the change shows
                // instantly; refreshDevice below then lands the AUTHORITATIVE
                // row behind it. Only overwrite keys actually present in the
                // broadcast — partial updates must not clobber other fields.
                //
                // ⚠ A DEVICE RENAME TOUCHES THE DEVICE AND NOTHING ELSE. This
                // used to copy the new name onto the lowest-sort service too,
                // back when renaming a single-service device really did rename
                // its one service. It was the fifth copy of that rule, and the
                // last to be found: the server stored only the device's name, so
                // the card showed a service wearing its device's name until the
                // next refresh threw the invention away.
                setDevices(prev => prev.map(d => {
                    if (d.device_cid !== data.device_cid) return d;
                    const patch = {};
                    if (data.name         !== undefined) patch.name         = data.name;
                    if (data.location_id  !== undefined) patch.location_id  = data.location_id;
                    if (data.importance !== undefined) patch.importance = data.importance;

                    // A reorder restamps sort; per-service settings ride on
                    // endpoint_cid. Rebuild the services array so it stays the
                    // single source of truth for order.
                    const orderUpdate = Array.isArray(data.service_order) ? data.service_order : null;
                    if (orderUpdate || data.endpoint_cid) {
                        const orderIdx = orderUpdate ? new Map(orderUpdate.map((cid, i) => [cid, i])) : null;
                        patch.services = [...(d.services || [])]
                            .map(s => {
                                let ns = s;
                                if (orderIdx?.has(s.endpoint_cid)) ns = { ...ns, sort: orderIdx.get(s.endpoint_cid) };
                                // Per-service updates (service_image, level_curve_cid, user_override_seconds, etc.)
                                if (data.endpoint_cid === s.endpoint_cid) {
                                    const servicePatch = {};
                                    if (data.service_image !== undefined) servicePatch.service_image = data.service_image;
                                    if (data.level_curve_cid !== undefined) servicePatch.level_curve_cid = data.level_curve_cid;
                                    if (data.user_override_seconds !== undefined) servicePatch.user_override_seconds = data.user_override_seconds;
                                    if (data.override_engages_hold !== undefined) servicePatch.override_engages_hold = data.override_engages_hold;
                                    if (data.override_indicator_cid !== undefined) servicePatch.override_indicator_cid = data.override_indicator_cid;
                                    if (Object.keys(servicePatch).length > 0) ns = { ...ns, ...servicePatch };
                                }
                                return ns;
                            })
                            .sort((a, b) => (a.sort ?? a.endpoint_id ?? 0) - (b.sort ?? b.endpoint_id ?? 0));
                    }
                    return { ...d, ...patch };
                }));

                // …and then ask the server what the row actually says.
                refreshDevice(data.device_cid);
            }
        } else if (event === EVENTS.MODE_CHANGED) {
            const mode = data.mode;
            setActiveModeCid(mode ? mode.mode_cid : null);
            if (mode) {
                setModes(prev => prev.map(m => ({ ...m, is_active: m.mode_cid === mode.mode_cid ? 1 : 0 })));
            }
        } else if (
            event === EVENTS.TIMER_UPDATED         ||
            event === EVENTS.TIMER_FIRED           ||
            event === EVENTS.TIMER_CANCELLED       ||
            event === EVENTS.OVERRIDE_HOLD_CHANGED ||
            event === EVENTS.WATCH_HOLD_STARTED  ||
            event === EVENTS.WATCH_HOLD_CLEARED  ||
            event === EVENTS.WATCH_HOLD_FIRED    ||
            event === EVENTS.SCHEDULE_DO_ARMED
        ) {
            // Hold countdowns and schedule next-fires live on watches — refresh
            // so countdown lists and "next fire" labels stay current.
            if (event === EVENTS.WATCH_HOLD_STARTED ||
                event === EVENTS.WATCH_HOLD_CLEARED ||
                event === EVENTS.WATCH_HOLD_FIRED   ||
                event === EVENTS.SCHEDULE_DO_ARMED) {
                send(COMMANDS.WATCH_GET_ALL)
                    .then(result => setWatches(result.watches || []))
                    .catch(() => {});
            }
            timerListenersRef.current.forEach(fn => {
                try { fn(); } catch { /* listener errors must not abort fan-out */ }
            });
        } else if (event === EVENTS.CHAT_MESSAGE) {
            // A new AI-conversation message — fan to the Notes chat (if open) so
            // it appends live. Pass the payload ({ owner_user_id, message }).
            notesListenersRef.current.forEach(fn => {
                try { fn(data); } catch { /* listener errors must not abort fan-out */ }
            });
        } else if (event === EVENTS.NOTES_CHANGED) {
            // A card changed server-side (e.g. the AI created one). Fan to the
            // Notes page so it re-syncs live. Tagged so subscribers can tell it
            // apart from a CHAT_MESSAGE (which carries `message`); the chat
            // subscriber ignores payloads without a message.
            notesListenersRef.current.forEach(fn => {
                try { fn({ ...data, notes_changed: true }); } catch { /* listener errors must not abort fan-out */ }
            });
        } else if (event === EVENTS.NOTIFICATION_POSTED || event === EVENTS.NOTIFICATION_ACKED) {
            // A new in-app notification or an ack (possibly from another device)
            // — refresh the home inbox card.
            notificationListenersRef.current.forEach(fn => {
                try { fn(); } catch { /* listener errors must not abort fan-out */ }
            });
        } else if (event === EVENTS.USER_ROLE_CHANGED) {
            // An admin changed someone's role. If it's us, update our role in
            // place so role-gated UI (e.g. the Developer cards) reacts live —
            // no log-out/in needed. The server already enforces the new role on
            // every request regardless of this client-side update.
            setUser(prev =>
                prev && prev.user_id === data.user_id
                    ? { ...prev,
                        role:             data.role,
                        caps:             data.caps             ?? prev.caps,
                        allowed_commands: data.allowed_commands ?? prev.allowed_commands }
                    : prev
            );
        } else if (event === EVENTS.ADAPTER_INFO_UPDATED) {
            setAdapterInfo(data);
        } else if (event === EVENTS.DISCOVERY_CHANGED) {
            // Commissionable set changed — refetch (effect keys on the tick).
            setDiscoveryTick(t => t + 1);
        } else if (event === EVENTS.CLUSTER_STATE_CHANGE) {
            // Update card display values and detail screens simultaneously
            const parsed = parseId(data.attribute_cid);
            if (parsed.depth >= 6) {
                const stamped = { ...data, last_changed: new Date().toISOString() };
                setEndpoints(prev => applyClusterStateToEndpoints(prev, stamped, parsed));
                setDevices(prev => applyClusterStateToDevices(prev, stamped, parsed));
                devicePatchRef.current?.(stamped, parsed);
                propsPatchRef.current?.(stamped, parsed);
                controlPatchRef.current?.(stamped, parsed);
            }
        }
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // Survives a PWA reload via sessionStorage so the reconnect branch fires
    // even after the page is killed and restored by the OS.
    const hasConnectedBefore = useRef(sessionStorage.getItem(CACHE_PREFIX + 'hasConnectedBefore') === '1');

    // Fires every authenticated data load. Called after USER_AUTH succeeds,
    // and after login or first-time password-set. Never called when there is
    // no valid session — every command here requires authentication.
    // Takes the freshly-authed user object (not App state — the setUser from
    // the same tick hasn't landed yet) so policy-gated fetches can consult
    // canRun: a plain user's session skips the authoring lists it is not
    // allowed to read instead of firing guaranteed-FORBIDDEN requests.
    function loadAuthenticatedData(authed_user) {
        const user_id = authed_user.user_id;
        send(COMMANDS.FAVORITE_GET_ALL, { user_id })
            .then(result => {
                setFavorites(new Set(result.cids));
                setFavoritesOrder(result.cids);
            })
            .catch(() => {});
        send(COMMANDS.DEVICE_GET_ALL)
            .then(result => setDevices(result.devices || []))
            .catch(() => showToast(t('app.load_devices_failed')));
        send(COMMANDS.ENDPOINT_GET_ALL)
            .then(result => setEndpoints(result.endpoints || []))
            .catch(() => {});
        send(COMMANDS.GROUP_GET_ALL)
            .then(result => setGroups(result.groups || []))
            .catch(() => {});
        send(COMMANDS.MODE_GET_ALL)
            .then(result => {
                setModes(result.modes || []);
                setActiveModeCid(result.activeMode?.mode_cid ?? null);
            })
            .catch(() => {});
        send(COMMANDS.LOCATION_GET_ALL)
            .then(result => setLocations(result.locations || []))
            .catch(() => {});
        send(COMMANDS.ROUTINE_GET_ALL)
            .then(result => setRoutines(result.routines || []))
            .catch(() => {});
        if (canRun(authed_user, COMMANDS.ALERT_LIST)) {
            send(COMMANDS.ALERT_LIST, {})
                .then(result => setAlerts(result.alerts || []))
                .catch(() => {});
        }
        if (canRun(authed_user, COMMANDS.WATCH_GET_ALL)) {
            send(COMMANDS.WATCH_GET_ALL)
                .then(result => setWatches(result.watches || []))
                .catch(() => {});
        }
    }

    function onConnected() {
        setConnected(true);

        // Invite/reset claim in progress — don't auto-auth a stale token; let the
        // set-password screen drive the flow.
        if (inviteTokenRef.current) return;

        // No session — show the login screen and send nothing. We must bail
        // before the reconcile below: hasConnectedBefore survives a sign-out
        // reload via sessionStorage, but that must not drive an unauthenticated
        // USER_AUTH / data load.
        const storedToken = localStorage.getItem('auto_token');
        if (!storedToken) {
            setNeedsLogin(true);
            return;
        }

        const firstConnect = !hasConnectedBefore.current;
        if (firstConnect) {
            hasConnectedBefore.current = true;
            sessionStorage.setItem(CACHE_PREFIX + 'hasConnectedBefore', '1');
        }

        // Reconcile the FULL server state on every (re)connect — not just on the
        // first one. The summary cards and Current Issues live off long-lived
        // client state whose node status, structure, and broken flags only come
        // from this load. Relying on transient broadcasts to survive a
        // disconnect — which is exactly when a device flaps offline→online —
        // left that state permanently stale until a fresh browser session. The
        // device page never drifts because it refetches on open; this applies
        // the same pull-from-server reconcile globally.
        send(COMMANDS.USER_AUTH)
            .then(result => {
                setUser(result.user);
                setAiAgent(!!result.ai_agent);
                setTheme(result.user.settings.theme);
                localStorage.setItem('theme', result.user.settings.theme);
                loadAuthenticatedData(result.user);
            })
            .catch(() => {
                setToken(null);
                setNeedsLogin(true);
            });

        // Restore saved page stack only on the very first connect — reconnects
        // must preserve the user's current navigation.
        if (firstConnect && !restoredOnceRef.current) {
            restoredOnceRef.current = true;
            const saved = (() => {
                try { return JSON.parse(sessionStorage.getItem(STACK_KEY)); }
                catch { return null; }
            })();
            if (Array.isArray(saved) && saved.length > 1 && saved[0]?.page === 'favorites') {
                if (saved.some(p => p.page === 'properties')) {
                    pendingRestore.current = saved;
                } else {
                    applyRestoredStack(saved);
                }
            }
        }
    }

    const { send, setToken } = useWebSocket({
        onConnected,
        onDisconnected: () => setConnected(false),
        onEvent: handleEvent,
        onStatus: setConnStatus,
    });

    // Load the commissionable set on (re)connect and whenever DISCOVERY_CHANGED
    // bumps the tick. Gated on the command's own capability, so a user who can't
    // manage devices never issues a request that would just fail closed.
    useEffect(() => {
        if (!connected || !canRun(user, COMMANDS.DISCOVERY_LIST)) { setDiscovered([]); return; }
        send(COMMANDS.DISCOVERY_LIST, {})
            .then(r => setDiscovered(r?.devices || []))
            .catch(() => {});
    }, [connected, discoveryTick, user, send]);

    const dismissDiscovered = useCallback((discovery_id) => {
        send(COMMANDS.DISCOVERY_DISMISS, { discovery_id }).catch(() => {});
    }, [send]);

    // ---- Login -------------------------------------------------------------

    function handleLogin(loggedInUser, token, aiAgent) {
        setToken(token);
        setUser(loggedInUser);
        // USER_AUTH only runs on socket connect, and logging in doesn't reconnect
        // — so the login response has to carry this or the AI surface stays
        // hidden until the next reload.
        setAiAgent(!!aiAgent);
        setNeedsLogin(false);
        setTheme(loggedInUser.settings.theme);
        localStorage.setItem('theme', loggedInUser.settings.theme);
        loadAuthenticatedData(loggedInUser);
    }

    function handleDisclaimerAccepted(updatedUser) {
        setUser(updatedUser);
    }

    async function handleSignOut() {
        try { await send(COMMANDS.USER_LOGOUT); } catch { /* ignore */ }
        setToken(null);
        // Clear cached identity so "logged out = no offline access" is enforced
        // by the data, not just the login gate: drop the email and every cached
        // value (user, device data, hasConnectedBefore, …).
        clearEmail();
        clearCache();
        window.location.reload();
    }

    function handlePasswordSet(loggedInUser, token) {
        setToken(token);
        setUser(loggedInUser);
        setNeedsPasswordSetup(false);
        setSetupUserId(null);
        setInviteToken(null);
        inviteTokenRef.current = null;
        setTheme(loggedInUser.settings.theme);
        localStorage.setItem('theme', loggedInUser.settings.theme);
        loadAuthenticatedData(loggedInUser);
    }

    // ---- Properties save ---------------------------------------------------

    async function handleSaveProperties(_nodeRename, endpointRenames, _locationChange, epLocationChange) {
        for (const ep of endpointRenames) {
            await send(COMMANDS.ENDPOINT_RENAME, ep);
        }
        if (epLocationChange) {
            await send(COMMANDS.ENDPOINT_SET_LOCATION, epLocationChange);
        }

        // Patch endpoint names and locations into the flat endpoint list and
        // device services list in-place (optimistic update — the SERVICE_UPDATED
        // event will also patch these but local feedback should be immediate).
        if (endpointRenames.length > 0 || epLocationChange) {
            const epRenameMap = Object.fromEntries(endpointRenames.map(e => [e.endpoint_cid, e]));
            setEndpoints(prev => prev.map(ep => {
                const rename     = epRenameMap[ep.endpoint_cid];
                const epLocMatch = epLocationChange && ep.endpoint_cid === epLocationChange.endpoint_cid;
                if (!rename && !epLocMatch) return ep;
                return {
                    ...ep,
                    ...(rename ? { name: rename.name } : {}),
                    ...(epLocMatch ? {
                        location_id:           epLocationChange.location_id,
                        effective_location_id: epLocationChange.location_id,
                    } : {}),
                };
            }));

            if (endpointRenames.length > 0) {
                setDevices(prev => prev.map(d => {
                    if (!d.services?.some(s => epRenameMap[s.endpoint_cid])) return d;
                    return {
                        ...d,
                        services: d.services.map(s => {
                            const rename = epRenameMap[s.endpoint_cid];
                            return rename ? { ...s, name: rename.name } : s;
                        }),
                    };
                }));
            }
        }

        showToast(t('app.saved'));
    }

    // ---- Nav callbacks (pushPage wrappers that also refresh data) ---------

    async function openLocationManager() {
        pushPage({ page: 'location' });
        const result = await send(COMMANDS.LOCATION_GET_ALL).catch(() => null);
        if (result) setLocations(result.locations || []);
    }

    // Central device/service navigation. Groups & kits (device_cid, no node) open
    // the container page; everything else is a real device and opens a concrete
    // service page — a specific service when ep_filter is given, otherwise the
    // device's first service (the device page is retired, so a whole-device tap
    // resolves to a service here).
    const openDeviceOrService = (node_cid, ep_filter = null, device_cid = null) => {
        if (device_cid && !node_cid) {
            pushPage({ page: 'container', node_cid: null, ep_filter: null, device_cid });
            return;
        }
        pushPage({
            page:       'service',
            node_cid,
            ep_filter:  ep_filter ?? firstServiceEpFilter(devices, node_cid),
            device_cid: null,
        });
    };

    const openWatchesManager        = () => pushPage({ page: 'watches' });
    const openSchedulesManager      = () => pushPage({ page: 'schedules' });
    const openScheduleEdit          = (opts = null) => pushPage({ page: 'schedule_edit', schedule: opts?.schedule ?? null, _editKey: Date.now() });
    const openCurvesManager         = () => pushPage({ page: 'curves' });
    const openCurveEdit             = (opts = null) => pushPage({ page: 'curve_edit', curve: opts?.curve ?? null, _editKey: Date.now() });
    const openSpecialDates          = () => pushPage({ page: 'special_dates' });
    const openRoutineManager        = () => pushPage({ page: 'routine' });
    const openRoutineEdit           = (routine_cid = null, opts = {}) => pushPage({ page: 'routine_edit', routine_cid, ...opts });
    // Open the watch editor page. `opts` carries the watch summary to edit
    // (null for new), the locked source (device page), and the creation `intent`
    // ('condition' | 'do') that fixes the editor mode for a new watch. A
    // fresh _editKey forces the keyed editor to remount per invocation.
    const openWatchEdit             = (opts = null) => pushPage({
        page:         'watch_edit',
        watch:      opts?.watch ?? null,
        presetSource: opts?.presetSource ?? null,
        intent:       opts?.intent ?? 'condition',
        addSource:    opts?.addSource ?? false,
        controlTarget: opts?.controlTarget ?? null,
        _editKey:     Date.now(),
    });
    // Open whatever a cid is "about": a device/service, a group, a routine, or a
    // watch — the client twin of the server's _targetCidFromContext. Routes by cid
    // kind (Wtch./Rout./Group./protocol-prefixed device cid). Silently no-ops for
    // an absent or no-longer-existing target so a stale reference can never land
    // on a blank page.
    //
    // This is the ONE "take me to the source" resolver. Anything that shows the
    // user a record and lets them tap through to it routes here rather than
    // picking an opener itself — a surface that chose its own was how the Home
    // page's issue rows ended up inert while notifications worked.
    const navigateToCid = (cid) => {
        if (!cid) return;
        const { type_id, node_cid, endpoint_cid } = parseId(cid);
        if (type_id === ENTITY.WATCH) {
            const watch = (watches || []).find(w => w.watch_cid === cid);
            if (watch) openWatchEdit({ watch });
            return;
        }
        if (type_id === ENTITY.ROUTINE) {
            if ((routines || []).some(r => r.routine_cid === cid)) openRoutineEdit(cid);
            return;
        }
        if (type_id === ENTITY.GROUP) {
            if ((groups || []).some(g => g.cluster_group_cid === cid)) openDeviceOrService(null, null, cid);
            return;
        }
        if (type_id === ENTITY.WATCH_SOURCE) {
            // A switched-off Run row hung off ONE time-frame: its owner is the
            // source, not the watch. Resolve back to the record whose editor
            // holds that row — the Do grid renders each time-frame's Run list
            // inside the watch/schedule editor, so that is where the user lands.
            const watch = (watches || []).find(w =>
                (w.sources || []).some(s => s.source_cid === cid));
            if (watch) openWatchEdit({ watch });
            return;
        }
        if (type_id === ENTITY.MODE) {
            // A switched-off On Select / On Deselect row; its owner is the mode.
            const mode = (modes || []).find(m => m.mode_cid === cid);
            if (mode) openModeEdit(mode);
            return;
        }
        if (type_id === ENTITY.CURVE) {
            // From the Broken inventory: a curve with no points, or one whose
            // sun-based points cannot be placed until the home location is set.
            // ⚠ App holds no curve list — the library page fetches its own — so
            // this routes THROUGH that page rather than opening the editor with
            // a cid it cannot turn into a curve (initialCurve without rows reads
            // as a NEW curve). It also leaves the library on the back stack,
            // which is where Back should land.
            pushPage({ page: 'curves', open_cid: cid });
            return;
        }
        if (type_id === ENTITY.ALERT) {
            // Reached from the System Monitor's disabled inventory: a switched-off
            // alert, and — the case that matters more — a switched-off ACTION on
            // an alert, whose owner cid is the alert itself. Both land in the
            // alert editor, where the action list is.
            const alert = (alerts || []).find(a => a.alert_id === cid);
            if (alert) openAlertEdit(alert);
            return;
        }
        // Otherwise a protocol device/service cid: land on that service (or the
        // device's first service when the target is only node-deep, e.g. an
        // offline/online alert).
        if (node_cid && (devices || []).some(d => d.node_cid === node_cid)) {
            openDeviceOrService(node_cid, endpoint_cid ?? null);
        }
    };

    // Open what ONE run-list row points at — a routine or an alert — in its own
    // editor. One opener for the whole row rather than one per kind: a row is
    // tappable or it is not, and a routine-only opener is exactly how the alert
    // rows in a watch's Run list ended up inert while the routine rows beside
    // them opened. Alerts route through navigateToCid, which already owns the
    // id → record lookup and the guard against a link that no longer resolves.
    const openRunItem = (item) => {
        if (itemKind(item) === 'alert') { navigateToCid(itemId(item)); return; }
        // hideWatches: the watch/mode that runs this routine is open behind the
        // editor, so the routine's own "Fired by" list is noise.
        openRoutineEdit(itemId(item), { hideWatches: true });
    };

    const openServiceBehaviors      = (node_cid, service) => pushPage({ page: 'service_behaviors', node_cid, service });
    const openGroupBehaviors        = (group) => pushPage({ page: 'service_behaviors', group });
    const openSettingsManager       = () => pushPage({ page: 'settings' });
    const openAccount               = () => pushPage({ page: 'account' });
    const openAlerts                = () => pushPage({ page: 'alerts' });
    // Open the alert editor page. `alert` is the summary to edit (alert_id null
    // for a new draft). A fresh _editKey forces the keyed editor to remount.
    const openAlertEdit             = (alert = null) => pushPage({ page: 'alert_edit', alert, _editKey: Date.now() });
    const openNotes                 = () => pushPage({ page: 'notes' });
    // `focus` deep-links a card on the page (see ServerConfigPage's focus prop).
    // Passed by anything that can name the setting it needs fixed — a broken
    // schedule's reason line sends the user straight to Home Location rather
    // than to the top of a long page.
    // `focus` deep-links a card on the page (see ServerConfigPage's focus prop).
    // ⚠ Type-checked, not merely truthy: these handlers are also used directly
    // as onClick, where React hands the callback a synthetic EVENT — which is
    // very truthy and would ride into pushPage as a focus token.
    const openServerConfig          = (focus = null) =>
        pushPage({ page: 'server_config', ...(typeof focus === 'string' ? { focus } : {}) });
    const openUserAdmin             = () => pushPage({ page: 'user_admin' });
    // Open the user editor page. `account` is the user to edit (user_id null for
    // a new invite draft). A fresh _editKey forces the keyed editor to remount.
    const openUserEdit              = (account = null, roles = []) => pushPage({ page: 'user_edit', account, roles, _editKey: Date.now() });

    // Subsystem monitor deep links. The table lives in utils/subsystemRoutes.js
    // — a switch here said it was "the one table" while the strip kept a second
    // list of which icons were tappable, and the two disagreed about two of the
    // eight subsystems. A route row IS a pushPage descriptor, so this hands it
    // straight over; keys with no destination render inert and never arrive.
    const openSubsystem = (key) => {
        const Route_ = subsystemRoute(key);
        if (Route_) pushPage({ ...Route_ });
    };

    // ---- Mode actions ------------------------------------------------------

    const openModeEdit = (mode = null) => pushPage({ page: 'mode_edit', mode, _editKey: Date.now() });

    async function handleModeActivate(mode_cid) {
        await send(COMMANDS.MODE_SET, { mode_cid }).catch(() => {});
    }

    async function handleModeDeactivate() {
        await send(COMMANDS.MODE_CLEAR).catch(() => {});
    }

    // ---- Location actions --------------------------------------------------

    async function handleLocationCreate(name, parent_id) {
        const result = await send(COMMANDS.LOCATION_CREATE, { name, parent_id });
        setLocations(prev => [...prev, result.location]);
        setLastCreatedLocationId(result.location.location_id);
    }

    async function handleLocationUpdate(location_id, name) {
        const result = await send(COMMANDS.LOCATION_UPDATE, { location_id, name });
        setLocations(prev => prev.map(l => l.location_id === location_id ? result.location : l));
    }

    async function handleLocationDelete(location_id, force = false) {
        const result = await send(COMMANDS.LOCATION_DELETE, { location_id, force });
        if (!force) return result; // probe — caller handles confirmation
        setLocations(prev => prev
            .filter(l => l.location_id !== location_id)
            .map(l => l.parent_id === location_id ? { ...l, parent_id: result.promoted_to } : l)
        );
        setDevices(prev => prev.map(d =>
            d.location_id === location_id ? { ...d, location_id: null } : d
        ));
    }

    async function handleLocationMove(location_id, new_parent_id) {
        const result = await send(COMMANDS.LOCATION_MOVE, { location_id, new_parent_id });
        const updatedMap = Object.fromEntries(result.updated.map(l => [l.location_id, l]));
        setLocations(prev => prev.map(l => updatedMap[l.location_id] ?? l));
    }

    // Assign (or, with location_id null, unassign) a device's location. Used by
    // the location page's "devices here" picker. Optimistically patch the store
    // so the picker's checkmark flips immediately; the DEVICE_UPDATED broadcast
    // confirms.
    async function handleSetDeviceLocation(device_cid, location_id) {
        setDevices(prev => prev.map(d => d.device_cid === device_cid ? { ...d, location_id } : d));
        try {
            await send(COMMANDS.DEVICE_UPDATE, { device_cid, location_id });
        } catch (e) {
            showToast(t('app.move_device_failed', { error: e.message }));
        }
    }

    // ---- Commission --------------------------------------------------------

    async function handleCommission(setupCode) {
        await send(COMMANDS.MATTER_COMMISSION, { setupCode });
        // Device list will refresh via the device.added server event
    }

    // Phase 1b: pair a specific discovered device by id. The server resolves the
    // targeting (long discriminator) from its stored protocol_ref — the client
    // only supplies the id and the 8-digit setup PIN.
    async function handleCommissionTarget(discovery_id, setup_pin_code) {
        await send(COMMANDS.DISCOVERY_COMMISSION, { discovery_id, setup_pin_code });
        // Device list will refresh via the device.added server event
    }

    // Open the Group Editor for a brand-new group. Creation is DEFERRED: nothing
    // is written to the server until the user saves on back-out, so backing out
    // without keeping anything leaves the grid untouched (no placeholder flash).
    // container_kind tells the editor which empty container to synthesize.
    function handleNewGroup() {
        pushPage({ page: 'container', node_cid: null, ep_filter: null, device_cid: null, new_group: true, container_kind: 'group' });
    }

    // Open the Kit Editor for a brand-new kit (co-location viewport). Creation is
    // deferred the same way as a group (see handleNewGroup).
    function handleNewKit() {
        pushPage({ page: 'container', node_cid: null, ep_filter: null, device_cid: null, new_group: true, container_kind: 'kit' });
    }

    // ---- Render ------------------------------------------------------------

    if (needsPasswordSetup) {
        return <SetPasswordPage userId={setupUserId} inviteToken={inviteToken} send={send} onComplete={handlePasswordSet} />;
    }
    if (needsLogin) {
        return <LoginPage
            send={send}
            onLogin={handleLogin}
            onNeedsPasswordSetup={(userId) => {
                setNeedsPasswordSetup(true);
                setSetupUserId(userId);
                setNeedsLogin(false);
            }}
        />;
    }
    // Blocking gate: every account (new or pre-existing) must accept the
    // liability/suitability disclaimer at the current version before
    // reaching the app. Re-watches if DISCLAIMER_VERSION is ever bumped.
    if (user && user.disclaimer_version !== DISCLAIMER_VERSION) {
        return <DisclaimerPage send={send} onComplete={handleDisclaimerAccepted} onDecline={handleSignOut} />;
    }

    // Route top-level (hamburger) navigation through the active page's unsaved-
    // changes guard, so picking a destination while an editor is dirty shows its
    // discard prompt first and only jumps once the user confirms. The guard is
    // handed the navigation as its `proceed` callback (run on confirm); with no
    // guard, or nothing dirty, the jump happens immediately. goHome self-guards,
    // so onFavorites stays raw.
    // `page` is the destination's page key (singleton menu pages only). If it's
    // already the top of the stack, re-selecting it from the menu is a mis-tap —
    // stay put (keep scroll/filter state) instead of stacking a duplicate copy.
    const guardedNav = (action, page) => () => {
        if (page && pageStack[pageStack.length - 1]?.page === page) return;
        if (navGuardRef.current && !navGuardRef.current(action)) return;
        action();
    };

    // Same guard, for a destination that takes an ARGUMENT (a deep-link section).
    // ⚠ Kept separate rather than making guardedNav forward `...args`: most of
    // these are wired straight to onClick, so forwarding would pass a React
    // event to every action that currently expects none.
    const guardedNavTo = (action, page) => (arg) => {
        if (navGuardRef.current && !navGuardRef.current(() => action(arg))) return;
        action(arg);
    };

    const navValue = {
        pushPage,
        theme,
        onToggleTheme:       toggleTheme,
        onFavorites:         goHome,
        onNotes:             guardedNav(openNotes,             'notes'),
        onDevices:           guardedNav(() => pushPage({ page: 'devices' }), 'devices'),
        onLocationManager:   guardedNav(openLocationManager,   'location'),
        onWatchesManager:    guardedNav(openWatchesManager,    'watches'),
        onSchedulesManager:  guardedNav(openSchedulesManager,  'schedules'),
        onCurvesManager:     guardedNav(openCurvesManager,     'curves'),
        onRoutineManager:    guardedNav(openRoutineManager,    'routine'),
        onSettingsManager:   guardedNav(openSettingsManager,   'settings'),
        onAccount:           guardedNav(openAccount,           'account'),
        onAlerts:            guardedNav(openAlerts,            'alerts'),
        onServerConfig:      guardedNav(openServerConfig,      'server_config'),
        // Deep-link to one card on that page. Used by a reason line whose repair
        // is a server setting rather than an edit to the record being read.
        onServerConfigSection: guardedNavTo(openServerConfig,  'server_config'),
        onUserAdmin:         guardedNav(openUserAdmin,         'user_admin'),
    };

    const userValue = {
        user,
        settings:       user?.settings ?? {},
        updateSetting,
        onSignOut:      handleSignOut,
    };

    // Shared wiring for a RoutineList — the "＋ New routine / ＋ New alert…"
    // flow, and the tap that opens an already-linked row — spread into every page
    // that hosts an action picker (watch + mode editors). Both halves live in one
    // bundle so a page cannot pick up the picker and forget the opener, which is
    // how the mode editor's On Select / On Deselect rows stayed inert.
    // `active` and `alerts` are passed per-call-site (they vary by page).
    const actionPickerProps = {
        onOpenItem:          openRunItem,
        onCreateRoutine:     () => openRoutineEdit(null, { hideWatches: true }),
        onCreateAlert:       () => openAlertEdit(),
        newRoutineId:        lastCreatedRoutineId,
        newAlertId:          lastCreatedAlertId,
        onConsumeNewRoutine: () => setLastCreatedRoutineId(null),
        onConsumeNewAlert:   () => setLastCreatedAlertId(null),
    };

    // Render the page for one stack descriptor. `active` marks the top pane —
    // pages stay mounted while covered (so scroll/state survive), so managers
    // that must reflect edits made in a pushed editor reload when re-activated.
    function renderPage(d, active) {
        switch (d.page) {
            case 'favorites':
                return (
                    <HomePage
                        devices={devices}
                        groups={groups}
                        routines={routines}
                        watches={watches}
                        endpoints={endpoints}
                        modes={modes}
                        activeModeCid={activeModeCid}
                        onModeActivate={handleModeActivate}
                        onModeDeactivate={handleModeDeactivate}
                        onModesChange={setModes}
                        onOpenModeEdit={openModeEdit}
                        favorites={favorites}
                        favoritesOrder={favoritesOrder}
                        connected={connected}
                        locations={locations}
                        send={send}
                        onControl={openDeviceOrService}
                        onProperties={(node_cid, ep_filter, device_cid = null) =>
                            pushPage({ page: 'properties', node_cid, ep_filter: ep_filter ?? null, device_cid })
                        }
                        onToggleFavorite={toggleFavorite}
                        onFavoritesReorder={setFavoritesOrder}
                        onRoutinesChange={setRoutines}
                        onWatchesChange={setWatches}
                        onOpenRoutineEdit={openRoutineEdit}
                        onNavigateToCid={navigateToCid}
                        onOpenSubsystem={openSubsystem}
                        user={user}
                        discovered={discovered}
                        onAddDiscovered={canRun(user, COMMANDS.DISCOVERY_COMMISSION) ? (device) => pushPage({ page: 'commission', target: { discovery_id: device.discovery_id, display_name: device.display_name } }) : undefined}
                        onDismissDiscovered={dismissDiscovered}
                        onAckCommission={canRun(user, COMMANDS.DEVICE_ACK_COMMISSION) ? (node_cid) => send(COMMANDS.DEVICE_ACK_COMMISSION, { node_cid }).catch(() => {}) : undefined}
                    />
                );

            case 'devices':
                return (
                    <DevicesPage
                        open
                        onClose={popPage}
                        devices={devices}
                        connected={connected}
                        onControl={openDeviceOrService}
                        onProperties={(node_cid, ep_filter, device_cid = null) =>
                            pushPage({ page: 'properties', node_cid, ep_filter: ep_filter ?? null, device_cid })
                        }
                        send={send}
                        locations={locations}
                        favorites={favorites}
                        onToggleFavorite={toggleFavorite}
                        onAddDevice={canRun(user, COMMANDS.MATTER_COMMISSION) ? () => pushPage({ page: 'commission' }) : undefined}
                        onNewGroup={canRun(user, COMMANDS.GROUP_CREATE) ? handleNewGroup : undefined}
                        onNewKit={canRun(user, COMMANDS.KIT_CREATE) ? handleNewKit : undefined}
                        showToast={showToast}
                        discovered={discovered}
                        onAddDiscovered={canRun(user, COMMANDS.DISCOVERY_COMMISSION) ? (device) => pushPage({ page: 'commission', target: { discovery_id: device.discovery_id, display_name: device.display_name } }) : undefined}
                        onDismissDiscovered={dismissDiscovered}
                    />
                );

            case 'commission':
                return (
                    <ModalCommission
                        open
                        onClose={popPage}
                        onCommission={handleCommission}
                        onCommissionTarget={handleCommissionTarget}
                        target={d.target ?? null}
                    />
                );

            case 'container':
                return (
                    <ContainerDetailPage
                        open
                        active={active}
                        device_cid={d.device_cid ?? null}
                        newGroup={d.new_group ?? false}
                        newKind={d.container_kind ?? null}
                        connected={connected}
                        send={send}
                        devices={devices}
                        locations={locations}
                        watches={watches}
                        routines={routines}
                        groups={groups}
                        navGuardRef={navGuardRef}
                        onClose={popPage}
                        onOpenService={(svc) => pushPage({
                            page:       'service',
                            node_cid:   nodeCidOf(svc.endpoint_cid),
                            ep_filter:  svc.endpoint_cid,
                            device_cid: null,
                        })}
                        onOpenGroupBehaviors={openGroupBehaviors}
                        onClusterStateChange={devicePatchRef}
                        favorites={favorites}
                        onToggleFavorite={toggleFavorite}
                    />
                );

            case 'service':
                return (
                    <ServiceDetailPage
                        open
                        node_cid={d.node_cid ?? null}
                        ep_filter={d.ep_filter ?? null}
                        device_cid={d.device_cid ?? null}
                        newGroup={d.new_group ?? false}
                        connected={connected}
                        send={send}
                        devices={devices}
                        locations={locations}
                        watches={watches}
                        routines={routines}
                        groups={groups}
                        alerts={alerts}
                        onGroupsChange={setGroups}
                        onWatchesChange={setWatches}
                        active={active}
                        onAddLocation={openLocationManager}
                        newLocationId={lastCreatedLocationId}
                        onConsumeNewLocation={() => setLastCreatedLocationId(null)}
                        onClose={popPage}
                        onOpenDeviceControl={() => pushPage({
                            page:         'control',
                            node_cid:     d.node_cid,
                            endpoint_cid: null,
                        })}
                        onOpenDeviceProperties={() => pushPage({
                            page:      'properties',
                            node_cid:  d.node_cid,
                            ep_filter: null,
                        })}
                        onOpenDeviceCatalog={(target) => pushPage({
                            page: 'device_catalog',
                            target,
                        })}
                        onOpenWatchEdit={openWatchEdit}
                        onOpenServiceBehaviors={openServiceBehaviors}
                        onOpenGroup={g => openDeviceOrService(null, null, g.cluster_group_cid)}
                        onClusterStateChange={devicePatchRef}
                        favorites={favorites}
                        onToggleFavorite={toggleFavorite}
                    />
                );

            case 'control':
                return (
                    <DeviceControlPage
                        open
                        node_cid={d.node_cid ?? null}
                        endpoint_cid={d.endpoint_cid ?? null}
                        connected={connected}
                        send={send}
                        onClose={popPage}
                        onProperties={() => pushPage({
                            page:      'properties',
                            node_cid:  d.node_cid,
                            ep_filter: d.endpoint_cid ?? null,
                        })}
                        onClusterStateChange={controlPatchRef}
                    />
                );

            case 'properties':
                return (
                    <DevicePropertiesPage
                        open
                        node_cid={d.node_cid ?? null}
                        ep_filter={d.ep_filter ?? null}
                        connected={connected}
                        endpoints={endpoints}
                        locations={locations}
                        onClose={popPage}
                        onSave={handleSaveProperties}
                        send={send}
                        onClusterStateChange={propsPatchRef}
                    />
                );

            case 'location':
                return (
                    <LocationManagerPage
                        open
                        locations={locations}
                        devices={devices}
                        onClose={popPage}
                        onCreate={handleLocationCreate}
                        onUpdate={handleLocationUpdate}
                        onDelete={handleLocationDelete}
                        onMove={handleLocationMove}
                        onSetDeviceLocation={handleSetDeviceLocation}
                    />
                );

            case 'routine':
                return (
                    <RoutineManagerPage
                        open
                        onClose={popPage}
                        send={send}
                        devices={devices}
                        routines={routines}
                        onRoutinesChange={setRoutines}
                        onOpenRoutineEdit={openRoutineEdit}
                    />
                );

            case 'routine_edit': {
                const editing = d.routine_cid
                    ? (routines.find(r => r.routine_cid === d.routine_cid) ?? null)
                    : { routine_cid: null, name: '', enabled: 1, actions: [] };
                return (
                    <RoutineEditPage
                        open
                        auto={editing}
                        send={send}
                        devices={devices}
                        endpoints={endpoints}
                        locations={locations}
                        routines={routines}
                        favorites={favorites}
                        onToggleFavorite={toggleFavorite}
                        onSaved={upsertRoutine}
                        onWatchesChange={setWatches}
                        onClose={popPage}
                        onDeleted={removeRoutine}
                        navGuardRef={navGuardRef}
                        hideWatches={d.hideWatches ?? false}
                        presetTarget={d.presetTarget ?? null}
                        active={active}
                        onCreateWatch={() => openWatchEdit()}
                        newWatchId={lastCreatedWatchId}
                        onConsumeNewWatch={() => setLastCreatedWatchId(null)}
                        onCreateAlert={() => openAlertEdit()}
                        newAlertId={lastCreatedAlertId}
                        onConsumeNewAlert={() => setLastCreatedAlertId(null)}
                        onOpenWatchEdit={openWatchEdit}
                    />
                );
            }

            case 'watches':
                return (
                    <WatchManagerPage
                        open
                        onClose={popPage}
                        send={send}
                        devices={devices}
                        routines={routines}
                        initialWatches={watches}
                        onWatchesChange={setWatches}
                        onOpenWatchEdit={openWatchEdit}
                    />
                );

            case 'watch_edit':
                return (
                    <WatchEditPage
                        open
                        initialWatch={d.watch ?? null}
                        presetSource={d.presetSource ?? null}
                        intent={d.intent ?? 'condition'}
                        addSource={d.addSource ?? false}
                        controlTarget={d.controlTarget ?? null}
                        send={send}
                        devices={devices}
                        endpoints={endpoints}
                        locations={locations}
                        modes={modes}
                        routines={routines}
                        onRoutinesChange={setRoutines}
                        alerts={alerts}
                        active={active}
                        {...actionPickerProps}
                        onCreateRoutine={() => openRoutineEdit(null, { hideWatches: true, presetTarget: d.controlTarget ?? null })}
                        onCreateMode={() => openModeEdit()}
                        onOpenMode={openModeEdit}
                        newModeId={lastCreatedModeId}
                        onConsumeNewMode={() => setLastCreatedModeId(null)}
                        onCreateSchedule={() => openScheduleEdit()}
                        newScheduleId={lastCreatedScheduleId}
                        onConsumeNewSchedule={() => setLastCreatedScheduleId(null)}
                        onSaved={upsertWatch}
                        onClose={popPage}
                        onDeleted={removeWatch}
                        navGuardRef={navGuardRef}
                    />
                );

            case 'service_behaviors':
                return (
                    <ServiceBehaviorsPage
                        open
                        send={send}
                        active={active}
                        service={d.service ?? null}
                        group={d.group ?? null}
                        node_cid={d.node_cid ?? null}
                        devices={devices}
                        watches={watches}
                        routines={routines}
                        groups={groups}
                        modes={modes}
                        alerts={alerts}
                        onWatchesChange={setWatches}
                        onGroupsChange={setGroups}
                        onRoutinesChange={setRoutines}
                        onClose={popPage}
                        onOpenWatchEdit={openWatchEdit}
                        onOpenRoutineEdit={openRoutineEdit}
                        onOpenModeEdit={openModeEdit}
                        onOpenAlertEdit={openAlertEdit}
                        onAddCurve={openCurveEdit}
                        onEditCurve={curve => openCurveEdit({ curve })}
                        newCurveId={lastCreatedCurveId}
                        onConsumeNewCurve={() => setLastCreatedCurveId(null)}
                    />
                );

            case 'schedules':
                return (
                    <ScheduleManagerPage
                        open
                        active={active}
                        send={send}
                        devices={devices}
                        routines={routines}
                        watches={watches}
                        onWatchesChange={setWatches}
                        onClose={popPage}
                        onOpenScheduleEdit={openScheduleEdit}
                        onOpenWatchEdit={openWatchEdit}
                    />
                );

            case 'schedule_edit':
                return (
                    <ScheduleAllowEditPage
                        open
                        initialSchedule={d.schedule ?? null}
                        send={send}
                        onSaved={saved => { if (saved) setLastCreatedScheduleId(saved.schedule_allow_cid); }}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );

            case 'curves':
                return (
                    <CurvesPage
                        open
                        active={active}
                        send={send}
                        onClose={popPage}
                        onOpenCurveEdit={openCurveEdit}
                        openCid={d.open_cid ?? null}
                    />
                );

            case 'curve_edit':
                return (
                    <CurveEditPage
                        open
                        initialCurve={d.curve ?? null}
                        send={send}
                        onSaved={saved => { if (saved) setLastCreatedCurveId(saved.curve_cid); }}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );

            case 'special_dates':
                return <SpecialDatesPage open send={send} onClose={popPage} />;

            case 'settings':
                return <UserSettingsPage open send={send} onClose={popPage} />;

            case 'account':
                return <AccountPage open send={send} onClose={popPage} />;

            case 'alerts':
                return (
                    <AlertsPage
                        open
                        active={active}
                        send={send}
                        onClose={popPage}
                        onOpenEdit={openAlertEdit}
                    />
                );

            case 'alert_edit':
                return (
                    <AlertEditPage
                        open
                        initialAlert={d.alert ?? null}
                        send={send}
                        onSaved={upsertAlert}
                        onClose={popPage}
                        onDeleted={removeAlert}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );

            case 'mode_edit':
                return (
                    <ModeEditPage
                        open
                        mode={d.mode ?? null}
                        active={active}
                        send={send}
                        routines={routines}
                        alerts={alerts}
                        onSaved={upsertMode}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        {...actionPickerProps}
                    />
                );

            case 'notes':
                return <NotesPage open send={send} connected={connected} user={user} aiAgent={aiAgent} onClose={popPage} showToast={showToast} />;

            case 'server_config':
                return (
                    <ServerConfigPage
                        open
                        send={send}
                        onClose={popPage}
                        onOpenSpecialDates={openSpecialDates}
                        onOpenSecurityPolicy={() => pushPage({ page: 'security_policy' })}
                        onOpenSeverityColors={() => pushPage({ page: 'severity_colors' })}
                        onOpenDeviceCatalog={() => pushPage({ page: 'device_catalog' })}
                        onOpenSubsystem={openSubsystem}
                        onOpenCid={navigateToCid}
                        focus={d.focus ?? null}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );

            case 'security_policy':
                return (
                    <SecurityPolicyPage
                        open
                        send={send}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        active={active}
                        showToast={showToast}
                    />
                );

            case 'severity_colors':
                return (
                    <SeverityColorsPage
                        open
                        onClose={popPage}
                        showToast={showToast}
                    />
                );

            case 'device_catalog':
                return (
                    <DeviceCatalogPage
                        open
                        send={send}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        active={active}
                        showToast={showToast}
                        target={d.target ?? null}
                    />
                );

            case 'matter_config':
                return (
                    <MatterConfigPage
                        open
                        send={send}
                        onClose={popPage}
                        adapterInfo={adapterInfo}
                        focus={d.focus ?? null}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );

            case 'yolink_config':
                return (
                    <YoLinkConfigPage
                        open
                        send={send}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );

            case 'user_admin':
                return (
                    <UserAdminPage
                        open
                        active={active}
                        send={send}
                        onClose={popPage}
                        onOpenEdit={openUserEdit}
                        showToast={showToast}
                    />
                );

            case 'user_edit':
                return (
                    <UserEditPage
                        open
                        initialAccount={d.account ?? null}
                        roleOptions={d.roles ?? []}
                        send={send}
                        showToast={showToast}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );

            default:
                return null;
        }
    }

    return (
        <UserContext.Provider value={userValue}>
        <NavContext.Provider value={navValue}>
        <TimerEventsContext.Provider value={subscribeTimerEvents}>
        <NotesEventsContext.Provider value={subscribeNotesEvents}>
        <NotificationEventsContext.Provider value={subscribeNotificationEvents}>
        <LabelProvider devices={devices} locations={locations}>
        <SeverityProvider>
            <Header onAdd={canRun(user, COMMANDS.MATTER_COMMISSION) ? () => pushPage({ page: 'commission' }) : undefined} />

            <ConnectionNotice status={connStatus} />

            <>
                <NavViewport stack={pageStack} renderPage={renderPage} />

                <Toast message={toastMsg} visible={toastVisible} />

                <QuickCaptureFab send={send} connected={connected} />
            </>
        </SeverityProvider>
        </LabelProvider>
        </NotificationEventsContext.Provider>
        </NotesEventsContext.Provider>
        </TimerEventsContext.Provider>
        </NavContext.Provider>
        </UserContext.Provider>
    );
}
