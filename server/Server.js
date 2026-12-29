// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

/**
 * Matter Automation Server
 * The home server: protocol adapters, device state and the routine system
 *
 * This is the application orchestrator — it initializes and connects
 * all the components but delegates actual work to specialized classes:
 *
 * - Matter:            Protocol adapter for Matter endpoints (all Matter-specific logic)
 * - SyncService:       Database sync orchestration (all protocol adapters)
 * - PwaServer:         Serves the client and its WebSocket transport
 * - Commands:          All command handlers and routing
 * - Event:             Protocol-agnostic event routing
 * - DeviceService:     Protocol-agnostic device service layer (commands, state, index)
 * - Group:             Endpoint group management
 * - Kit:               Co-location of dissimilar services (display viewport)
 * - Watch:           Watch matching and modifier evaluation
 * - Routine:           Routine execution
 * - Notification:      Alert output — push notifications, audio, and future channels
 * - Database:          Database abstraction
 *
 * Commands covers:
 *   System      ping, status
 *   Matter      commissioning, node management, sync
 *   Endpoint    device control
 *   Mode        mode management
 *   Watch     watch queries
 *   Routine     routine queries
 *
 * Domain objects:
 *   Fabric:    Represents a protocol fabric, owns Nodes
 *   Node:      Represents a physical device, owns Endpoints
 *   Endpoint:  Represents a single device capability, owns Clusters and state
 *   Cluster:   Represents a cluster on an endpoint, owns Attributes
 *
 * Protocol adapters (Matter, future Zigbee, ZWave) handle all
 * protocol-specific logic. Everything above that layer is generic.
 */

import './env.js';

import path from 'path';
import fs   from 'fs';
import os   from 'os';
import { fileURLToPath } from 'url';

import { log, setDebug }     from '../shared/Utils.js';
import { NAME as BRAND, SLUG } from '../shared/Brand.js';
import { MatterAdapter }     from './classes/protocol/matter/MatterAdapter.js';
import { YoLinkAdapter }     from './classes/protocol/yolink/YoLinkAdapter.js';
import { LocalAdapter }      from './classes/protocol/LocalAdapter.js';
import { DeviceService }     from './classes/domain/DeviceService.js';
import { UserOverride }      from './classes/domain/UserOverride.js';
import { Interlocks }        from './classes/domain/Interlocks.js';
import { SyncService }       from './classes/domain/SyncService.js';
import { RemapService }      from './classes/domain/RemapService.js';
import { ProtocolSwitch }    from './classes/managers/ProtocolSwitch.js';
import { Event }             from './classes/routine/Event.js';
import { ValueResolver }     from './classes/domain/ValueResolver.js';
import { Watch }           from './classes/routine/Watch.js';
import { Routine }           from './classes/routine/Routine.js';
import { Timer }             from './classes/routine/Timer.js';
import { ScheduleDoEngine } from './classes/routine/ScheduleDoEngine.js';
import { CurveFollower }  from './classes/routine/CurveFollower.js';
import { EventLog }          from './classes/log/EventLog.js';
import { ChangeLog }          from './classes/log/ChangeLog.js';
import { ServerEvents }       from './classes/log/ServerEvents.js';
import { TelemetryLog }      from './classes/log/TelemetryLog.js';
import { PwaServer }        from './classes/client/PwaServer.js';
import { RemoteAccess }     from './classes/client/tunnel/RemoteAccess.js';
import { Commands }          from './classes/client/Commands.js';
import { Session }           from './classes/client/Session.js';
import { SetupCode }         from './classes/client/SetupCode.js';
// Database adapter is selected at runtime from config.db.type — see
// initializeDatabase(). Do not import a concrete adapter statically here.
import { Dictionaries }      from './classes/storage/Dictionaries.js';
import { Migrator }          from './classes/storage/Migrator.js';
import { Group }             from './classes/managers/Group.js';
import { Kit }               from './classes/managers/Kit.js';
import { Location }          from './classes/managers/Location.js';
import { Mode }              from './classes/managers/Mode.js';
import { Sun }               from './classes/managers/Sun.js';
import { Calendar }          from './classes/managers/Calendar.js';
import { RemovedNames }      from './classes/managers/RemovedNames.js';
import { ScheduleAllow }    from './classes/managers/ScheduleAllow.js';
import { Curve }             from './classes/managers/Curve.js';
import { Calc }              from './classes/managers/Calc.js';
import { Placement }         from './classes/managers/Placement.js';
import { Range }             from './classes/managers/Range.js';
import { StateClock }        from './classes/domain/StateClock.js';
import { Device }            from './classes/managers/Device.js';
import { DeviceProjection }  from './classes/managers/DeviceProjection.js';
import { UserService }       from './classes/managers/UserService.js';
import { HealthMonitor }      from './classes/monitor/HealthMonitor.js';
import { Maintenance }        from './classes/storage/Maintenance.js';
import { Firmware }           from './classes/monitor/Firmware.js';
import { UpdateCheck }        from './classes/monitor/UpdateCheck.js';
import { Backup }             from './classes/host/Backup.js';
import { OsUpdates }          from './classes/host/OsUpdates.js';
import { ServerUpdate }       from './classes/host/ServerUpdate.js';
import { Upkeep }             from './classes/host/Upkeep.js';
import { BorderRouterInstall } from './classes/host/BorderRouterInstall.js';
import { switchRadioOnAtStart } from './classes/host/BluetoothChoice.js';
import { TelemetryPoller }    from './classes/log/TelemetryPoller.js';
import { Discovery }          from './classes/managers/Discovery.js';
import { FavoriteService }   from './classes/managers/FavoriteService.js';
import { Authz }             from './classes/client/Authz.js';
import { Severity }          from './classes/managers/Severity.js';
import { AutoName }          from './classes/managers/AutoName.js';
import { Notification }      from './classes/notification/Notification.js';
import { Sound }             from './classes/managers/Sound.js';
import { Pairing }           from './classes/managers/Pairing.js';
import { BluetoothRelay }    from './classes/client/BluetoothRelay.js';
import { Config, RUNTIME_SECRETS, applyTimezone, isDebugForced, installRoot, remoteAccessOffered } from './classes/Config.js';
import { Host }              from './classes/host/Host.js';
import { acquireInstanceLock, releaseInstanceLock } from './classes/host/InstanceLock.js';
import { ReadyFile }         from './classes/host/ReadyFile.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// sysexits.h EX_CONFIG. ★ A DISTINCT code for "the configuration on disk is
// unusable", because restarting cannot fix it — the unit pairs this with
// `RestartPreventExitStatus=78` so systemd stops instead of relaunching every
// 5s forever. A generic exit 1 looked identical to a crash, which is exactly
// how a missing YoLink secret produced 125 consecutive restarts that buried the
// real message under its own repetitions.
//
// ⚠ Do NOT reuse this for anything a restart could plausibly clear.
const EX_CONFIG = 78;

// sysexits.h EX_UNAVAILABLE — "another instance already holds the lock". Also
// unretryable, but for a different reason than EX_CONFIG: nothing on disk is
// wrong, the service is simply already running. Kept distinct so the exit code
// still says WHICH of the two happened.
const EX_UNAVAILABLE = 69;

/**
 * Where a human should actually go to edit .env.
 *
 * A released install runs out of `<prefix>/current`, a symlink into
 * `releases/<version>/`, and `.env` inside it is itself a symlink to
 * `<prefix>/.env`. Printing the unresolved path told the user to edit a file
 * inside a release directory that the next update replaces. Resolve the
 * symlink so the instruction stays true. Falls back to the literal path when
 * the file does not exist yet — which is precisely when it is being reported.
 */
function envPathForHumans() {
    const literal = path.join(__dirname, '..', '.env');
    try {
        return fs.realpathSync(literal);
    } catch {
        return literal;
    }
}

// ============================================================================
// CONFIG FILE
// ============================================================================

const configPath = path.join(__dirname, '..', 'config.json');
let fileConfig;
try {
    fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (err) {
    console.error(`ERROR: Could not load config.json: ${err.message}`);
    console.error(`       Copy config.example.json to config.json and fill in your credentials.`);
    process.exit(EX_CONFIG);
}

// Merge secrets from environment — never store these in config.json.
fileConfig.email = fileConfig.email || {};
fileConfig.db    = fileConfig.db    || {};

// ★ ONE loop over the one table. Which secret goes where, and when it is
// REQUIRED, are declared in RUNTIME_SECRETS and read by both this boot check and
// Config.write()'s refusal to persist a config that cannot boot. Restating the
// requirement in two places is what let the YoLink one drift: the save accepted
// `enabled: true` that the boot path then rejected, and the process exited into
// a config the UI could no longer reach to correct.
//
// ⚠ Only sections that EXIST are touched, so this never invents a `yolink` key
// on a config that has none — write() serialises this object wholesale.
for (const { section, key, env_key } of RUNTIME_SECRETS) {
    if (!fileConfig[section]) continue;
    fileConfig[section][key] = process.env[env_key];
}

// ============================================================================
// TIMEZONE
// ============================================================================
// The server's clock, applied to the process before anything can read one.
//
// ★★ THE SCHEDULER HAS ALWAYS RUN ON THE PROCESS ZONE — ScheduleDoEngine,
// CurveFollower and ScheduleAllow ask a Date for getHours()/getDay(), so "fire
// at 8:00 PM" has never meant anything but 8:00 PM here. What changes is that
// the zone is now SAYABLE from the app instead of being whatever /etc/localtime
// happens to hold, which took root to see and root to correct.
//
// ★ It sits in `location` beside the coordinates because it is the same fact
// about the same house: sunset and 8:00 PM are one clock, and splitting their
// owners is what let a schedule and its own event log print two different times
// for one firing. It is emphatically NOT a user setting — time_format is how a
// person likes to read a clock, this is which clock the server is on.
//
// Unset means "follow the host", so an install that never opens the card keeps
// behaving exactly as it did.
const TIMEZONE = applyTimezone(fileConfig.location?.timezone);

// Email is optional: Notification.js disables the email channel (with a
// logged warning) when EMAIL_PASSWORD is absent, so a fresh install boots
// without any secrets configured.
if (!process.env.EMAIL_PASSWORD) {
    console.warn('WARN: EMAIL_PASSWORD not set — email notifications and invites are disabled until it is added to .env');
}

// ⚠ Only GENUINELY unrunnable configuration is fatal — today just DB_PASSWORD
// for a Postgres install, where there is no server without it.
//
// ★★ An OPTIONAL adapter's missing secret must never land here, and the
// difference is the whole bug. YOLINK_UAC_SECRET used to be required, so an
// enabled adapter with no secret exited the process — under `Restart=always`
// that is an unbounded restart loop (observed: 125 in a row). And because
// `yolink` is a RESTART_KEY, the save that enabled it had ALREADY persisted
// `enabled: true`, so the UI that could switch it back off was served by the
// process that would not boot. Recovery meant editing config.json over SSH.
// A setting reachable from the app must never make the app unreachable.
//
// The right pattern was already above: EMAIL_PASSWORD absent disables the email
// channel with a warning and boots. The YoLink adapter start site does the same
// — one guard, at the point of use.
const missing = RUNTIME_SECRETS
    .filter(Secret => Secret.requiredWhen(fileConfig[Secret.section]))
    .map(Secret => Secret.env_key)
    .filter(env_key => !process.env[env_key]);
if (missing.length > 0) {
    console.error(`FATAL: Missing required environment variables: ${missing.join(', ')}`);
    console.error(`       Add them to ${envPathForHumans()}`);
    process.exit(EX_CONFIG);
}

// ============================================================================
// DEBUG FLAG
// ============================================================================
// DEBUG-level logging is ON if ANY of three say so: the `logging.debug` setting
// (the System Settings page's toggle), the `--debug` argument, or DEBUG=1 in the
// environment. Off by default so production logs stay clean.
//
// ★ The environment can only force it ON, never off. The setting is the switch
// a person throws day to day and applies live (Config._reloadLiveSettings); the
// flag and the env var are the route into a server whose UI cannot be reached,
// which is exactly when the logs are wanted. Because that means an env var can
// beat the toggle, SYSTEM_CONFIG_GET reports `debug_forced_by_env` so the page
// can say so rather than leave a switch that silently does nothing.

const DEBUG_ENV = isDebugForced();
const DEBUG     = DEBUG_ENV || fileConfig.logging?.debug === true;
setDebug(DEBUG);
if (DEBUG) {
    console.log(`[Server] Debug logging enabled (${DEBUG_ENV ? '--debug/DEBUG env' : 'logging.debug setting'})`);
}

// ============================================================================
// AUTOMATION SERVER
// ============================================================================

class AutoServer {
    constructor(config = {}) {
        this.config = {
            pwaPort: 8443,
            ...config
        };

        // Server (app) version — single source of truth is server/package.json.
        // This is THE app version for versioning purposes (DB stamps, downgrade
        // guard, server-info); the client carries its own UI version.
        const _pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
        this.version = _pkg.version;

        // ====================================================================
        // Local variables
        // ====================================================================
        this._shuttingDown = false;
        this._pidFile      = path.join(installRoot(), `${SLUG}-server.pid`);
        this._readyFile    = path.join(installRoot(), `${SLUG}-server.ready`);

        // ====================================================================
        // Classes
        // ====================================================================

        // Data services
        this.Database        = null;
        this.Migrator        = null;
        this.Dictionaries    = null;
        this.Severity        = null;   // severity matrix, in memory (managers/Severity.js)
        this.SyncService     = null;
        this.Remap           = null;   // re-pair / replace: moves a config between nodes (domain/RemapService.js)
        this.ProtocolSwitch  = null;   // switching a protocol off: what blocks it, and forgetting its devices

        // Protocol adapter classes
        this.Matter          = null;   // Protocol adapter: Matter
        this.YoLink          = null;   // Protocol adapter: YoLink (cloud REST + MQTT)
        this.Local           = null;   // Protocol adapter: this machine's own outputs
        // Future: this.Zigbee = null;
        // Future: this.Zwave  = null;

        // Event classes
        this.Event           = null;
        this.ValueResolver   = null;
        this.DeviceService   = null;
        this.UserOverride    = null;
        this.Interlocks      = null;

        // Routine classes
        this.Watch         = null;
        this.Routine         = null;
        this.Timer           = null;
        this.ScheduleAllow   = null;   // Allow definitions + predicate (managers/ScheduleAllow.js)
        this.Curve           = null;   // reusable time-curve definitions + lookup (managers/Curve.js)
        this.Calc            = null;   // calculated readings: dew point, dew gap (managers/Calc.js)
        this.Range           = null;   // Ranges: bands over readings, and which band each is in (managers/Range.js)
        this.StateClock      = null;   // since when each service has been in its state (domain/StateClock.js)
        this.Placement       = null;   // where each reading shows on a service or kit (managers/Placement.js)
        this.ScheduleDoEngine = null;  // Do-source arming (routine/ScheduleDoEngine.js)
        this.CurveFollower   = null;   // clock-driven level-curve re-assertion (routine/CurveFollower.js)
        this.EventLog        = null;
        this.TelemetryLog    = null;

        // Feature classes
        this.Group           = null;
        this.Kit             = null;
        this.Location        = null;
        this.Mode            = null;
        this.Sun             = null;
        this.Calendar        = null;
        this.RemovedNames    = null;   // what removed records were called (managers/RemovedNames.js)
        this.Device          = null;
        this.DeviceProjection = null;
        this.AutoName        = null;   // derives "*"-marked names/descriptions (managers/AutoName.js)
        this.User            = null;
        this.Favorites       = null;
        this.Notification    = null;
        this.Sound           = null;
        this.Pairing         = null;   // pairings in progress (managers/Pairing.js)
        this.ReadyFile       = null;   // "started", for the server update's check (host/ReadyFile.js)
        this.BluetoothRelay  = null;   // phones lending their Bluetooth to a pairing
        this.Session         = null;
        this.SetupCode       = null;
        this.Config          = null;
        this.Host            = null;
        this.Health          = null;
        this.Maintenance     = null;
        this.TelemetryPoller = null;
        this.Discovery       = null;

        // Client classes;
        this.Commands        = null;   // Commands instance
        this.Pwa             = null;   // PwaServer instance
        this.Remote          = null;   // RemoteAccess: this server through the relay
    }

    // ========================================================================
    // INITIALIZATION
    // ========================================================================

    async initialize() {
        try {
            this.log('INFO', 'Server', 'Initializing Matter Automation Server...');

            // Said once, at boot, because it is the clock every schedule on the
            // server is read against and the fastest way to explain a Do that
            // fires an hour off.
            this.log('INFO', 'Server', `Timezone: ${TIMEZONE}`);

            // To prevent multiple instances of AutoServer
            acquireInstanceLock(this, this._pidFile);

            // Initialize database first — everything else may need to log
            await this.initializeDatabase();

            // Initialize dictionaries layer
            this.Dictionaries = new Dictionaries(this);

            // Load lookup tables into memory
            await this.Dictionaries.loadAllDictionaries();

            // Initialize authorization policy (roles + command capabilities).
            // Loaded from the authz_* tables into memory, like the dictionaries.
            this.Authz = new Authz(this);
            await this.Authz.load();

            // Load the severity matrix into memory. Sits with the other policy
            // tables (dictionaries, authz) because it is read on every status
            // render and must never hit the database again after startup.
            this.Severity = new Severity(this);
            await this.Severity.load();

            // Initialize event handler (needed before protocol connections)
            this.Event = new Event(this);

            this.ValueResolver = new ValueResolver(this);

            // Initialize sync service — used by all protocol adapters
            this.SyncService = new SyncService(this);

            // Initialize device service — protocol-agnostic service layer
            this.DeviceService = new DeviceService(this);
            // Its two command chokepoints ask both of these, so they are built
            // beside it — before anything can send a command.
            this.UserOverride  = new UserOverride(this);
            this.Interlocks    = new Interlocks(this);

            // What removed records were called. Before every manager that can
            // remove one — Kit.loadKits below already dissolves a kit that fits
            // no type.
            this.RemovedNames = new RemovedNames(this);
            await this.RemovedNames.load();

            // Initialize group manager and load groups
            this.Group = new Group(this);
            await this.Group.loadGroups();

            // Initialize kit manager and load kits — each of a type (Kit_Types_Design)
            this.Kit = new Kit(this);
            await this.Kit.loadKits();

            // Initialize location, mode, device, and user managers
            this.Location = new Location(this);
            this.Mode     = new Mode(this);
            this.Sun      = new Sun(this);
            this.Calendar = new Calendar(this);
            await this.Calendar.load();
            this.ScheduleAllow = new ScheduleAllow(this);   // definitions + predicate (no load — DB-backed, on demand)
            this.Curve    = new Curve(this);      // reusable time-curve library (loaded into memory)
            await this.Curve.load();
            // Calculated readings. Loaded before any adapter connects: the first
            // sync's attribute reports already feed them.
            this.Calc     = new Calc(this);
            await this.Calc.load();
            // Ranges: loaded with the calculated readings they may be worn by;
            // put in their bands once the adapters have synced (below).
            // The clock the "Open · 23m" chip and a watch's "for at least" read.
            this.StateClock = new StateClock(this);
            this.Range    = new Range(this);
            await this.Range.load();
            // A kit's calculated attributes follow what its members measure:
            // made or retired to match them, once both libraries above are
            // loaded. A service's are made as its node syncs (Calc.syncNode).
            await this.Kit.syncAllCalcs();
            // Where each reading shows — read by every service the projection builds.
            this.Placement = new Placement(this);
            await this.Placement.load();
            this.Device   = new Device(this);
            // The shapes a client receives (DEVICE_GET_ALL, the single fetch).
            this.DeviceProjection = new DeviceProjection(this);
            // Auto-name deriver. Reads through DeviceService/Group/Mode/Location
            // (via cidName), so it is constructed after them; it holds no state
            // of its own and needs no load.
            this.AutoName = new AutoName(this);
            // Re-pair and Replace. Constructed after Device and AutoName because
            // it rebuilds through both once a remap has moved the rows.
            this.Remap    = new RemapService(this);
            this.ProtocolSwitch = new ProtocolSwitch(this);
            this.User      = new UserService(this);
            this.Favorites = new FavoriteService(this);

            // Initialize notification system — loads user and alert data used
            // by Watch and Routine immediately once they are ready.
            this.Notification = new Notification(this);
            await this.Notification.initialize();

            // Initialize session manager — prunes expired tokens at startup.
            this.Session = new Session(this);
            await this.Session.initialize();

            // First-run only: the code that must accompany the first sign-in.
            this.SetupCode = new SetupCode(this);
            await this.SetupCode.initialize();

            // Runtime accessor for config.json / .env — no initialize() needed.
            this.Config = new Config(this);
            // Finish any rename config.json still carries the old side of. Here
            // because it must land before anything reads a renamed key, and
            // before a client can save over the file from the config editor.
            await this.Config.upgradeLegacyKeys();

            // The sound library. After Config, because it converts a
            // default_sound still stored by filename (Sound._convertStoredNames)
            // and writes the file back; before the protocol adapters, whose
            // first sync builds the speakers' Play arguments from it.
            this.Sound = new Sound(this);
            await this.Sound.load();

            // Pairings in progress. Memory only, so nothing to load; here so it
            // exists before any client can send a pairing command.
            this.Pairing = new Pairing(this);
            // A phone lending its Bluetooth to one of them. Memory only too.
            this.BluetoothRelay = new BluetoothRelay(this);

            // Reboot/shutdown of the machine itself — no initialize() either.
            this.Host = new Host(this);

            // Initialize watch and routine engines before connecting to any
            // protocol adapter — the startup sync may immediately detect node
            // removals and flag dangling references, which needs both.
            this.Watch  = new Watch(this);
            this.Routine  = new Routine(this);
            this.Timer    = new Timer(this);
            this.EventLog = new EventLog(this);
            this.ChangeLog = new ChangeLog(this);
            this.ServerEvents = new ServerEvents(this);
            await this.ServerEvents.load();
            this.TelemetryLog = new TelemetryLog(this);

            // Which attributes have ever actually reported. Must run before the
            // first sync builds service payloads, since it gates the chart and
            // chip flags on those payloads.
            await this.TelemetryLog.load();

            // Restore active timers from DB. Runs before any client connects so
            // clients always see the correct timer state on first connection.
            await this.Timer.load();

            // Arm schedule-type watches (next future occurrence only — fires
            // missed while the server was down are skipped).
            this.ScheduleDoEngine = new ScheduleDoEngine(this);
            await this.ScheduleDoEngine.load();

            // A radio a person switched on while Matter held it goes on HERE,
            // before any protocol connects and so before the Bluetooth library
            // is loaded (BluetoothChoice.switchRadioOnAtStart).
            await switchRadioOnAtStart(this);

            // Initialize the Matter protocol adapter and connect.
            // connect() creates the Fabric domain object and calls start_listening.
            // The onConnected callback runs after every successful connect (initial
            // and reconnect) to sync fabric + nodes + endpoints via SyncService.
            // Future: this.Zigbee = new Zigbee(this, { ... }); await this.Zigbee.connect();
            //
            // Opt-out via config.matter.enabled === false — same adapter contract as
            // YoLink. Absent reads ON, so installs from before the switch are
            // unaffected; a fresh install writes false and waits to be switched on. A disabled Matter also skips the
            // border-router stack: HealthMonitor reports it as not_configured, not down.
            if (MatterAdapter.isSwitchedOn(this.config)) {
                this.Matter = new MatterAdapter(this, {
                    otbrUrl:     this.config.matter?.otbr_url,
                    onConnected: () => this.SyncService.syncAdapter(this.Matter),
                });
                try {
                    // Awaited so the initial Matter sync (onConnected) populates
                    // the device index before override-hold restoration below,
                    // which resolves each hold's on/off cluster from that index.
                    await this.Matter.connectWithRetry();
                } catch (error) {
                    // Matter failing to open must not take down the server:
                    // connectWithRetry() has already armed the reconnect loop, and
                    // onConnected syncs everything once it comes up. WARN (not
                    // ERROR) because a retry that is expected to happen is not a
                    // failure; connect() already logged the underlying error.
                    this.log('WARN', 'Server', `Matter adapter not yet connected (will keep retrying): ${error.message}`);
                }
            } else {
                this.log('INFO', 'Server', 'Matter adapter disabled (config.matter.enabled = false) — skipping');
            }

            // Initialize the YoLink protocol adapter (cloud REST + MQTT) when
            // configured. Same adapter contract as Matter — SyncService.syncAdapter
            // and adapterFor(protocol) routing handle it generically. Opt-in via
            // config.yolink.enabled so deployments without YoLink are unaffected.
            // Switched on but missing what it needs to start, it says why and
            // is skipped for this boot (ProtocolAdapter.startRefusal).
            const yolink_refusal = YoLinkAdapter.isSwitchedOn(this.config)
                ? YoLinkAdapter.startRefusal(this.config) : null;
            if (yolink_refusal) {
                this.log('WARN', 'Server', yolink_refusal);
            } else if (YoLinkAdapter.isSwitchedOn(this.config)) {
                this.YoLink = new YoLinkAdapter(this, {
                    ...this.config.yolink,
                    onConnected: () => this.SyncService.syncAdapter(this.YoLink),
                });
                try {
                    await this.YoLink.connectWithRetry();
                } catch (error) {
                    // A YoLink outage must not take down the server or Matter.
                    // Reaching the cloud needs the internet, which after a power
                    // cut comes up well behind the Pi — so this is the EXPECTED
                    // boot outcome, not a failure. connectWithRetry() has armed
                    // the loop; it reconnects on its own once the link returns.
                    this.log('WARN', 'Server', `YoLink adapter not yet connected (will keep retrying): ${error.message}`);
                }
            }

            // Initialize the Local adapter — this machine's own audio outputs as
            // annunciator services. No config gate and no connect failure to
            // handle: there is nothing to reach, so it always comes up. What it
            // exposes depends entirely on config.audio_devices, and a box with
            // none configured yields no node at all rather than a device whose
            // services cannot make a sound.
            //
            // Started AFTER Matter and YoLink so an annunciator can be grouped
            // with a siren that is already in the index, and after Notification
            // (initialized above) because the audio player it commands lives there.
            this.Local = new LocalAdapter(this, {
                onConnected: () => this.SyncService.syncAdapter(this.Local),
            });
            await this.Local.connectWithRetry();

            // Restore persisted user-override toggle holds now that the device
            // index is populated (the on/off cluster of each held service must be
            // resolvable). Runs before any client connects.
            await this.DeviceService.loadServiceSettings();

            // ⚠ BEFORE ANY CLIENT CONNECTS, and before the curve follower can
            // send anything. An interlock that is not loaded yet does not
            // refuse — it is simply absent — so the window between "commands
            // are possible" and "the rules are in memory" is a window in which
            // a lock is unguarded. Keep this ahead of everything that commands.
            await this.Interlocks.load();

            // Ranges and timed states, now that the index holds current values.
            await this.SyncService.startTimed();

            // Arm the curve follower now that both the device index and each
            // service's curve assignment are loaded — it re-asserts a service's
            // curve level as the clock crosses each curve row while it is on.
            this.CurveFollower = new CurveFollower(this);
            this.CurveFollower.load();

            // Initialize command router and register all domain handlers.
            // To add a new command domain, add a handler section in Commands.js
            // and register it in Commands.registerAll().
            this.Commands = new Commands(this);
            this.Commands.registerAll();

            // Reconcile handlers against the authz policy. Drift in either
            // direction fails silently at runtime — a command missing from the
            // policy is hidden from every role rather than erroring — so it is
            // surfaced here at boot instead of as a mysteriously absent feature.
            this.Commands.auditPolicy();

            const __dirname = path.dirname(fileURLToPath(import.meta.url));

            // Start the HTTP/WS server for the Progressive Web App
            this.Pwa = new PwaServer(this, {
                port:    this.config.pwaPort,
                pwaDir:  path.join(__dirname, '..', 'client', 'dist'),
                tls:     this.config.tls,
            });
            await this.Pwa.start();

            // Remote access through the relay (design/Remote_Access_Design.md).
            // After the PwaServer, whose handler and socket hub it shares; a
            // registered house reconnects here. Never fatal: the LAN address
            // is the fallback precisely when the relay cannot be reached.
            // ★ Only on the house's own servers — see remoteAccessOffered.
            // Everywhere else App.Remote stays null, and every reader of it
            // already treats null as "not running".
            if (remoteAccessOffered(this.config)) {
                this.Remote = new RemoteAccess(this);
                try {
                    await this.Remote.start();
                } catch (err) {
                    this.log('ERROR', 'RemoteAccess', `Could not start remote access: ${err.message}`);
                }
            }

            // Re-ping nodes marked offline so a device that comes back on its
            // own is restored without a restart — the only other restore path
            // is a full adapter sync, which runs on connect only.
            this.SyncService.startOfflineRecheck();

            // Start connectivity health monitoring (border router + network).
            this.Health = new HealthMonitor(this);
            this.Health.start();

            // Ask each protocol that can update firmware whether anything newer
            // exists for its devices. Slow (daily), central, and memory-only —
            // the System Monitor and the Home notice read App.Firmware.
            this.Firmware = new Firmware(this);
            this.Firmware.start();

            // Ask GitHub once a day whether a newer release of this server is
            // out, for System Maintenance and a notice to the admins.
            this.UpdateCheck = new UpdateCheck(this);
            this.UpdateCheck.start();

            // Bootable backups to an adopted removable disk. Nothing runs until
            // a disk is adopted; its history is read back from event_log.
            this.Backup = new Backup(this);
            await this.Backup.start();

            // The operating system's own updates. Off unless switched on;
            // picks up a run a restart interrupted (needrestart restarts us).
            // Started by the nightly upkeep below, never by a timer of its own.
            this.OsUpdates = new OsUpdates(this);
            await this.OsUpdates.start();

            // Installing the Thread border router when a person asks (the
            // Thread card). Picks up an install a restart interrupted.
            this.BorderRouterInstall = new BorderRouterInstall(this);
            await this.BorderRouterInstall.start();

            // Installing the latest release when a person asks (System
            // Maintenance). The run restarts this server, so this is where the
            // server that comes up next picks it back up and records how it
            // ended.
            this.ServerUpdate = new ServerUpdate(this);
            await this.ServerUpdate.start();

            // Start self-maintaining log retention (data-driven purge sweep).
            this.Maintenance = new Maintenance(this);
            this.Maintenance.start();

            // The nightly upkeep, in its one order: after each scheduled backup
            // (or at its own time with none), the database's check, then the
            // operating system's updates. See host/Upkeep.js.
            this.Upkeep = new Upkeep(this);
            this.Upkeep.start();

            // Start pull-only telemetry sampling (e.g. Matter Wi-Fi RSSI, which
            // the device never pushes — see TelemetryPoller).
            this.TelemetryPoller = new TelemetryPoller(this);
            this.TelemetryPoller.start();

            // Every answering battery, once a day — see TelemetryLog.
            this.TelemetryLog.start();

            // Watch for devices advertising themselves as commissionable and
            // surface them as "waiting to be added" (protocol-agnostic; the scan
            // itself lives in each adapter). No-op when no adapter can discover.
            this.Discovery = new Discovery(this);
            this.Discovery.start();

            // Names may be swept from here on. Every adapter has had its turn at
            // filling the device index, and a sweep is derived from that index —
            // running one earlier could only refuse to name whatever had not
            // arrived yet. AutoName has been collecting the requests meanwhile;
            // this runs the one pass they coalesce into.
            this.AutoName?.startSweeping();

            this.log('INFO', 'Server', 'Initialization complete');
            this.ServerEvents.started();

            // Last, so the file means everything above succeeded: the server
            // update judges a new version by it (host/ReadyFile.js).
            this.ReadyFile = new ReadyFile(this, this._readyFile);
            this.ReadyFile.start();

            return true;
        } catch (error) {
            this.log('ERROR', 'Server', 'Initialization failed', error);
            throw error;
        }
    }

    // ========================================================================
    // DATABASE
    // ========================================================================

    // Database adapter modules, keyed by config.db.type. All implement the same
    // public API, so the rest of the codebase is unaware which one is loaded.
    static _DB_ADAPTERS = {
        postgres:   './classes/storage/Postgresql.js',
        postgresql: './classes/storage/Postgresql.js',
        sqlite:     './classes/storage/SQLite.js',
        sqlite3:    './classes/storage/SQLite.js',
    };

    async initializeDatabase() {
        const db   = this.config.db;
        // Absent reads as SQLite: the database every install is given
        // (config.example.json), and the only one this release ships a schema for.
        const type = String(db.type || 'sqlite').toLowerCase();

        const adapterPath = AutoServer._DB_ADAPTERS[type];
        if (!adapterPath) {
            throw new Error(`Unknown db.type "${type}" — expected one of: ${Object.keys(AutoServer._DB_ADAPTERS).join(', ')}`);
        }

        const target = type.startsWith('sqlite')
            ? (db.path || './data/auto.db')
            : `${db.host}:${db.port}/${db.database}`;
        this.log('INFO', 'Database', `Connecting (${type}) to: ${target}`);

        try {
            const { Database } = await import(adapterPath);
            this.Database = new Database(this, db);
            await this.Database.connect();
            this.log('INFO', 'Database', 'Connected successfully');

            // Bring the schema up to date before anything else touches a table.
            // Fail-fast: a migration error aborts startup rather than serving a
            // half-migrated database.
            this.Migrator = new Migrator(this, this.Database, { appVersion: this.version });
            await this.Migrator.migrate();
            // DB-backed logging waits for this: on a fresh install system_log
            // doesn't exist until the baseline migration above has run.
            this.Database.schema_ready = true;
            this.log('INFO', 'Server', `${BRAND} server v${this.version} · schema v${this.Migrator.schemaVersionLabel}`);
        } catch (err) {
            this.log('ERROR', 'Database', 'Failed to connect', err);
            throw err;
        }
    }

    // ========================================================================
    // PROTOCOL ADAPTERS
    // ========================================================================

    /**
     * Every protocol adapter this server actually has, in one place.
     *
     * ★ DERIVED, NEVER A LIST AT THE CALL SITE. This is the same ruling
     * Firmware._sweep() already makes when it reaches for adapterFor(Node.protocol)
     * instead of naming protocols: a caller that hardcodes
     * `[this.App.Matter, this.App.YoLink]` keeps working after a third adapter
     * lands, it just silently stops covering it — no error, no failed test, the
     * feature is simply absent for that protocol. Two callers had exactly that
     * literal, and both already omitted `Local`.
     *
     * ⚠ Null entries filter out, so an adapter that is configured off (Matter
     * opted out, YoLink without credentials) is absent rather than a hole every
     * caller has to guard. Callers still decide what to skip beyond that —
     * `isConnected()` for work that needs a live link — because "present" and
     * "reachable" are different questions.
     *
     * Adapters with no notion of a given operation inherit ProtocolAdapter's
     * no-op default, which is why every caller can iterate all of them.
     *
     * @returns {ProtocolAdapter[]}
     */
    get Adapters() {
        return [this.Matter, this.YoLink, this.Local].filter(Boolean);
    }

    /**
     * Every adapter CLASS a settings page can switch on and off — the classes,
     * not the instances, because a protocol switched off has no instance to
     * ask. Each states its own rule (`isSwitchedOn`) and the config section
     * that holds it. `Local` is absent: there is nothing to switch.
     *
     * @returns {Array<typeof ProtocolAdapter>}
     */
    get SwitchableAdapters() {
        return [MatterAdapter, YoLinkAdapter];
    }

    /**
     * The adapter that speaks `protocol`, or null when this server has none.
     *
     * ★★ EVERY LOOKUP BY PROTOCOL NAME COMES HERE, never `this[protocol]`. The
     * name is usually parsed out of a cid, and a cid can arrive from a client,
     * so `App[name]` hands back whatever App property it names — `Database`,
     * `Session` — to a caller that goes on to invoke a method on it.
     *
     * @param {string} protocol
     * @returns {ProtocolAdapter|null}
     */
    adapterFor(protocol) {
        return this.Adapters.find(Adapter => Adapter.protocol === protocol) ?? null;
    }

    // ========================================================================
    // CLOCK-DRIVEN ENGINES
    // ========================================================================

    /**
     * The server's clock inputs changed — the home location (sunrise and
     * sunset), the holiday sets, or the special dates — so every engine that
     * worked out a future instant from them works it out again.
     *
     * ★ ONE LIST, AND EVERY INPUT RE-ARMS ALL OF IT. Each caller used to name
     * the engines it thought its input reached, and the lists drifted: saving
     * a special date re-armed the Do schedules but not the backup, whose "skip
     * holidays" counts it. Re-arming an engine an input cannot reach costs one
     * recompute; missing one leaves a schedule armed for the old day.
     */
    async rearmClockDriven() {
        await this.ScheduleDoEngine?.reloadAll();
        this.CurveFollower?.reloadAll();
        this.Backup?.rearm();
        this.Upkeep?.rearm();
        // An owed When waits for an Allow's next opening, which moves too —
        // and may be now.
        await this.Watch?.gateMayHaveOpened();
    }

    // ========================================================================
    // BROADCASTING
    // ========================================================================

    /**
     * Broadcast a domain event to every signed-in client.
     * Called by Commands.js so it never needs to know about the transport.
     * `audience.user_id` narrows it to one person's sockets — see SocketHub.
     */
    broadcastEvent(event, data = {}, audience = {}) {
        this.Pwa?.broadcastEvent(event, data, audience);
    }

    /** A session was revoked — stop broadcasting to its sockets. See SocketHub. */
    forgetSessions(match) {
        this.Pwa?.forgetSessions(match);
    }

    // ========================================================================
    // LOGGING
    // ========================================================================

    /**
     * Central log method. Delegates to the standalone Logger function.
     * All other classes import log() from Utils.js and call log(this.app, ...).
     * AutoServer itself is the app, so it calls this.log() for convenience.
     */
    log(level, category, message, data = null) {
        log(this, level, category, message, data);
    }

    // ========================================================================
    // PUBLIC URL
    // ========================================================================

    /**
     * Best-effort base URL for building the links that go into invite,
     * password-reset, and device-deep-link emails.
     *
     * Without remote access the "public" URL is simply this machine's LAN
     * address at the PWA port. We detect it at runtime rather
     * than asking the user to type (and maintain) it: that needs zero input and
     * stays correct even when DHCP reassigns the address. An explicit
     * config.invite.public_url (e.g. a real domain) still wins if one is set.
     * ⚠ With TLS on, set it: a trusted certificate names a HOST, so an
     * https:// link to the bare IP opens on a certificate warning.
     *
     * @returns {string} base URL with no trailing slash, or '' if undetectable
     */
    getPublicUrl() {
        const override = (this.config.invite?.public_url ?? '').trim();
        if (override) return override.replace(/\/+$/, '');

        // While remote access is switched on, links open from anywhere (§4.3 item 8).
        // Registered alone is not enough: a server kept registered while its relay
        // is gone would mail links to an address nothing answers.
        const remote = this.Remote?.servingUrl();
        if (remote) return remote;

        const ip = this._detectLanIp();
        const scheme = this.Pwa?.secure ? 'https' : 'http';
        return ip ? `${scheme}://${ip}:${this.config.pwaPort}` : '';
    }

    // First non-internal IPv4 address across all interfaces — the same address
    // the install script surfaces via `hostname -I`.
    _detectLanIp() {
        const ifaces = os.networkInterfaces();
        for (const name of Object.keys(ifaces)) {
            for (const info of ifaces[name] ?? []) {
                if (info.family === 'IPv4' && !info.internal) return info.address;
            }
        }
        return null;
    }

    // ========================================================================
    // SHUTDOWN
    // ========================================================================

    async shutdown() {
        if (this._shuttingDown) return;
        this._shuttingDown = true;

        this.log('INFO', 'Server', 'Shutting down...');
        // Early: a restart that runs out of time exits before the end of this.
        this.ServerEvents?.stopped();

        // First: from here on it is no longer a server that has started.
        this.ReadyFile?.stop();
        this.Health?.stop();
        await this.Remote?.stop();
        this.Maintenance?.stop();
        this.TelemetryPoller?.stop();
        this.TelemetryLog?.stop();
        this.Discovery?.stop();
        this.Firmware?.stop();
        this.UpdateCheck?.stop();
        this.Backup?.stop();
        this.Upkeep?.stop();
        this.ScheduleDoEngine?.shutdown();
        this.CurveFollower?.shutdown();
        this.Timer?.shutdown();
        this.SyncService?.stopVerification();
        this.SyncService?.stopOfflineRecheck();
        this.SyncService?.stopResync();

        releaseInstanceLock(this, this._pidFile);

        // Send any offline/online notice still inside its bundling window. The
        // node's status is already written, so a restarted server sees no
        // transition and would never mention the outage at all. Before the
        // channels go — this needs email, the inbox and connected clients.
        await this.Notification?.flushOfflineBundles();

        // The PWA server owns a heartbeat interval and a listening socket of its
        // own; without this its clients were left connected and the port held.
        if (this.Pwa)      await this.Pwa.stop();
        if (this.Matter)   await this.Matter.disconnect();
        if (this.YoLink)   await this.YoLink.disconnect();
        if (this.Local)    await this.Local.disconnect();

        // Flush any pending transition-coalescing bursts so an in-flight ramp's
        // settled value is written rather than lost with the process.
        this.EventLog?.flushAll();

        // Drain any setImmediate callbacks (e.g. deferred EventLog writes) that
        // were queued during disconnect before the database connection closes.
        await new Promise(resolve => setImmediate(resolve));

        this.log('INFO', 'Server', 'Shutdown complete');

        if (this.Database) await this.Database.close();
    }
}

// ============================================================================
// MAIN
// ============================================================================

const server = new AutoServer(fileConfig);

async function main() {
    try {
        await server.initialize();
    } catch (error) {
        console.error('FATAL: Initialization failed:', error);
        // ★ Restarting cannot resolve "another instance already holds the lock"
        // — the service is, in the only sense that matters, already running.
        // Under `Restart=always` a generic exit 1 looked like a crash and got
        // relaunched every 5s forever: 64 identical failures in a row, each
        // logging the same stack, burying the one line that explained it. The
        // unit pairs this code with RestartPreventExitStatus.
        process.exit(error?.code === 'ALREADY_RUNNING' ? EX_UNAVAILABLE : 1);
    }
}

process.on('SIGINT', async () => {
    console.error('INFO: [Server] Received SIGINT');
    try { await server.shutdown(); } catch (e) { console.error('ERROR: Shutdown error:', e); }
    process.exit(0);
});

process.on('SIGTERM', async () => {
    console.error('INFO: [Server] Received SIGTERM');
    try { await server.shutdown(); } catch (e) { console.error('ERROR: Shutdown error:', e); }
    process.exit(0);
});

const _CRASH_LINE = 'Uncaught exception — the server is exiting';

/**
 * Is this crash the same one the server died of just before — a crash loop?
 *
 * ★★ THE REPEAT GATE CANNOT SEE THIS, because it lives in memory and every
 * crash starts a fresh process. systemd restarts us, the same fault fires
 * again, and an outage that kept the network down for 20 hours announced
 * itself 723 times (pi3, 2026-11-16). system_log is the record that survives
 * the restart, so the question is asked of it: was the previous crash line the
 * same exception, within the server's repeat window of this one?
 *
 * ★ BETWEEN CONSECUTIVE CRASHES, not since the first announcement: a loop
 * stays quiet for as long as it keeps looping, and the first crash after a
 * quiet window is news again. A crash that takes longer than the window to
 * recur is announced each time — it cannot be told from one that recurs.
 *
 * Fails open (announces) on anything it cannot read.
 */
async function _isCrashLoop(App, error) {
    if (!App?.Database?.schema_ready) return false;
    const window_ms = (App.config?.notification_defaults?.repeat_suppress_seconds ?? 300) * 1000;
    if (window_ms <= 0) return false;
    // [0] is this crash, just written; [1] the one before it.
    const Rows = await App.Database.all(
        'SELECT timestamp, data FROM system_log WHERE function = ? AND message = ? ORDER BY timestamp DESC LIMIT 2',
        ['Server', _CRASH_LINE]);
    if (Rows.length < 2) return false;
    if (Date.parse(Rows[0].timestamp) - Date.parse(Rows[1].timestamp) > window_ms) return false;
    let previous;
    try { previous = JSON.parse(Rows[1].data)?.message; } catch { return false; }
    return previous !== undefined && previous === (error?.message ?? String(error));
}

process.on('uncaughtException', async (error) => {
    // Into system_log, stack and all, and WAITED for: shutdown closes the
    // database next, and the journal on a Raspberry Pi may not outlive a reboot.
    // log() prints it too. Before the schema is ready it reaches the console only.
    server.ServerEvents?.stopping({ reason: 'crash', message: error?.message ?? String(error) });
    try { await log(server, 'ERROR', 'Server', _CRASH_LINE, error); }
    catch { console.error('FATAL: Uncaught exception:', error); }
    // The one fault nothing else can cover: the server is about to go down
    // and no retry, debounce or health probe will bring it back. Raised
    // BEFORE shutdown so the notification stack is still alive to send it, and
    // best-effort so a failure here can't stop the exit.
    try {
        if (await _isCrashLoop(server, error)) {
            await log(server, 'WARN', 'Server', 'Same crash as the last one, inside the repeat window — not announced again');
        } else {
            await server?.Notification?.fireFault({
                category: 'Server',
                message:  `Fatal: ${error?.message ?? error}`,
            });
        }
    } catch (e) { console.error('ERROR: Fault alert failed:', e); }
    try { await server.shutdown(); } catch (e) { console.error('ERROR: Shutdown error:', e); }
    process.exit(1);
});

// Unhandled promise rejections are logged but do NOT take down the server.
// A home automation server needs to stay up — a stray rejection from a
// fire-and-forget protocol callback (e.g. a Matter peer torn down mid-op)
// shouldn't kill everything. Uncaught synchronous exceptions still exit.
//
// ★ Logged as ERROR, into system_log: the server carries on, so nothing else
// will ever point at it, and a rejection nobody handled is a bug by definition.
process.on('unhandledRejection', (reason) => {
    try { log(server, 'ERROR', 'Server', 'Unhandled rejection (server continues)', reason); }
    catch { console.error('ERROR: Unhandled rejection (server continues):', reason); }
});

main();