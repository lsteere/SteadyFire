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
//
// Two things it used to own and no longer does: the localStorage cache the
// first render starts from (utils/appCache.js) and the page → permission map
// that decides what may be navigated to (utils/pageAccess.js). Neither needs
// React, and keeping them here meant the rules were only readable by opening
// the component that happened to use them.

import { useState, useCallback, useEffect, useRef, useContext, lazy } from 'react';
import { useWebSocket }    from './hooks/useWebSocket.js';
import { COMMANDS, EVENTS, ERRORS, canRun, isReadCommand, DISCLAIMER_VERSION, COMMISSION_TIMEOUT_MS } from '../../shared/Shared.js';
import { helperPossible, helperRemembered } from './utils/helperApp.js';
import { LOST_AS, labelled } from './utils/remapLabels.js';
import { parseId, ENTITY }  from '../../shared/cid.js';
import { NavContext }  from './context/NavContext.js';
import { UserContext } from './context/UserContext.js';
import { TimerEventsContext } from './context/TimerEventsContext.js';
import { ClusterStateContext } from './context/ClusterStateContext.js';
import { OrganizerEventsContext } from './context/OrganizerEventsContext.js';
import { OrganizerProvider, useOrganizer } from './context/OrganizerContext.jsx';
import { NotificationEventsContext } from './context/NotificationEventsContext.js';
import { LabelProvider } from './context/LabelContext.jsx';
import { SeverityProvider } from './context/SeverityContext.jsx';
import { useT } from './context/I18nContext.jsx';
import { clearEmail } from './utils/userIdentity.js';
import { retryChunk, reloadIfServerUpdated } from './utils/chunkRecovery.js';
import { subsystemRoute } from './utils/subsystemRoutes.js';
import { runProblems, stopOffer } from './utils/runReport.js';
import LoginPage          from './pages/pageLogin.jsx';
import SetPasswordPage    from './pages/pageSetPassword.jsx';
import DisclaimerPage     from './pages/pageDisclaimer.jsx';

import Header                    from './parts/header.jsx';
import ConnectionNotice, { useConnectionNotice } from './parts/bannerConnection.jsx';
import { ConnectionContext }    from './context/ConnectionContext.js';
import Toast                     from './parts/toast.jsx';
import SheetHelper               from './parts/sheetHelper.jsx';
import ModalConfirm             from './parts/modalConfirm.jsx';
import NavViewport              from './parts/navViewport.jsx';
import NavBar                   from './parts/barNav.jsx';
// What a run-list link IS — needed here to route a tapped row to its editor.
import { itemId }                from './parts/routineLink.js';

// Route pages are lazy-loaded — each becomes its own chunk fetched on first
// navigation, keeping the initial bundle small. The Suspense boundary lives in
// navViewport.jsx. LoginPage/SetPasswordPage stay eager (auth entry, rendered
// before the shell). ModalCommission is lazy too, which pulls the jsqr QR
// library into its chunk so it only loads when the commission modal opens.
//
// Every one of them goes through lazyPage rather than lazy directly: a tab open
// across a rebuild asks for a chunk hash the server no longer has, and
// chunkRecovery.js turns that 404 into a reload instead of a crash screen. The
// import() call stays literal at each site so the bundler can still see it.
const lazyPage = (load) => lazy(() => retryChunk(load));

const DevicesPage          = lazyPage(() => import('./pages/pageDevices.jsx'));
const HomePage             = lazyPage(() => import('./pages/pageHome.jsx'));
const ModalCommission      = lazyPage(() => import('./parts/modalCommission.jsx'));
const DeviceDetailPage     = lazyPage(() => import('./pages/pageDeviceDetail.jsx'));
const ContainerDetailPage  = lazyPage(() => import('./pages/pageContainerDetail.jsx'));
const DevicePropertiesPage = lazyPage(() => import('./pages/pageDeviceProperties.jsx'));
const DeviceControlPage    = lazyPage(() => import('./pages/pageDeviceControl.jsx'));
const WatchManagerPage     = lazyPage(() => import('./pages/pageWatches.jsx'));
const LocationManagerPage  = lazyPage(() => import('./pages/pageLocations.jsx'));
const RoutineManagerPage   = lazyPage(() => import('./pages/pageRoutines.jsx'));
const RoutineEditPage      = lazyPage(() => import('./pages/pageRoutineEdit.jsx'));
const WatchEditPage        = lazyPage(() => import('./pages/pageWatchEdit.jsx'));
const ServiceBehaviorsPage = lazyPage(() => import('./pages/pageServiceBehaviors.jsx'));
const ScheduleManagerPage  = lazyPage(() => import('./pages/pageSchedules.jsx'));
const ScheduleAllowEditPage = lazyPage(() => import('./pages/pageScheduleAllowEdit.jsx'));
const CurveEditPage        = lazyPage(() => import('./pages/pageCurveEdit.jsx'));
const RangesPage           = lazyPage(() => import('./pages/pageRanges.jsx'));
const SoundsPage           = lazyPage(() => import('./pages/pageSounds.jsx'));
const RangeEditPage        = lazyPage(() => import('./pages/pageRangeEdit.jsx'));
const UserSettingsPage     = lazyPage(() => import('./pages/pageUserSettings.jsx'));
const AccountPage          = lazyPage(() => import('./pages/pageAccount.jsx'));
const AboutPage            = lazyPage(() => import('./pages/pageAbout.jsx'));
const TermsPage            = lazyPage(() => import('./pages/pageTerms.jsx'));
const PrivacyPage          = lazyPage(() => import('./pages/pagePrivacy.jsx'));
const ServerConfigPage     = lazyPage(() => import('./pages/pageServerConfig.jsx'));
const SystemMonitorPage    = lazyPage(() => import('./pages/pageSystemMonitor.jsx'));
const NetworkPage          = lazyPage(() => import('./pages/pageNetwork.jsx'));
const SecurityPolicyPage   = lazyPage(() => import('./pages/pageSecurityPolicy.jsx'));
const SeverityColorsPage   = lazyPage(() => import('./pages/pageSeverityColors.jsx'));
const DeviceCatalogPage    = lazyPage(() => import('./pages/pageDeviceCatalog.jsx'));
const MatterConfigPage     = lazyPage(() => import('./pages/pageMatterConfig.jsx'));
const YoLinkConfigPage     = lazyPage(() => import('./pages/pageYoLinkConfig.jsx'));
const UserAdminPage        = lazyPage(() => import('./pages/pageUserAdmin.jsx'));
const UserEditPage         = lazyPage(() => import('./pages/pageUserEdit.jsx'));
const ModeEditPage         = lazyPage(() => import('./pages/pageModeEdit.jsx'));
const OrganizerPage        = lazyPage(() => import('./pages/pageOrganizer.jsx'));
const OrganizerArchivedPage = lazyPage(() => import('./pages/pageOrganizerArchived.jsx'));
const NoteEditPage          = lazyPage(() => import('./pages/pageNoteEdit.jsx'));

import { applyClusterStateToDevices, applyCalcValueToDevices, applyBandToDevices, applyPlacementsToDevices } from './utils/clusterState.js';
import { nodeCidOf, firstServiceEpFilter, containerHoldsDevice } from './utils/helpers.js';
import { useNavStack } from './hooks/useNavStack.js';
import { holdMsOf } from './hooks/useHoldToFire.js';
import { featureOffer, rangesInUse } from './hooks/useFeature.js';
import { readCache, writeCache, clearCache, readConnectedBefore, markConnectedBefore } from './utils/appCache.js';
import { forgetEntries } from './utils/organizer.js';
import { loadString, saveString } from './utils/localPrefs.js';
import { takeHandoffToken } from './utils/remoteHandoff.js';
import { flushCrashes, onCrashQueued } from './utils/crashReports.js';
import { pageAllowed } from './utils/pageAccess.js';

// Ceiling on how long the mode bar will show a switch as still working. The
// server retires the state on both success and failure, so this only catches a
// routine that never returns at all — without it the bar would blink forever.
const MODE_CHANGE_MAX_MS = 60000;

// The Organizer is out of the menu and the nav bar while its switch is off and
// this person has nothing in it (OrganizerContext `shown`). It is asked here,
// inside the provider, because App itself sits above the Organizer's state;
// every surface reading NavContext.hiddenPages gets the one answer.
function OrganizerNavScope({ children }) {
    const nav = useContext(NavContext);
    const { shown } = useOrganizer();
    const value = shown ? nav : { ...nav, hiddenPages: [...(nav.hiddenPages ?? []), 'organizer'] };
    return <NavContext.Provider value={value}>{children}</NavContext.Provider>;
}

// What the pairings list says until it is fetched, and for whoever may not see it.
const _NO_PAIRINGS = Object.freeze({ active: [], failed: [], helper: null, can_pair_with_code: false, helper_possible: false });

export default function App() {
    const { t, tError } = useT();
    // ---- Theme -------------------------------------------------------------
    // localStorage is a paint-optimization cache only — prevents flicker on
    // load before server settings arrive. Server settings are authoritative.
    // The effect below is its ONLY writer: every setTheme() reaches it.
    const [theme, setTheme] = useState(() => loadString('theme', 'light'));

    useEffect(() => {
        const root = document.documentElement.style;
        const body = document.body.style;
        if (theme === 'light') {
            // Align the UA color-scheme with the app theme so native chrome
            // (scrollbars, form-control internals, caret, autofill) renders light
            // too, instead of staying pinned to the CSS `:root { color-scheme: dark }`
            // default. App-drawn text/icons are anchored to theme tokens (see
            // body/.btn color in index.css), so this now governs only native chrome.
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
            root.setProperty('--svg-icon-filter',  'none');
            body.setProperty('--svg-icon-filter',  'none');
            // The icon teal, deepened for a white page. The dark theme's #5dc6b2
            // is lightness 73 on white against a disabled glyph's 79, so the two
            // differed only in hue — which a red/green colour-impaired eye reads
            // as grey. #177a6a is lightness 46 (5.2:1 on white).
            root.setProperty('--icon-default',     '#177a6a');
            body.setProperty('--icon-default',     '#177a6a');
            root.setProperty('--card-shadow',      '0 1px 3px rgba(0,0,0,0.08), 0 1px 1px rgba(0,0,0,0.05)');
            body.setProperty('--card-shadow',      '0 1px 3px rgba(0,0,0,0.08), 0 1px 1px rgba(0,0,0,0.05)');
        } else {
            // Remove all overrides — CSS file dark defaults take over
            const props = ['--bg','--surface','--surface2','--border','--text','--text-bright',
                '--text-muted','--online-badge-bg','--card-online','--offline-badge-bg',
                '--card-offline','--endpoint-border','--table-divider','--primary-value',
                '--wifi-bar-active','--toggle-track','--card-shadow','--svg-icon-filter',
                '--icon-default'];
            for (const p of props) { root.removeProperty(p); body.removeProperty(p); }
            // Drop the light override so the CSS `:root { color-scheme: dark }` default resumes.
            root.removeProperty('color-scheme');
        }
        // Keep localStorage in sync as a paint-optimization cache
        saveString('theme', theme);
    }, [theme]);

    // ---- User account & settings -------------------------------------------
    // Cached (localStorage, via readCache) so a reload or full restart restores
    // identity instantly and the app works offline before the WS can re-auth.
    const [user,       setUser]       = useState(() => readCache('user', null));
    const [needsLogin, setNeedsLogin] = useState(false);
    // Server settings every client reads (Config.siteSettings): the SERVER's
    // timezone (migration 2087) — the only zone any timestamp in this app is
    // rendered in — and the swipe-delete cancel window. Cached: a stale zone is still the right zone, while falling back to the browser's
    // would re-open the very split this replaced — a phone in another zone
    // printing times the server never saw.
    const [site, setSite] = useState(() => readCache('site', null));
    // The server's hold delay, on :root: a hold's fill-bar is drawn by the card,
    // tile bar or page header AROUND the held button (useHoldToFire), which
    // cannot read a property set on the button itself.
    useEffect(() => {
        document.documentElement.style.setProperty('--hold-ms', `${holdMsOf(site)}ms`);
    }, [site?.toggle_hold_ms]); // eslint-disable-line react-hooks/exhaustive-deps
    const [needsPasswordSetup, setNeedsPasswordSetup] = useState(false);
    const [setupUserId,        setSetupUserId]         = useState(null);
    const [setupCode,          setSetupCode]           = useState('');
    const [inviteToken,        setInviteToken]         = useState(null);
    const inviteTokenRef = useRef(null);
    // Arrived by handoff (#handoff=<token>, utils/remoteHandoff.js): read and
    // removed from the URL on the first render, redeemed once connected.
    const handoffRef = useRef(undefined);
    if (handoffRef.current === undefined) handoffRef.current = takeHandoffToken();
    // Why the login screen is showing, when it is not the usual reason.
    const [loginNotice, setLoginNotice] = useState('');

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
    useEffect(() => { writeCache('site', site); }, [site]);

    // Who is signed in, for readers that cannot watch state. handleEvent is a
    // useCallback with no deps — it must not be rebuilt, or the socket would
    // resubscribe — so reading `user` inside it would pin the mount-time value
    // (null) for the whole session. This ref is how it asks.
    const userRef = useRef(user);
    useEffect(() => { userRef.current = user; }, [user]);

    // Optimistic setting update — immediately reflects in UI, then confirms with server.
    // Accepts either a single key/value pair or a patch object for atomic multi-key updates.
    async function updateSetting(keyOrPatch, value) {
        if (!user) return;
        const patch = typeof keyOrPatch === 'string' ? { [keyOrPatch]: value } : keyOrPatch;

        setUser(prev => ({ ...prev, settings: { ...prev.settings, ...patch } }));
        if ('theme' in patch) setTheme(patch.theme);

        try {
            const result = await send(COMMANDS.USER_UPDATE, {
                user_id:  user.user_id,
                settings: patch,
            });
            setUser(result.user);
            setTheme(result.user.settings.theme);
        } catch {
            // Server update failed — local optimistic state remains acceptable
        }
    }

    function toggleTheme() {
        updateSetting('theme', theme === 'dark' ? 'light' : 'dark').catch(() => {});
    }

    // Favorites are held at SERVICE (endpoint_cid) granularity for a real
    // device, and at container granularity for a group or kit — never both for
    // one thing, so a toggle is now a plain add or remove.
    //
    // ★ This used to take an `exclusiveWith` list and clear the other
    // representation of the same hardware, because a device and its services
    // could each be favorited and Home must not draw both. Device-level
    // favorites are retired (migration 2081), which removed the only pair that
    // could ever collide — and with it the cascade, its rollback and the
    // follow-up removes. Nothing calls it with a second argument any more.
    async function toggleFavorite(cid) {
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
            setFavorites(prev => new Set([...prev, cid]));
            setFavoritesOrder(prev => [...prev, cid]);
            await send(COMMANDS.FAVORITE_ADD, { user_id, cid }).catch(() => {
                setFavorites(prev => { const next = new Set(prev); next.delete(cid); return next; }); // rollback
                setFavoritesOrder(prev => prev.filter(c => c !== cid));
            });
        }
    }

    // ---- Connection state --------------------------------------------------
    const [connected, setConnected] = useState(false);
    const [connStatus, setConnStatus] = useState('connecting');
    const Connection_ = useConnectionNotice(connStatus);

    // ---- Domain data -------------------------------------------------------
    const [devices,       setDevices]       = useState(() => readCache('devices',   []));
    const [groups,        setGroups]        = useState(() => readCache('groups',    []));
    // The Range library — one copy, read by the Ranges page and every reading's
    // Range picker, refetched on RANGES_CHANGED.
    const [ranges,        setRanges]        = useState([]);
    const [locations,     setLocations]     = useState(() => readCache('locations', []));
    // What removed records were called — cid → { name, how } (RemovedNames).
    const [removed,       setRemoved]       = useState({});
    // location_id of the most recently created location, so a device's location
    // picker can auto-select it after the user returns from the location editor.
    const [lastCreatedLocationId, setLastCreatedLocationId] = useState(null);
    const [routines,      setRoutines]      = useState(() => readCache('routines',  []));
    const [watches,      setWatches]      = useState(() => readCache('watches',  []));
    // The severity matrix. Cached like the rest of the domain data so a reload
    // paints correctly before the socket answers — without it every card would
    // resolve to level 0 for a beat and briefly look healthy.
    // ids of the most recently created routine/mode/schedule/curve, so a picker
    // can auto-link them on return from the corresponding editor.
    const [lastCreatedRoutineId, setLastCreatedRoutineId] = useState(null);
    const [lastCreatedModeId,    setLastCreatedModeId]    = useState(null);
    const [lastCreatedScheduleId, setLastCreatedScheduleId] = useState(null);
    const [lastCreatedCurveId, setLastCreatedCurveId] = useState(null);
    const [favorites,      setFavorites]      = useState(() => new Set(readCache('favorites', [])));
    const [favoritesOrder, setFavoritesOrder] = useState(() => readCache('favoritesOrder', []));
    const [modes,         setModes]         = useState(() => readCache('modes',     []));
    const [activeModeCid, setActiveModeCid] = useState(() => readCache('activeModeCid', null));
    // Is anything built around modes (Mode.inUse)? With the Modes switch off
    // they show only while it is — see useModesOffer. Starts TRUE: hiding
    // modes in use is the harmful way to be wrong.
    const [modesInUse,    setModesInUse]    = useState(() => readCache('modesInUse', true));
    // The mode a switch is currently working towards. Not cached: a reload lands
    // in a fresh session where the only honest answer is whatever the server's
    // next MODE_GET_ALL says.
    const [changingModeCid, setChangingModeCid] = useState(null);

    // The loaded device list, for readers that cannot watch state — the same
    // problem (and the same answer) as userRef above: handleEvent has no deps,
    // so reading `devices` inside it would pin the mount-time value forever.
    const devicesRef = useRef(devices);
    useEffect(() => { devicesRef.current = devices; }, [devices]);

    useEffect(() => { writeCache('devices',        devices);        }, [devices]);
    useEffect(() => { writeCache('groups',         groups);         }, [groups]);
    useEffect(() => { writeCache('locations',      locations);      }, [locations]);
    useEffect(() => { writeCache('routines',       routines);       }, [routines]);
    useEffect(() => { writeCache('watches',       watches);       }, [watches]);
    useEffect(() => { writeCache('favorites',      [...favorites]); }, [favorites]);
    useEffect(() => { writeCache('favoritesOrder', favoritesOrder); }, [favoritesOrder]);
    useEffect(() => { writeCache('modes',          modes);          }, [modes]);
    useEffect(() => { writeCache('activeModeCid',  activeModeCid);  }, [activeModeCid]);
    useEffect(() => { writeCache('modesInUse',     modesInUse);     }, [modesInUse]);

    useEffect(() => {
        if (!changingModeCid) return;
        const timer = setTimeout(() => setChangingModeCid(null), MODE_CHANGE_MAX_MS);
        return () => clearTimeout(timer);
    }, [changingModeCid]);

    // ---- Page stack --------------------------------------------------------
    // Navigation stack + browser-history sync lives in useNavStack. The restore
    // orchestration (firstConnect) stays here since it depends on App
    // connection state.
    const {
        pageStack,
        pushPage: pushPageUnguarded,
        popPage,
        goHome,
        restoreSavedStack,
        navGuardRef,
    } = useNavStack();

    // Route guard, entry side: refuse to push a page the user's policy doesn't
    // allow (see PAGE_COMMAND in utils/pageAccess.js). Every navigation in the
    // app funnels through this wrapper — App's open* helpers and pages via
    // useNav().pushPage.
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

    // Upsert a saved watch (watch) into the list so other surfaces stay in sync.
    const upsertWatch = (saved) => setWatches(prev => {
        const i = prev.findIndex(t => t.watch_cid === saved.watch_cid);
        if (i === -1) return [...prev, saved];
        const next = [...prev];
        next[i] = { ...next[i], ...saved };
        return next;
    });

    // An editor's "Delete …" footer pruned a record — drop it from the shared
    // list and pop back to the manager (which already reflects the removal).
    const removeWatch = (watch_cid) => { setWatches(prev => prev.filter(t => t.watch_cid !== watch_cid)); popPage(); };
    const removeRoutine = (routine_cid) => { setRoutines(prev => prev.filter(r => r.routine_cid !== routine_cid)); popPage(); };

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

    // Page-stack restore must run only once on initial mount, never on
    // subsequent reconnects (those would clobber the user's current navigation
    // and pollute browser history).
    const restoredOnceRef = useRef(false);

    // Pub/sub channel for CLUSTER_STATE_CHANGE. Every page that holds its own
    // copy of a device registers via useSubscribeClusterState(); we fan each
    // change to the whole Set. ⚠ Not one ref per page — every nav pane stays
    // mounted, so a single slot is stolen by whichever of them re-rendered last
    // (see ClusterStateContext.js).
    const clusterStateListenersRef = useRef(new Set());
    const subscribeClusterState = useCallback(fn => {
        clusterStateListenersRef.current.add(fn);
        return () => clusterStateListenersRef.current.delete(fn);
    }, []);
    // Pub/sub channel for TIMER_UPDATED / TIMER_FIRED / TIMER_CANCELLED. Any
    // component that needs to react to timer activity registers via
    // useSubscribeTimerEvents(); we fan every timer event to the whole Set.
    const timerListenersRef = useRef(new Set());
    const subscribeTimerEvents = useCallback(fn => {
        timerListenersRef.current.add(fn);
        return () => timerListenersRef.current.delete(fn);
    }, []);
    // Pub/sub channel for ORGANIZER_CHANGED (a card changed server-side).
    const notesListenersRef = useRef(new Set());
    const subscribeOrganizerEvents = useCallback(fn => {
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
    // A sticky toast waits on work whose end is not on a clock, so it carries no
    // timer and stays until the next showToast replaces it (or the user taps it
    // away). Everything else auto-hides.
    //
    // ★ THE TIMER HANDLE MUST SURVIVE A RENDER. This was a bare `{ current: null }`
    // object literal, rebuilt on every render, so clearTimeout was always handed a
    // fresh null and never cancelled anything: two toasts in quick succession left
    // both timers running, and the first one to fire hid the second one's message
    // early. Harmless while every toast was timed and said roughly the same thing;
    // not harmless now, because a stale timer firing over a sticky toast is exactly
    // the "Running…" vanishing mid-run that sticky exists to prevent.
    const [toastMsg,     setToastMsg]     = useState('');
    const [toastVisible, setToastVisible] = useState(false);
    const [toastSticky,  setToastSticky]  = useState(false);
    const [toastAction,  setToastAction]  = useState(null);
    const toastTimerRef = useRef(null);

    const hideToast = useCallback(() => {
        clearTimeout(toastTimerRef.current);
        setToastVisible(false);
        setToastSticky(false);
        setToastAction(null);
    }, []);

    function showToast(msg, { sticky = false, action = null } = {}) {
        setToastMsg(msg);
        setToastVisible(true);
        setToastSticky(sticky);
        setToastAction(action);
        clearTimeout(toastTimerRef.current);
        if (!sticky) toastTimerRef.current = setTimeout(() => setToastVisible(false), 4500);
    }

    // ---- Discovery (commissionable devices "waiting to be added") ----------
    // Single source held here, shared by Home + Devices. DISCOVERY_CHANGED bumps
    // the tick; the effect below (after send exists) refetches discovery.list.
    const [discovered,    setDiscovered]    = useState([]);
    const [discoveryTick, setDiscoveryTick] = useState(0);

    // ---- Pairings in progress (App.Pairing) --------------------------------
    // { active, failed, helper, can_pair_with_code, helper_possible }. Held here
    // so Home lists a pairing, the pairing window finds its own to stop,
    // whichever opened it, and Add Device is offered only where this server can
    // add one (false until known, so + never appears and vanishes under a finger).
    // PAIRING_CHANGED bumps the tick; the effect below refetches.
    const [pairings,    setPairings]    = useState(_NO_PAIRINGS);
    const [helperAsk,   setHelperAsk]   = useState(null);   // parts/sheetHelper.jsx's `ask`
    const [pairingTick, setPairingTick] = useState(0);

    // ── Re-pair offer ───────────────────────────────────────────────────────
    // A newly commissioned device carries the identity of one already on file:
    // the same unit, factory-reset, back under a new node id. The server fires
    // REMAP_OFFERED once its rows land (the commission call returns before that,
    // so the modal cannot ask). Held at App level so the offer survives the
    // commission modal closing — the user may already have walked away from it.
    const [remapOffer, setRemapOffer] = useState(null);   // { new_node_cid, old_node_cid, name }

    // ---- WebSocket ---------------------------------------------------------

    // Every list on this page is fetched the same way: ask, take the array off
    // the answer, and leave the last good copy standing if the ask fails — a
    // refetch that throws is a socket blip, not news anyone can act on. The
    // three fetches that do something else stay spelled out where they are: the
    // first device load raises a toast, favourites fills two pieces of state,
    // the mode list three.
    // ★ ONE REQUEST PER LIST AT A TIME. A burst of changes — 24 YoLink devices
    // forgotten at once — asked for the whole device list once per change, twice
    // per page, and the server builds that answer with nothing else running
    // (~1.5 s on a Pi 3), so a check, a save and any routine queued behind ~40
    // of them (pi3, 2026-12-08: a 28-second save). A change that arrives while
    // a list is being fetched marks it stale, and it is fetched ONCE more when
    // the answer lands, so the last answer is always newer than the last change.
    const listFetchRef = useRef(new Map());   // command → 'running' | 'again'
    function fetchLatest(command, apply) {
        const Runs_ = listFetchRef.current;
        if (Runs_.has(command)) { Runs_.set(command, 'again'); return; }
        Runs_.set(command, 'running');
        send(command)
            .then(apply)
            .catch(() => {})
            .finally(() => {
                const again = Runs_.get(command) === 'again';
                Runs_.delete(command);
                if (again) fetchLatest(command, apply);
            });
    }

    function fetchInto(command, key, setter) {
        fetchLatest(command, result => setter(result[key] || []));
    }

    // Both authoring lists, together. A device that stops acting — offline, out
    // of service, or one service muted — leaves every routine and watch that
    // points at it unable to do its job. The server derives that, so the home
    // screen's issue lists only tell the truth once both have been re-asked.
    function refetchRecords() {
        fetchInto(COMMANDS.ROUTINE_GET_ALL, 'routines', setRoutines);
        refetchWatches();
    }

    // ⚠ THE CAPABILITY GATE LIVES HERE, not at the call sites — it was written
    // at one of the five and forgotten at the other four. watch.getAll requires
    // watch.author where routine.getAll needs only read, so a read-only session
    // fired a guaranteed-FORBIDDEN request on every device event, swallowed the
    // rejection, and filled a list that can never fill for that user anyway.
    //
    // `who` is passed only by the post-login load, which knows the freshly
    // authed user while the ref still holds the previous value (null on a first
    // connect). Every other caller reads the ref — see userRef above.
    function refetchWatches(who = userRef.current) {
        if (!canRun(who, COMMANDS.WATCH_GET_ALL)) return;
        fetchInto(COMMANDS.WATCH_GET_ALL, 'watches', setWatches);
    }

    // The removed-records ledger: what a deleted or missing record was called,
    // so a reference left pointing at it is named rather than shown as a cid.
    function refetchRemoved() {
        fetchLatest(COMMANDS.REMOVED_GET_ALL, result => setRemoved(result.removed || {}));
    }

    // The Range library, behind the same kind of gate.
    function refetchRanges(who = userRef.current) {
        if (!canRun(who, COMMANDS.RANGE_GET_ALL)) return;
        fetchInto(COMMANDS.RANGE_GET_ALL, 'ranges', setRanges);
    }

    const handleEvent = useCallback((event, data) => {
        if (
            event === EVENTS.DEVICE_ADDED ||
            event === EVENTS.DEVICE_REMOVED ||
            event === EVENTS.DEVICE_LIST_CHANGED
        ) {
            // Re-fetch the device list on structural changes.
            // A freshly-commissioned device is surfaced by its server-set is_new
            // flag (the home page's "Newly Commissioned Devices" section), so no
            // client-side diffing is needed here — just take the fresh list.
            fetchInto(COMMANDS.DEVICE_GET_ALL, 'devices', setDevices);
            // Group membership changes also broadcast DEVICE_LIST_CHANGED — keep
            // the raw groups list (used by home, watches, routines) in sync too.
            fetchInto(COMMANDS.GROUP_GET_ALL, 'groups', setGroups);
            // A service joining a kit takes its favourites with it, server-side
            // and for every user (FavoriteService.transfer).
            if (data?.favorites) refetchFavorites(userRef.current?.user_id);
        } else if (event === EVENTS.REMAP_OFFERED) {
            // Carries only the cids — whether the offer still STANDS is derived
            // and can expire before the user answers, so it is re-asked at the
            // moment they say yes rather than trusted from this payload.
            setRemapOffer(data);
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
        } else if (event === EVENTS.DEVICE_UPDATED) {
            // Set by any branch that has already asked for the WHOLE list — the
            // container rebuild at the tail is then already covered, and asking
            // twice for the same answer is the only cost of getting this wrong.
            let refetchedAll = false;

            if (data.status !== undefined) {
                if (data.status === 1) {
                    // Re-fetch on coming online to restore fresh data
                    fetchInto(COMMANDS.DEVICE_GET_ALL, 'devices', setDevices);
                    refetchedAll = true;
                } else {
                    // Offline — patch status in-place on all rows for this node
                    setDevices(prev => prev.map(d =>
                        d.node_cid === data.node_cid ? { ...d, status: data.status } : d
                    ));
                }

                // A node status change moves it in and out of the unavailable_cids
                // the server derives for any routine or watch that references it.
                refetchRecords();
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
                setDevices(prev => prev.map(d =>
                    d.node_cid === data.node_cid ? { ...d, enabled: data.enabled } : d
                ));
                refetchRecords();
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
                refetchRecords();
            } else if (data.is_new !== undefined) {
                // A newly-commissioned device was acknowledged — patch the flag in
                // place, keyed on node_cid, so it leaves the home page's "Newly
                // Commissioned Devices" section without a full refetch.
                setDevices(prev => prev.map(d =>
                    d.node_cid === data.node_cid ? { ...d, is_new: data.is_new } : d
                ));
            } else if (data.device_cid) {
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

                    // Per-service settings ride on endpoint_cid.
                    if (data.endpoint_cid) {
                        patch.services = [...(d.services || [])]
                            .map(s => {
                                let ns = s;
                                // Per-service updates (service_image, level_curve_cid, user_override_seconds, etc.)
                                if (data.endpoint_cid === s.endpoint_cid) {
                                    const servicePatch = {};
                                    if (data.service_image !== undefined) servicePatch.service_image = data.service_image;
                                    if (data.level_curve_cid !== undefined) servicePatch.level_curve_cid = data.level_curve_cid;
                                    if (data.user_override_seconds !== undefined) servicePatch.user_override_seconds = data.user_override_seconds;
                                    if (data.override_engages_hold !== undefined) servicePatch.override_engages_hold = data.override_engages_hold;
                                    if (data.override_indicator_cid !== undefined) servicePatch.override_indicator_cid = data.override_indicator_cid;
                                    if (data.state_verification !== undefined) servicePatch.state_verification = data.state_verification;
                                    if (Object.keys(servicePatch).length > 0) ns = { ...ns, ...servicePatch };
                                }
                                return ns;
                            });
                    }
                    return { ...d, ...patch };
                }));

                // …and then ask the server what the row actually says.
                refreshDevice(data.device_cid);
            }

            // Every branch above patches the REAL device. A group or kit holds
            // copies of it that only the server can rebuild — see
            // containerHoldsDevice for why re-deriving them here would be a
            // second copy of the server's rollup rules.
            if (!refetchedAll && containerHoldsDevice(devicesRef.current, data)) {
                fetchInto(COMMANDS.DEVICE_GET_ALL, 'devices', setDevices);
            }
        } else if (event === EVENTS.MODE_CHANGING) {
            // A switch has started. The active mode does not move yet — the bar
            // shows this one as working until MODE_CHANGED arrives.
            setChangingModeCid(data.mode ? data.mode.mode_cid : null);
        } else if (event === EVENTS.MODE_CHANGED) {
            const mode = data.mode;
            setChangingModeCid(null);
            setActiveModeCid(mode ? mode.mode_cid : null);
            if (mode) {
                setModes(prev => prev.map(m => ({ ...m, is_active: m.mode_cid === mode.mode_cid ? 1 : 0 })));
            }
        } else if (
            event === EVENTS.TIMER_UPDATED         ||
            event === EVENTS.TIMER_FIRED           ||
            event === EVENTS.TIMER_CANCELLED       ||
            event === EVENTS.OVERRIDE_HOLD_CHANGED ||
            event === EVENTS.WATCH_REMINDER_STARTED ||
            event === EVENTS.WATCH_REMINDER_CLEARED ||
            event === EVENTS.WATCH_REMINDER_FIRED   ||
            event === EVENTS.SCHEDULE_DO_ARMED
        ) {
            // Reminders and schedule next-fires live on watches — refresh so
            // countdown lists and "next fire" labels stay current.
            if (event === EVENTS.WATCH_REMINDER_STARTED ||
                event === EVENTS.WATCH_REMINDER_CLEARED ||
                event === EVENTS.WATCH_REMINDER_FIRED   ||
                event === EVENTS.SCHEDULE_DO_ARMED) {
                refetchWatches();
            }
            timerListenersRef.current.forEach(fn => {
                try { fn(); } catch { /* listener errors must not abort fan-out */ }
            });
        } else if (event === EVENTS.ORGANIZER_CHANGED) {
            // A card changed server-side (e.g. the AI created one). Fan to
            // OrganizerContext so it re-syncs live.
            notesListenersRef.current.forEach(fn => {
                try { fn(data); } catch { /* listener errors must not abort fan-out */ }
            });
        } else if (event === EVENTS.NOTIFICATION_POSTED || event === EVENTS.NOTIFICATION_ACKED) {
            // A new in-app notification or an ack (possibly from another device)
            // — refresh the home inbox card.
            notificationListenersRef.current.forEach(fn => {
                try { fn(); } catch { /* listener errors must not abort fan-out */ }
            });
        } else if (event === EVENTS.SITE_SETTINGS_CHANGED) {
            // An admin saved one of them; the payload is the whole object.
            setSite(data ?? null);
            // The Modes switch may have just gone off, and whether they still
            // show rests on what is built NOW — not on the answer from load.
            refetchModes();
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
        } else if (event === EVENTS.DISCOVERY_CHANGED) {
            // Commissionable set changed — refetch (effect keys on the tick).
            setDiscoveryTick(t => t + 1);
        } else if (event === EVENTS.PAIRING_CHANGED) {
            setPairingTick(t => t + 1);
        } else if (event === EVENTS.CALC_CHANGED) {
            setDevices(prev => applyCalcValueToDevices(prev, data));
        } else if (event === EVENTS.BAND_CHANGED) {
            setDevices(prev => applyBandToDevices(prev, data));
        } else if (event === EVENTS.PLACEMENTS_CHANGED) {
            setDevices(prev => applyPlacementsToDevices(prev, data));
        } else if (event === EVENTS.REMOVED_CHANGED) {
            refetchRemoved();
        } else if (event === EVENTS.RANGES_CHANGED) {
            refetchRanges();
            // A watch fires on a Range's bands: one renamed, or taken out, or
            // its Range deleted, changes what the watch says and whether it
            // still has a band to fire on (needs_band).
            refetchWatches();
        } else if (event === EVENTS.CLUSTER_STATE_CHANGE) {
            // Update card display values and detail screens simultaneously
            const parsed = parseId(data.attribute_cid);
            if (parsed.depth >= 6) {
                const stamped = { ...data, last_changed: new Date().toISOString() };
                setDevices(prev => applyClusterStateToDevices(prev, stamped, parsed));
                clusterStateListenersRef.current.forEach(fn => {
                    try { fn(stamped, parsed); } catch { /* listener errors must not abort fan-out */ }
                });
            }
        }
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // Survives a PWA reload via sessionStorage so the reconnect branch fires
    // even after the page is killed and restored by the OS.
    const hasConnectedBefore = useRef(readConnectedBefore());

    // Fires every authenticated data load. Called after USER_AUTH succeeds,
    // and after login or first-time password-set. Never called when there is
    // no valid session — every command here requires authentication.
    // Takes the freshly-authed user object (not App state — the setUser from
    // the same tick hasn't landed yet) so policy-gated fetches can consult
    // canRun: a plain user's session skips the authoring lists it is not
    // allowed to read instead of firing guaranteed-FORBIDDEN requests.
    function refetchFavorites(user_id) {
        if (!user_id) return;
        send(COMMANDS.FAVORITE_GET_ALL, { user_id })
            .then(result => {
                setFavorites(new Set(result.cids));
                setFavoritesOrder(result.cids);
            })
            .catch(() => {});
    }

    function refetchModes() {
        send(COMMANDS.MODE_GET_ALL)
            .then(result => {
                setModes(result.modes || []);
                setActiveModeCid(result.activeMode?.mode_cid ?? null);
                setChangingModeCid(null);
                setModesInUse(result.in_use !== false);
            })
            .catch(() => {});
    }

    function loadAuthenticatedData(authed_user) {
        refetchFavorites(authed_user.user_id);
        send(COMMANDS.DEVICE_GET_ALL)
            .then(result => setDevices(result.devices || []))
            .catch(err => {
                // Lost with the connection: the reconnect loads it again, and
                // the status already says the connection dropped. A timeout on
                // an open socket is not followed by a reload, so it is said.
                if (err?.code === 'CONNECTION_CLOSED' || err?.code === 'CLIENT_UNREACHABLE') return;
                showToast(t('app.load_devices_failed'));
            });
        fetchInto(COMMANDS.GROUP_GET_ALL, 'groups', setGroups);
        refetchModes();
        fetchInto(COMMANDS.LOCATION_GET_ALL, 'locations', setLocations);
        refetchRemoved();
        fetchInto(COMMANDS.ROUTINE_GET_ALL, 'routines', setRoutines);
        refetchWatches(authed_user);
        refetchRanges(authed_user);
    }

    function onConnected() {
        setConnected(true);

        // Invite/reset claim in progress — don't auto-auth a stale token; let the
        // set-password screen drive the flow.
        if (inviteTokenRef.current) return;

        // A handoff swaps its token for a session. A browser already signed in
        // here keeps its own sign-in, and the token lapses unused.
        const handoff = handoffRef.current;
        handoffRef.current = null;
        if (handoff && !hasToken()) {
            send(COMMANDS.SESSION_REDEEM_HANDOFF, { token: handoff })
                .then(result => {
                    if (result.user?.email) saveString('auto_email', result.user.email);
                    handleLogin(result.user, result.token, result.site);
                })
                .catch(err => {
                    setLoginNotice(err?.code === ERRORS.LOGIN_THROTTLED ? tError(err) : t('login.handoff_expired'));
                    setNeedsLogin(true);
                });
            return;
        }

        // No session — show the login screen and send nothing. We must bail
        // before the reconcile below: hasConnectedBefore survives a sign-out
        // reload via sessionStorage, but that must not drive an unauthenticated
        // USER_AUTH / data load. Nothing cached belongs to anyone now, whatever
        // ended the session.
        if (!hasToken()) {
            clearCache();
            setNeedsLogin(true);
            return;
        }

        const firstConnect = !hasConnectedBefore.current;
        if (firstConnect) {
            hasConnectedBefore.current = true;
            markConnectedBefore();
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
                // A server that came back as another version (an update) gets
                // the page built for it. Asked here and at login, where the
                // server's answer arrives, never of the cached `site`, which
                // still names the version before.
                if (reloadIfServerUpdated(result.site?.server_version)) return;
                setUser(result.user);
                setSite(result.site ?? null);
                setTheme(result.user.settings.theme);
                loadAuthenticatedData(result.user);
                flushCrashes(send);
            })
            .catch(err => {
                // The server was asked and said no: this session is over, so
                // what it kept on the device goes too, as at sign-out.
                if (err?.code === ERRORS.FORBIDDEN) { forgetThisDevice(); return; }
                // It never answered. That says nothing about the session, and
                // the reconnect asks again.
                if (err?.code === 'CONNECTION_CLOSED' || err?.code?.startsWith('CLIENT_')) return;
                setToken(null);
                setNeedsLogin(true);
            });

        // Restore saved page stack only on the very first connect — reconnects
        // must preserve the user's current navigation.
        if (firstConnect && !restoredOnceRef.current) {
            restoredOnceRef.current = true;
            restoreSavedStack();
        }
    }

    const { send, setToken, hasToken, tokenReplaced } = useWebSocket({
        onConnected,
        onDisconnected: () => setConnected(false),
        onEvent: handleEvent,
        onStatus: setConnStatus,
        // The server declined something the user asked for — a safety interlock
        // refusing to lock a door that is standing open. It is not an error and
        // it is not a state change, so nothing else on this page would ever show
        // it: the toast is the whole answer, and the message arrives already
        // naming the service and the sensor that refused.
        onRefusal: message => showToast(message),
        // A command refused because the server can't be reached. Said here,
        // once, for every control — several swallow their own errors. A read
        // is left quiet: opening a page offline is not something to report.
        onUnreachable: command => { if (!isReadCommand(command)) showToast(t('error.CLIENT_UNREACHABLE')); },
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

    // A crash reported while the app is up (a widget's fallback, an uncaught
    // error) goes at once; one from before a reload goes on sign-in, above.
    useEffect(() => {
        if (!connected || !user) return;
        return onCrashQueued(() => flushCrashes(send));
    }, [connected, user, send]);

    const dismissDiscovered = useCallback((discovery_id) => {
        send(COMMANDS.DISCOVERY_DISMISS, { discovery_id }).catch(() => {});
    }, [send]);

    // Same gate and shape as the commissionable set above. A restart ends every
    // pairing, and the reconnect's fetch is what clears them from Home.
    useEffect(() => {
        if (!canRun(user, COMMANDS.PAIRING_GET_ALL)) { setPairings(_NO_PAIRINGS); return; }
        if (!connected) return;
        send(COMMANDS.PAIRING_GET_ALL, {})
            .then(r => setPairings({
                active: r?.active || [], failed: r?.failed || [], helper: r?.helper ?? null,
                can_pair_with_code: !!r?.can_pair_with_code, helper_possible: !!r?.helper_possible,
            }))
            .catch(() => {});
    }, [connected, pairingTick, user, send]);

    const stopPairing = useCallback((pairing_id) => {
        send(COMMANDS.PAIRING_STOP, { pairing_id }).catch(() => {});
    }, [send]);

    const dismissPairing = useCallback((pairing_id) => {
        send(COMMANDS.PAIRING_DISMISS, { pairing_id }).catch(() => {});
    }, [send]);

    // ---- Login -------------------------------------------------------------

    /**
     * A new session on a device still holding someone else's: an invite opened
     * where a person is signed in, a sign-in after theirs was dropped. Theirs
     * ends first and what it kept here goes, as at sign-out, and the app starts
     * again as the new person. True when that is under way.
     */
    function takesOver(newUser, token) {
        const before = userRef.current?.user_id;
        if (!before || before === newUser.user_id) return false;
        (async () => {
            await forgetEntries(hasToken() ? send : null, before);
            if (hasToken()) { try { await send(COMMANDS.USER_LOGOUT, {}, { timeout_ms: 5000 }); } catch { /* already over, or no answer */ } }
            clearEmail();
            clearCache();
            setToken(token);
            if (newUser.email) saveString('auto_email', newUser.email);
            window.location.reload();
        })();
        return true;
    }

    function handleLogin(loggedInUser, token, siteSettings) {
        if (takesOver(loggedInUser, token)) return;
        setToken(token);
        // After the token is kept, so the reload comes back signed in.
        if (reloadIfServerUpdated(siteSettings?.server_version)) return;
        setUser(loggedInUser);
        // USER_AUTH only runs on socket connect, and logging in doesn't reconnect
        // — so the login response has to carry the site settings, or the first
        // screen after login formats every timestamp in the browser's zone.
        setSite(siteSettings ?? null);
        setNeedsLogin(false);
        setTheme(loggedInUser.settings.theme);
        loadAuthenticatedData(loggedInUser);
        flushCrashes(send);
    }

    function handleDisclaimerAccepted(updatedUser) {
        setUser(updatedUser);
    }

    async function handleSignOut() {
        if (tokenReplaced()) { window.location.reload(); return; }
        // Entries first: unsynced work can only be sent while still signed in.
        await forgetEntries(send, userRef.current?.user_id);
        try { await send(COMMANDS.USER_LOGOUT); } catch { /* ignore */ }
        await forgetThisDevice();
    }

    // Clear everything this session kept here, so "logged out = no offline
    // access" is enforced by the data, not just the login gate: the token, the
    // email, the organizer, and every cached value (user, device data,
    // hasConnectedBefore, …).
    // ★ Unless another tab has signed someone in since: all of it is theirs, so
    // this tab only starts again.
    async function forgetThisDevice() {
        if (tokenReplaced()) { window.location.reload(); return; }
        await forgetEntries();
        setToken(null);
        clearEmail();
        clearCache();
        window.location.reload();
    }

    // Setting a password signs in: the setup screens go, then it is the one
    // sign-in. ★ It kept its own copy of handleLogin, which never learned the
    // site settings, so the first screen after claiming a server or accepting
    // an invite had no feature switches (every one read ON — the Mode bar
    // showed), the browser's timezone and no server name, until a reload.
    function handlePasswordSet(loggedInUser, token, siteSettings) {
        setNeedsPasswordSetup(false);
        setSetupUserId(null);
        setInviteToken(null);
        inviteTokenRef.current = null;
        handleLogin(loggedInUser, token, siteSettings);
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
            page:       'device-detail',
            node_cid,
            ep_filter:  ep_filter ?? firstServiceEpFilter(devices, node_cid),
            device_cid: null,
        });
    };

    const openWatchesManager        = () => pushPage({ page: 'watches' });
    const openSchedulesManager      = () => pushPage({ page: 'schedules' });
    const openScheduleEdit          = (opts = null) => pushPage({ page: 'schedule_edit', schedule: opts?.schedule ?? null, _editKey: Date.now() });
    const openCurveEdit             = (opts = null) => pushPage({ page: 'curve_edit', curve: opts?.curve ?? null, _editKey: Date.now() });
    const openRangesManager         = () => pushPage({ page: 'ranges' });
    // From a speaker's page: ▶ plays on that speaker (null = the default one).
    const openSounds                = (speaker_cid = null) => pushPage({ page: 'sounds', speaker_cid });
    // `preset` and `attachTo` come from a reading's Range picker ("＋ New range…").
    const openRangeEdit             = (opts = null) => pushPage({
        page: 'range_edit', range: opts?.range ?? null, preset: opts?.preset ?? null,
        attachTo: opts?.attachTo ?? null, _editKey: Date.now(),
    });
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
        if (type_id === ENTITY.KIT) {
            // An incomplete kit, from Current Issues: its own page, where its
            // members are put right.
            if ((devices || []).some(d => d.is_kit && d.device_cid === cid)) openDeviceOrService(null, null, cid);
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
        if (type_id === ENTITY.RANGE) {
            const range = (ranges || []).find(r => r.range_cid === cid);
            if (range) openRangeEdit({ range });
            return;
        }
        if (type_id === ENTITY.CALC) {
            // From the Broken inventory: a calculated reading that lost an
            // input. Its record is managed on its host service's page.
            for (const d of devices || []) {
                const svc = (d.services || []).find(s => (s.calc_readings || []).some(c => c.calc_cid === cid));
                if (svc) { if (d.node_cid) openDeviceOrService(d.node_cid, svc.endpoint_cid); break; }
            }
            return;
        }
        if (type_id === ENTITY.CURVE) {
            // From the Broken inventory: a curve with no points, or one whose
            // sun-based points cannot be placed until the home location is set.
            // ⚠ App holds no curve list — the Schedules page fetches its own —
            // so this routes THROUGH that page rather than opening the editor
            // with a cid it cannot turn into a curve (initialCurve without rows
            // reads as a NEW curve). It also leaves the library on the back
            // stack, which is where Back should land.
            pushPage({ page: 'schedules', once: { open_cid: cid } });
            return;
        }
        // Otherwise a protocol device/service cid: land on that service (or the
        // device's first service when the target is only node-deep, e.g. an
        // offline/online system routine).
        if (node_cid && (devices || []).some(d => d.node_cid === node_cid)) {
            openDeviceOrService(node_cid, endpoint_cid ?? null);
        }
    };

    // Open what ONE run-list row points at in its own editor. Every row is a
    // routine now — the fork that made this take an ITEM rather than a cid was
    // the alert rows in a watch's Run list, which Phase 5 removed.
    //
    // ★ Run by STAYS SHOWN here. The watch or mode behind the editor is one of
    // its rows, but the others are exactly what an edit made from here also
    // changes — and the same routine looked different by the path taken to it.
    // Only CREATING hides it (actionPickerProps): nothing is linked until save.
    const openRunItem = (item) => {
        openRoutineEdit(itemId(item));
    };

    const openServiceBehaviors      = (node_cid, service) => pushPage({ page: 'service_behaviors', node_cid, service });
    const openGroupBehaviors        = (group) => pushPage({ page: 'service_behaviors', group });
    const openSettingsManager       = () => pushPage({ page: 'settings' });
    const openAccount               = () => pushPage({ page: 'account' });
    const openAbout                 = () => pushPage({ page: 'about' });
    const openTerms                 = (repoUrl) => pushPage({ page: 'terms', repoUrl });
    const openPrivacy               = () => pushPage({ page: 'privacy' });
    // for a new draft). A fresh _editKey forces the keyed editor to remount.
    const openOrganizer             = () => pushPage({ page: 'organizer' });
    // `focus` deep-links a card on the page (see ServerConfigPage's focus prop).
    // Passed by anything that can name the setting it needs fixed — a broken
    // schedule's reason line sends the user straight to Home Location rather
    // than to the top of a long page.
    // `focus` deep-links a card on the page (see ServerConfigPage's focus prop).
    // ⚠ Type-checked, not merely truthy: these handlers are also used directly
    // as onClick, where React hands the callback a synthetic EVENT — which is
    // very truthy and would ride into pushPage as a focus token.
    const openServerConfig          = (focus = null) =>
        pushPage({ page: 'server_config', ...(typeof focus === 'string' ? { once: { focus } } : {}) });
    const openSystemMonitor         = () => pushPage({ page: 'system_monitor' });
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

    // A text note's editor (pageNoteEdit.jsx), from the Organizer page or Home.
    // `focus` — a note just created opens ready to type (once: not on a reload).
    const openNote = (entry_id, { focus = false } = {}) =>
        pushPage({ page: 'note_edit', entry_id, ...(focus ? { once: { focus: true } } : {}) });

    // ---- Mode actions ------------------------------------------------------

    const openModeEdit = (mode = null) => pushPage({ page: 'mode_edit', mode, _editKey: Date.now() });

    // The mode changes even when its routines hit trouble, so the reply's run
    // report is the only place the person who switched learns what did not
    // happen — "Away is on, but the back door was not locked". Held until
    // dismissed, like the routine Run button's.
    async function handleModeActivate(mode_cid) {
        const result = await send(COMMANDS.MODE_SET, { mode_cid }).catch(() => null);
        const problems = runProblems(result);
        if (problems) {
            const name = modes.find(m => m.mode_cid === mode_cid)?.name ?? '';
            showToast(t('modebar.set_problems', { name, problems }),
                      { sticky: true, action: stopOffer(result, { send, t, showToast }) });
        }
    }

    async function handleModeDeactivate() {
        const result   = await send(COMMANDS.MODE_CLEAR).catch(() => null);
        const problems = runProblems(result);
        if (problems) showToast(t('modebar.clear_problems', { problems }),
                                { sticky: true, action: stopOffer(result, { send, t, showToast }) });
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

    // ---- Re-pair -----------------------------------------------------------

    // Adopt the old device's configuration onto the newly paired hardware. The
    // probe runs first for the same reason NODE_REMOVE probes: the offer is
    // derived and may have stopped being true between the prompt and the tap.
    async function acceptRemapOffer() {
        const Offer = remapOffer;
        setRemapOffer(null);
        if (!Offer) return;
        try {
            const probe = await send(COMMANDS.NODE_REMAP, {
                old_node_cid: Offer.old_node_cid,
                new_node_cid: Offer.new_node_cid,
                force:        false,
            });
            if (!probe.ok) {
                showToast(t('repair.no_longer_available'));
                return;
            }
            const result = await send(COMMANDS.NODE_REMAP, {
                old_node_cid: Offer.old_node_cid,
                new_node_cid: Offer.new_node_cid,
                force:        true,
            });
            // fabric_removed === false means the old entry is still commissioned
            // and the next sync will re-admit it as a stranger. That is the
            // user's ONLY warning, so it is sticky rather than a passing toast.
            if (result.fabric_removed === false) {
                showToast(t('repair.done_ghost_warning', { name: Offer.name || '' }), { sticky: true });
            } else {
                showToast(t('repair.done', { name: Offer.name || '' }));
            }
        } catch (err) {
            showToast(t('repair.failed', { error: err.message }));
        }
    }

    // ---- Commission --------------------------------------------------------

    // Pairing can take minutes, so the reply is awaited past the server's own
    // commission cap — a client that gave up first would report a failure
    // nobody made. The device list refreshes on the server's node event either
    // way.
    const COMMISSION_WAIT = { timeout_ms: COMMISSION_TIMEOUT_MS + 30_000 };

    // `relay: { name }` when this phone lends its Bluetooth to the pairing
    // (utils/bluetoothRelay.js): the device picked in the browser's list.
    function handleCommission(setupCode, relay = null) {
        return send(COMMANDS.PAIRING_WITH_CODE, { setup_code: setupCode, ...(relay ? { relay } : {}) }, COMMISSION_WAIT);
    }

    // Phase 1b: pair a specific discovered device by id. The server resolves the
    // targeting (long discriminator) from its stored protocol_ref — the client
    // only supplies the id and the 8-digit setup PIN.
    // A waiting device's card opens the pairing sheet aimed at it, or the helper
    // app where this phone has it. ONE copy, for Home and the Devices page:
    // `over_bluetooth` decides whether the sheet offers this phone's Bluetooth and
    // shows the server's range, and a second copy had already dropped it from both.
    const addDiscovered = canRun(user, COMMANDS.DISCOVERY_COMMISSION)
        ? (device) => (device.over_bluetooth && pairings.helper_possible && helperRemembered(user)
            ? setHelperAsk({ discovery_id: device.discovery_id })
            : pushPage({ page: 'commission', target: {
                discovery_id:   device.discovery_id,
                display_name:   device.display_name,
                over_bluetooth: !!device.over_bluetooth,
            } }))
        : undefined;

    // "+": on an Android phone, the helper app or a code; anywhere else, a code.
    // None while nothing that is on pairs a device from a code (Matter off).
    const helperHere = pairings.helper_possible && helperPossible(user);
    const addDevice = canRun(user, COMMANDS.PAIRING_WITH_CODE) && pairings.can_pair_with_code
        ? () => (helperHere ? setHelperAsk({ choose: true }) : pushPage({ page: 'commission' }))
        : undefined;

    function handleCommissionTarget(discovery_id, Secret_) {
        return send(COMMANDS.DISCOVERY_COMMISSION, { discovery_id, ...Secret_ }, COMMISSION_WAIT);
    }

    // ---- Render ------------------------------------------------------------

    if (needsPasswordSetup) {
        return <SetPasswordPage userId={setupUserId} setupCode={setupCode} inviteToken={inviteToken} send={send} onComplete={handlePasswordSet} />;
    }
    if (needsLogin) {
        return <LoginPage
            send={send}
            notice={loginNotice}
            onLogin={handleLogin}
            onNeedsPasswordSetup={(userId, code) => {
                setNeedsPasswordSetup(true);
                setSetupUserId(userId);
                setSetupCode(code ?? '');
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

    // ★ ONE settings object, and the site settings are merged INTO it rather
    // than handed out separately, so display.js and every other reader keep
    // their one signature. They are server facts and updateSetting cannot write
    // them — USER_UPDATE ignores keys it does not own, and the only editor is
    // System Settings.
    const settings = { ...(user?.settings ?? {}), ...(site ?? {}) };

    const navValue = {
        pushPage,
        // Pages a feature switch has put out of sight (navDestinations.js).
        hiddenPages:         featureOffer(settings.features, 'ranges', rangesInUse(ranges)).shown ? [] : ['ranges'],
        theme,
        onToggleTheme:       toggleTheme,
        onFavorites:         goHome,
        onOrganizer:         guardedNav(openOrganizer,         'organizer'),
        onDevices:           guardedNav(() => pushPage({ page: 'devices' }), 'devices'),
        onLocationManager:   guardedNav(openLocationManager,   'location'),
        onWatchesManager:    guardedNav(openWatchesManager,    'watches'),
        onSchedulesManager:  guardedNav(openSchedulesManager,  'schedules'),
        onRangesManager:     guardedNav(openRangesManager,     'ranges'),
        onRoutineManager:    guardedNav(openRoutineManager,    'routine'),
        onSettingsManager:   guardedNav(openSettingsManager,   'settings'),
        onAccount:           guardedNav(openAccount,           'account'),
        onAbout:             guardedNav(openAbout,             'about'),
        onSystemMonitor:     guardedNav(openSystemMonitor,     'system_monitor'),
        onNetwork:           guardedNav(() => pushPage({ page: 'network' }), 'network'),
        onServerConfig:      guardedNav(openServerConfig,      'server_config'),
        // Deep-link to one card on that page. Used by a reason line whose repair
        // is a server setting rather than an edit to the record being read.
        onServerConfigSection: guardedNavTo(openServerConfig,  'server_config'),
        onUserAdmin:         guardedNav(openUserAdmin,         'user_admin'),
    };

    const userValue = {
        user,
        settings,
        updateSetting,
        onSignOut:      handleSignOut,
    };

    // Shared wiring for a RoutineList — the "＋ New routine…"
    // flow, and the tap that opens an already-linked row — spread into every page
    // that hosts an action picker (watch + mode editors). Both halves live in one
    // bundle so a page cannot pick up the picker and forget the opener, which is
    // how the mode editor's On Select / On Deselect rows stayed inert.
    // `active` is passed per-call-site (it varies by page).
    const actionPickerProps = {
        onOpenItem:          openRunItem,
        onCreateRoutine:     () => openRoutineEdit(null, { hideWatches: true }),
        newRoutineId:        lastCreatedRoutineId,
        onConsumeNewRoutine: () => setLastCreatedRoutineId(null),
    };

    // Render the page for one stack descriptor. `active` marks the top pane —
    // pages stay mounted while covered (so scroll/state survive), so managers
    // that must reflect edits made in a pushed editor reload when re-activated.
    function renderPage(d, active) {
        switch (d.page) {
            // The app bar belongs to Home, not to the shell around it. It has
            // to be INSIDE the root pane now that a pushed page is an ordinary
            // block in the document: as a sibling above the panes it would sit
            // above the pushed page instead of behind it, and the page would
            // start one bar-height down the document with two headers stacked.
            // In here it parallaxes away with the rest of Home, which is what it
            // always looked like it was doing behind a fixed page layer.
            case 'favorites':
                return (<>
                    <Header onAdd={addDevice} />
                    <HomePage
                        active={active}
                        devices={devices}
                        groups={groups}
                        routines={routines}
                        watches={watches}
                        modes={modes}
                        modesInUse={modesInUse}
                        activeModeCid={activeModeCid}
                        changingModeCid={changingModeCid}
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
                        showToast={showToast}
                        onFavoritesReorder={setFavoritesOrder}
                        onOpenRoutineEdit={openRoutineEdit}
                        onNavigateToCid={navigateToCid}
                        onOpenSubsystem={openSubsystem}
                        onOpenDates={(open_date = null) => pushPage({ page: 'organizer', view: 'dates', ...(open_date ? { once: { open_date } } : {}) })}
                        onOpenNote={openNote}
                        onAddDevice={addDevice}
                        user={user}
                        discovered={discovered}
                        onAddDiscovered={addDiscovered}
                        onDismissDiscovered={dismissDiscovered}
                        pairings={pairings}
                        onStopPairing={canRun(user, COMMANDS.PAIRING_STOP) ? stopPairing : undefined}
                        onDismissPairing={canRun(user, COMMANDS.PAIRING_DISMISS) ? dismissPairing : undefined}
                        onAckCommission={canRun(user, COMMANDS.DEVICE_ACK_COMMISSION) ? (node_cid) => send(COMMANDS.DEVICE_ACK_COMMISSION, { node_cid }).catch(() => {}) : undefined}
                    />
                </>);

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
                        onAddDevice={addDevice}
                        onOpenSubsystem={openSubsystem}
                        // A just-made group opens with its member picker up:
                        // members are an empty group's first job.
                        onOpenContainer={(device_cid, { pickMembers = false } = {}) => pushPage({
                            page: 'container', node_cid: null, ep_filter: null, device_cid, ...(pickMembers ? { once: { pick_members: true } } : {}),
                        })}
                        showToast={showToast}
                        discovered={discovered}
                        onAddDiscovered={addDiscovered}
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
                        send={send}
                        target={d.target ?? null}
                        devices={devices}
                        pairings={pairings.active}
                        onHelper={pairings.helper_possible ? setHelperAsk : undefined}
                        onStopPairing={canRun(user, COMMANDS.PAIRING_STOP) ? stopPairing : undefined}
                    />
                );

            case 'container':
                return (
                    <ContainerDetailPage
                        open
                        active={active}
                        device_cid={d.device_cid ?? null}
                        pickMembers={d.once?.pick_members ?? false}
                        send={send}
                        devices={devices}
                        locations={locations}
                        watches={watches}
                        routines={routines}
                        groups={groups}
                        modes={modes}
                        navGuardRef={navGuardRef}
                        onClose={popPage}
                        onOpenService={(svc) => pushPage({
                            page:       'device-detail',
                            node_cid:   nodeCidOf(svc.endpoint_cid),
                            ep_filter:  svc.endpoint_cid,
                            device_cid: null,
                        })}
                        onOpenGroup={g => openDeviceOrService(null, null, g.cluster_group_cid)}
                        onOpenGroupBehaviors={openGroupBehaviors}
                        onOpenServiceBehaviors={svc => openServiceBehaviors(null, svc)}
                        favorites={favorites}
                        onToggleFavorite={toggleFavorite}
                        ranges={ranges}
                        onOpenRangeEdit={openRangeEdit}
                        showToast={showToast}
                        onAddLocation={openLocationManager}
                        newLocationId={lastCreatedLocationId}
                        onConsumeNewLocation={() => setLastCreatedLocationId(null)}
                        onOpenDeviceCatalog={(target) => pushPage({
                            page: 'device_catalog',
                            target,
                        })}
                    />
                );

            case 'device-detail':
                return (
                    <DeviceDetailPage
                        open
                        node_cid={d.node_cid ?? null}
                        ep_filter={d.ep_filter ?? null}
                        device_cid={d.device_cid ?? null}
                        connected={connected}
                        send={send}
                        devices={devices}
                        locations={locations}
                        watches={watches}
                        routines={routines}
                        groups={groups}
                        modes={modes}
                        onGroupsChange={setGroups}
                        onWatchesChange={setWatches}
                        active={active}
                        navGuardRef={navGuardRef}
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
                        onOpenSounds={openSounds}
                        onOpenGroup={g => openDeviceOrService(null, null, g.cluster_group_cid)}
                        onOpenKit={k => openDeviceOrService(null, null, k.device_cid)}
                        ranges={ranges}
                        onOpenRangeEdit={openRangeEdit}
                        favorites={favorites}
                        onToggleFavorite={toggleFavorite}
                        showToast={showToast}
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
                    />
                );

            case 'properties':
                return (
                    <DevicePropertiesPage
                        open
                        node_cid={d.node_cid ?? null}
                        ep_filter={d.ep_filter ?? null}
                        connected={connected}
                        locations={locations}
                        onClose={popPage}
                        send={send}
                    />
                );

            case 'location':
                return (
                    <LocationManagerPage
                        open
                        locations={locations}
                        devices={devices}
                        onClose={popPage}
                        active={active}
                        navGuardRef={navGuardRef}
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
                        showToast={showToast}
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
                        showToast={showToast}
                        devices={devices}
                        locations={locations}
                        routines={routines}
                        favorites={favorites}
                        onToggleFavorite={toggleFavorite}
                        onSaved={upsertRoutine}
                        onClose={popPage}
                        onDeleted={removeRoutine}
                        navGuardRef={navGuardRef}
                        hideWatches={d.hideWatches ?? false}
                        presetTarget={d.presetTarget ?? null}
                        active={active}
                        onOpenWatchEdit={openWatchEdit}
                        onOpenModeEdit={openModeEdit}
                        onOpenRoutineEdit={openRoutineEdit}
                        onCreateSchedule={() => openScheduleEdit()}
                        onOpenSchedule={schedule => openScheduleEdit({ schedule })}
                        newScheduleId={lastCreatedScheduleId}
                        onConsumeNewSchedule={() => setLastCreatedScheduleId(null)}
                    />
                );
            }

            case 'watches':
                return (
                    <WatchManagerPage
                        open
                        onClose={popPage}
                        send={send}
                        showToast={showToast}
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
                        showToast={showToast}
                        devices={devices}
                        locations={locations}
                        modes={modes}
                        modesInUse={modesInUse}
                        routines={routines}
                        onRoutinesChange={setRoutines}
                        active={active}
                        {...actionPickerProps}
                        onCreateRoutine={() => openRoutineEdit(null, { hideWatches: true, presetTarget: d.controlTarget ?? null })}
                        onCreateMode={() => openModeEdit()}
                        onOpenMode={openModeEdit}
                        newModeId={lastCreatedModeId}
                        onConsumeNewMode={() => setLastCreatedModeId(null)}
                        onCreateSchedule={() => openScheduleEdit()}
                        onOpenSchedule={schedule => openScheduleEdit({ schedule })}
                        newScheduleId={lastCreatedScheduleId}
                        onConsumeNewSchedule={() => setLastCreatedScheduleId(null)}
                        onOpenRangeEdit={openRangeEdit}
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
                        onWatchesChange={setWatches}
                        onGroupsChange={setGroups}
                        onRoutinesChange={setRoutines}
                        onClose={popPage}
                        onOpenWatchEdit={openWatchEdit}
                        onOpenRoutineEdit={openRoutineEdit}
                        onOpenModeEdit={openModeEdit}
                        onOpenServiceBehaviors={openServiceBehaviors}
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
                        showToast={showToast}
                        devices={devices}
                        routines={routines}
                        watches={watches}
                        onWatchesChange={setWatches}
                        onClose={popPage}
                        onOpenScheduleEdit={openScheduleEdit}
                        onOpenWatchEdit={openWatchEdit}
                        onOpenCurveEdit={openCurveEdit}
                        openCid={d.once?.open_cid ?? null}
                    />
                );

            case 'schedule_edit':
                return (
                    <ScheduleAllowEditPage
                        open
                        initialSchedule={d.schedule ?? null}
                        send={send}
                        showToast={showToast}
                        onSaved={saved => { if (saved) setLastCreatedScheduleId(saved.schedule_allow_cid); }}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );

            case 'curve_edit':
                return (
                    <CurveEditPage
                        open
                        initialCurve={d.curve ?? null}
                        send={send}
                        showToast={showToast}
                        onSaved={saved => { if (saved) setLastCreatedCurveId(saved.curve_cid); }}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );

            case 'ranges':
                return (
                    <RangesPage
                        open
                        send={send}
                        showToast={showToast}
                        devices={devices}
                        ranges={ranges}
                        onRangesChange={setRanges}
                        onOpenRangeEdit={openRangeEdit}
                        onClose={popPage}
                    />
                );

            case 'sounds':
                return <SoundsPage open send={send} showToast={showToast} speaker_cid={d.speaker_cid ?? null} onClose={popPage} />;

            case 'range_edit':
                return (
                    <RangeEditPage
                        open
                        initialRange={d.range ?? null}
                        preset={d.preset ?? null}
                        attachTo={d.attachTo ?? null}
                        devices={devices}
                        ranges={ranges}
                        send={send}
                        showToast={showToast}
                        onClose={popPage}
                        onOpenCid={navigateToCid}
                        navGuardRef={navGuardRef}
                        active={active}
                    />
                );


            case 'settings':
                return <UserSettingsPage open send={send} connected={connected} helperState={pairings.helper ?? null} helperPossible={pairings.helper_possible} onClose={popPage} />;

            case 'account':
                return <AccountPage open send={send} onClose={popPage} />;

            case 'about':
                return <AboutPage open send={send} onOpenTerms={openTerms} onOpenPrivacy={openPrivacy} onClose={popPage} />;

            case 'terms':
                return <TermsPage open repoUrl={d.repoUrl} onClose={popPage} />;

            case 'privacy':
                return <PrivacyPage open onClose={popPage} />;

            case 'mode_edit':
                return (
                    <ModeEditPage
                        open
                        mode={d.mode ?? null}
                        active={active}
                        send={send}
                        routines={routines}
                        watches={watches}
                        devices={devices}
                        onOpenCid={navigateToCid}
                        onSaved={upsertMode}
                        onClose={popPage}
                        navGuardRef={navGuardRef}
                        showToast={showToast}
                        {...actionPickerProps}
                    />
                );

            case 'organizer':
                return <OrganizerPage open connected={connected} user={user} onClose={popPage} showToast={showToast}
                                  favorites={favorites} onToggleFavorite={toggleFavorite}
                                  initialView={d.view} openDate={d.once?.open_date}
                                  onOpenArchived={kind => pushPage({ page: 'organizer_archived', kind })}
                                  onOpenNote={openNote} />;

            case 'organizer_archived':
                return <OrganizerArchivedPage open send={send} connected={connected} user={user} kind={d.kind}
                                              onClose={popPage} showToast={showToast} />;

            case 'note_edit':
                return <NoteEditPage open entry_id={d.entry_id} focus={!!d.once?.focus} onClose={popPage}
                                     showToast={showToast} favorites={favorites} onToggleFavorite={toggleFavorite} />;

            case 'server_config':
                return (
                    <ServerConfigPage
                        open
                        send={send}
                        onClose={popPage}
                        onOpenSecurityPolicy={() => pushPage({ page: 'security_policy' })}
                        onOpenSeverityColors={() => pushPage({ page: 'severity_colors' })}
                        onOpenDeviceCatalog={() => pushPage({ page: 'device_catalog' })}
                        onOpenSubsystem={openSubsystem}
                        focus={d.once?.focus ?? null}
                        navGuardRef={navGuardRef}
                        active={active}
                        showToast={showToast}
                    />
                );

            case 'network':
                return (
                    <NetworkPage
                        open
                        send={send}
                        devices={devices}
                        onClose={popPage}
                        onOpenCid={navigateToCid}
                    />
                );

            case 'system_monitor':
                return (
                    <SystemMonitorPage
                        open
                        send={send}
                        onClose={popPage}
                        onOpenSubsystem={openSubsystem}
                        onOpenCid={navigateToCid}
                        focus={d.once?.focus ?? null}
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
                        onNavigateToCid={navigateToCid}
                        focus={d.once?.focus ?? null}
                        navGuardRef={navGuardRef}
                        active={active}
                        showToast={showToast}
                    />
                );

            case 'yolink_config':
                return (
                    <YoLinkConfigPage
                        open
                        send={send}
                        onClose={popPage}
                        onNavigateToCid={navigateToCid}
                        navGuardRef={navGuardRef}
                        active={active}
                        showToast={showToast}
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
        <ClusterStateContext.Provider value={subscribeClusterState}>
        <OrganizerEventsContext.Provider value={subscribeOrganizerEvents}>
        <OrganizerProvider send={send} connected={connected}>
        <OrganizerNavScope>
        <NotificationEventsContext.Provider value={subscribeNotificationEvents}>
        <LabelProvider devices={devices} locations={locations} removed={removed}>
        <SeverityProvider>
        <ConnectionContext.Provider value={Connection_}>
            <ConnectionNotice />

            <>
                <NavViewport stack={pageStack} renderPage={renderPage} />

                {/* Outside the panes on purpose — see barNav.jsx. It needs the
                    TOP descriptor's page for both of its questions: which
                    button is current, and whether this page is one the bar
                    belongs on at all. */}
                <NavBar currentPage={pageStack[pageStack.length - 1]?.page} />

                <Toast message={toastMsg} visible={toastVisible} sticky={toastSticky} action={toastAction} onDismiss={hideToast} />

                <SheetHelper
                    ask={helperAsk}
                    onClose={asked => setHelperAsk(Now_ => (Now_ === asked ? null : Now_))}
                    send={send}
                    helperState={pairings.helper ?? null}
                    onSearch={() => setHelperAsk({})}
                    onEnterCode={() => pushPage({ page: 'commission' })}
                    onOpening={goHome}
                />

                {/* Re-pair offer. Declining does nothing at all: the old device
                    stays where it is for the user to remove when they are ready,
                    and its own page keeps offering this for as long as the new
                    one is untouched. */}
                <ModalConfirm
                    open={!!remapOffer}
                    title={t('repair.offer_title')}
                    body={<>
                        <p>{t('repair.offer_body', { name: remapOffer?.name || t('repair.a_known_device') })}</p>
                        {/* ⚠ What adopting CLEARS on the device just paired. All
                            but always empty — it is seconds old — but this prompt
                            survives the commission modal closing, so it must be
                            able to say so rather than assume it. */}
                        {labelled(remapOffer?.discards, LOST_AS).length > 0 && (<>
                            <p><strong>{t('repair.clearing', { name: remapOffer?.name || '' })}</strong></p>
                            <ul>
                                {labelled(remapOffer?.discards, LOST_AS).map(d => (
                                    <li key={`${d.table}.${d.column}`}>
                                        {t(LOST_AS[`${d.table}.${d.column}`])}
                                    </li>
                                ))}
                            </ul>
                        </>)}
                    </>}
                    confirmLabel={t('repair.offer_confirm')}
                    cancelLabel={t('repair.offer_decline')}
                    onConfirm={acceptRemapOffer}
                    onCancel={() => setRemapOffer(null)}
                />
            </>
        </ConnectionContext.Provider>
        </SeverityProvider>
        </LabelProvider>
        </NotificationEventsContext.Provider>
        </OrganizerNavScope>
        </OrganizerProvider>
        </OrganizerEventsContext.Provider>
        </ClusterStateContext.Provider>
        </TimerEventsContext.Provider>
        </NavContext.Provider>
        </UserContext.Provider>
    );
}
