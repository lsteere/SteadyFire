// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// HEALTH MONITOR
// ============================================================================
// Periodically checks critical connectivity subsystems and raises system
// alerts (Notification.fireSystem) on confirmed up→down and down→up
// transitions. Mounted on App.Health.
//
// This is the SINGLE source of truth for subsystem health: the System Settings
// status strip reads getStatus() from here, so a dot on screen can never
// disagree with the alert that fired for the same subsystem.
//
// Subsystems, in SUBSYSTEMS order — grouped by who each serves (see the note
// on `group` in shared/Subsystems.js): the links to the devices, the ways to
// reach a person, storage, the protocols spoken over the links, then this
// machine's own figures:
//   network        — LAN reachability: three pings to the default gateway, and
//                    if none is answered, two witnesses that do not speak ICMP:
//                    packets received on the route's interface since the last
//                    probe, and the kernel's neighbour state for the gateway. Also reports
//                    which medium the default route runs over, and the RSSI
//                    when that is WiFi, as getStatus() `detail` — and, as a
//                    reason with its own notices, that route's interface
//                    losing IPv6 while a protocol needs it (_checkLanIpv6).
//   bluetooth      — THE HOST RADIO, and nothing else: is a controller present
//                    and powered? Whether a protocol can USE it (capability,
//                    adapter, unit) belongs to that protocol's row below.
//                    Splitting the two is why a healthy Pi no longer reports a
//                    Bluetooth fault for a Matter setup problem.
//                    ★ IT SITS BESIDE network, on the links row, because the
//                    two are routes to the devices and the eye groups adjacent
//                    icons whether or not anything meant it to — database
//                    between them once read as a member of a set it is not.
//   database       — SQL adapter connection.
//   matter, yolink — each protocol's own row, keyed by its adapter's
//                    CONFIG_SECTION and answered by the adapter (health): the
//                    link by default; for Matter also the network credentials
//                    it would hand a new device AND its own use of Bluetooth.
//                    not_configured when the adapter isn't running.
//   border_router  — the border router a protocol's mesh runs through;
//                    delegated to that adapter (borderRouterHealth), keeping
//                    the Thread-specific detail inside MatterAdapter.js.
//   local_audio    — the host's own speakers: is every configured audio output
//                    still reported by ALSA? not_configured when none are
//                    configured, which on most installs is the normal state.
//                    ★ It is here BECAUSE it is local. Every other output on the
//                    server is cloud- or radio-bound, so a cut fiber silences
//                    them all at once and this speaker is the only one left that
//                    can still say so — which makes it the one whose silence
//                    nobody would otherwise discover until the night it was
//                    needed.
//   tts            — the local speech service (piper-tts.service). Probed by its
//                    own /info endpoint, with the unit's LoadState consulted only
//                    to explain a silence. not_configured until somebody runs
//                    setup-tts.sh, which on a fresh install is the normal state.
//                    ★ It sits beside local_audio because the two are halves of
//                    one question a user actually asks — "will the server say
//                    this out loud?" — and either half missing answers no. They
//                    stay SEPARATE subsystems because the repairs are in
//                    different places: one is a cable, the other is an install.
//   email          — SMTP delivery. not_configured until credentials exist,
//                    which on a fresh install is the normal, correct state.
//   backup         — the bootable copy on an adopted disk (App.Backup.health).
//                    not_configured until a disk is adopted, and while no
//                    backup day is picked. Degraded and down are judged from
//                    past runs, not probed: see Backup.health.
//   os_updates     — the operating system's own updates (App.OsUpdates.health).
//                    not_configured while switched off or on a machine without
//                    apt. Judged from past runs, like backup.
//   memory / disk / temperature
//                  — this machine's own figures (HostResources.js), read once
//                    per check and judged against config.health limits. Each
//                    reading's verdict (`low` / `hot`) rides on its row's
//                    `detail` with the figures, so the System card shows what
//                    the notice was judged on. A reading must recover PAST its
//                    limit by RECOVERY_MARGIN to clear, so a CPU sitting at the
//                    limit does not announce "too hot / normal" every check.
//
// Only `alerting` subsystems announce transitions (via Notification
// .fireSubsystem, severity-gated). The rest are status-only: they surface in
// the UI strip but don't raise alerts.
//
// Debounce: a subsystem must fail `fail_threshold` consecutive checks before
// it's declared down, so a single blip doesn't alert. A recovery alert fires on
// the first good check after a down state. Inside the debounce window (failing
// but not yet down) the subsystem reads as `degraded`.
//
// Network-down note: when the network is down, email/push can't be delivered,
// but the network.unreachable alert is seeded with an AUDIO (TTS) action so the
// local speaker still announces it.
// ============================================================================

import { execFile }        from 'child_process';
import { promisify }       from 'util';
import { promises as fsp } from 'fs';
import { log }             from '../../../shared/Utils.js';
import { SITUATIONS }     from '../../../shared/Severity.js';
import { offeredSubsystems } from '../../../shared/Subsystems.js';
import { bleReadiness } from '../../../shared/CommissionReadiness.js';
import { readRadio, listAdapters, findAdapter } from '../host/Bluetooth.js';
import { hasIpv6Address } from '../host/Network.js';
import { reconcileBluetoothChoice } from '../host/BluetoothChoice.js';
import { Periodic }  from '../Periodic.js';
import { readHostResources } from '../host/HostResources.js';
import { isGatewayAddress, remoteAccessOffered } from '../Config.js';
import { HEALTH_TEMP_LIMIT_C_DEFAULT, HEALTH_MEMORY_LOW_PERCENT_DEFAULT,
         HEALTH_DISK_LOW_PERCENT_DEFAULT, LOG_EVENT, ORIGIN,
         formatDurationWords } from '../../../shared/Shared.js';

// Every probe here is bounded. `ping` self-limits, but `ip` and anything
// added later do not, and a probe that never returns holds a check pass open —
// which, with Periodic re-arming only after a pass returns, would stop health
// monitoring altogether rather than merely delaying it.
const _EXEC_TIMEOUT_MS = 15_000;
// ★ execFile, never exec: no shell. The ping target is a setting a person
// types (health.gateway), and through a shell `1.1.1.1; <anything>` ran as the
// service account on every poll.
const _execFile = promisify(execFile);
const execAsync = (file, args, options = {}) => _execFile(file, args, { timeout: _EXEC_TIMEOUT_MS, ...options });

// NetworkManager device states that _recoverWifi acts on. Everything between
// them (40–90) is a connection in progress.
const _NM_DISCONNECTED = 30;
const _NM_CONNECTED    = 100;

export class HealthMonitor {
    // Ordered registry — also the display order of the status strip.
    // alerting=true subsystems fire Notification.fireSubsystem on transitions.
    //
    // ★ How loudly a subsystem speaks is NOT declared here, and is not a
    // setting either. Each alerting subsystem has its own editable system alert
    // ("Matter Could Not Start", "Network Restored") carrying an on/off
    // switch, a channel list, targets, a sound and a priority. A subsystem you
    // do not want to hear about is one whose alert you turn off, in the place
    // that names it. A per-subsystem knob elsewhere could only contradict that.
    //
    // `alerting` stays in code because it is not a preference — it says whether
    // a transition can be announced AT ALL. bluetooth matters only while
    // commissioning, and a database outage cannot be reported by a notification
    // stack that reads its own rows out of that database. Neither has an alert
    // row, which is the same fact stated in the data.
    //
    // matter and yolink are `alerting` because this is the ONLY path that tells
    // anyone their link died. They used to be status-only while the retry loops
    // behind them raised an alert per failed attempt through the logger — the
    // debounced path muted and the raw one loud. One confirmed transition
    // replaces both.
    // ★ `group` IS WHICH LABELLED ROW THE ICON DRAWS ON, and it is declared here
    // for the same reason the order is: the Monitor renders what arrives. A
    // client-side list of "the protocol ones" would be a second copy of it,
    // free to put a newly added protocol on the wrong row with nothing to
    // notice; that is precisely the shape subsystemRoutes.js exists to prevent.
    // 'resources' is not an icon row — those are lines on the System card.
    static GROUPS = ['link', 'notify', 'storage', 'protocol', 'resources'];

    // The list itself lives in shared/Subsystems.js, because a routine's If can
    // test a subsystem and the editor offering that test is on the other side
    // of the wire. One list, read by both — as offeredSubsystems(), set in the
    // constructor, so a server that is not offered remote access neither
    // watches it, alerts on it, nor reports it.


    // Each check shells out and probes the network. See Periodic for why a
    // cadence read from config needs a floor rather than trust.
    static DEFAULT_POLL_SECONDS = 30;
    static MIN_POLL_SECONDS     = 5;

    // How far past its limit a strained reading must come back before it
    // clears — °C for a temperature, percentage points for memory and disk.
    static RECOVERY_MARGIN = 5;

    // How long a WiFi adapter sits disconnected, with a saved network in range,
    // before it is called stuck — and the spacing of each retry after that.
    static WIFI_STUCK_SECONDS = 300;

    constructor(app) {
        this.App = app;
        this._subsystems = offeredSubsystems(remoteAccessOffered(app.config));

        const cfg = app.config?.health ?? {};
        // A check shells out (getcap, grep) and probes the network, so the floor
        // is what stops a config value of 0 from turning it into a fork bomb —
        // see Periodic. The Periodic also guarantees one check never overlaps
        // the next, which a slow probe against a dead border router could do.
        this._Poll = new Periodic(app, {
            name:            'Health check',
            run:             () => this._check(),
            default_seconds: HealthMonitor.DEFAULT_POLL_SECONDS,
            min_seconds:     HealthMonitor.MIN_POLL_SECONDS,
        });
        this._Poll.setSeconds(cfg.poll_seconds);
        this._threshold = cfg.fail_threshold ?? 2;

        // Per-subsystem state: consecutive failures, current down flag, and
        // whether the subsystem is applicable (configured=false → not_configured).
        // down=false means "believed up"; we only alert on confirmed transitions.
        this._status = {};
        for (const { key } of this._subsystems) {
            this._status[key] = { failures: 0, down: false, configured: true, recovery_due: false };
        }

        // Per-subsystem reasons (gaps). Kept beside
        // the debounce state rather than inside it because a gap is not a
        // failure count — it is the answer to "why", and a subsystem can be
        // reachable and still have one.
        this._Gaps = {};

        // Per-subsystem cause, from a probe that can name one: { message,
        // detail }. `message` is one sentence for the "unreachable" notice
        // ({message} in its sentence, as Backup's), `detail` what the gap's
        // words need on the status strip. Optional for every probe.
        this._Causes = {};

        // Each protocol's own health, by CONFIG_SECTION — re-read once per
        // check cycle (see _check).
        this._Protocol_Health = new Map();

        // The route interface's received-packet counter at the end of the last
        // network probe: { iface, rx_packets }. Null until the first read. See
        // _rxSinceLastProbe.
        this._Rx_Last = null;

        // Medium + signal behind the default route, refreshed by the network
        // probe. Null until the first check completes.
        this._Network_Link = null;

        // Whether that interface has lost IPv6, debounced like a subsystem.
        // See _checkLanIpv6.
        this._Ipv6 = { failures: 0, lost: false };

        // This machine's figures, re-read once per check cycle (see _check);
        // the judged copy each resource subsystem reports as its `detail`; and
        // which readings are past their limit right now (see _strain).
        this._Host     = null;
        this._Readings = {};
        this._Strained = new Set();

        // WiFi adapters seen stuck, by device name: when it was first seen,
        // which fault it has ('disconnected' | 'deaf'), when a repair was last
        // tried, how many times, and whether permission was refused (said
        // once, not every retry). See _recoverWifi.
        this._Wifi = new Map();

        // Whether the network probe's last ping went to the default route's own
        // gateway rather than a health.gateway aimed elsewhere. Only then does
        // "network down" say anything about the link. See _isWifiDeaf.
        this._pinged_route_gateway = false;
    }

    start() {
        // Run one check immediately so the status strip reflects reality within
        // seconds of boot rather than showing every subsystem "up" until the
        // first interval elapses.
        this._Poll.start({ immediate: true });
        log(this.App, 'INFO', 'HealthMonitor',
            `Started — polling every ${this._Poll.seconds}s, fail threshold ${this._threshold}`);
    }

    stop() {
        this._Poll.stop();
    }

    // Re-read poll interval / fail threshold from config and re-arm the timer.
    // Called by App.Config after a live config.health edit so tuning applies
    // without a restart. Per-subsystem failure counters are preserved.
    reload() {
        this.stop();
        const cfg = this.App.config?.health ?? {};
        this._Poll.setSeconds(cfg.poll_seconds);
        this._threshold = cfg.fail_threshold ?? 2;
        this.start();
    }

    // ========================================================================
    // CHECK CYCLE
    // ========================================================================

    async _check() {
        // Point Matter at the chosen radio's CURRENT hci number before reading
        // anything about it: a dongle unplugged and plugged back comes back
        // under a new number, and this is the clock that notices. Same shape as
        // _recoverWifi — the monitor repairs what it can and reports the rest.
        await reconcileBluetoothChoice(this.App);

        // ONE read of each protocol's own health per cycle, shared by its own
        // row and the Bluetooth row. Both describe halves of the same failure —
        // can we reach a new device, and do we have a network to give it — so
        // reading them separately would let the two pips disagree about the same
        // instant. It also keeps each protocol's shell-outs (getcap, grep) to
        // one per cycle.
        this._Protocol_Health = await this._readProtocolHealth();

        // ONE read of this machine's figures per cycle, for the three resource
        // subsystems — and the System card, which shows the same read.
        this._Host = await readHostResources(this.App)
            .catch(err => {
                log(this.App, 'ERROR', 'HealthMonitor', 'Host resources unreadable', err);
                return null;
            });

        for (const { key, alerting } of this._subsystems) {
            await this._evaluate(key, await this._probe(key), alerting);
        }

        // After network, whose probe just named the interface to look at.
        await this._checkLanIpv6()
            .catch(err => log(this.App, 'ERROR', 'HealthMonitor', 'IPv6 check failed', err));

        // Not a subsystem, but the same kind of question on the same clock: is
        // anything on the server stuck? Synchronous — it never waits on the
        // notice it raises. See Routine.reportStuckRuns.
        this.App.Routine?.reportStuckRuns();

        // The same question about the host's own WiFi. See _recoverWifi.
        await this._recoverWifi()
            .catch(err => log(this.App, 'ERROR', 'HealthMonitor', 'WiFi recovery check failed', err));
    }

    /**
     * Get a WiFi adapter back on its network when NetworkManager will not. Two
     * faults, each with its own repair, on one clock.
     *
     * ★ DISCONNECTED — ONE FAILED HANDSHAKE STRANDS A HEADLESS BOX FOR GOOD. When a WPA
     * handshake fails mid-session — a router radio hiccup during a roam is
     * enough — wpa_supplicant guesses "pre-shared key may be incorrect", and
     * NetworkManager believes it: it stops retrying and asks a secret agent for
     * a new password. A headless machine has no agent, so two minutes later the
     * request fails with no-secrets, which blocks autoconnect until a person
     * steps in. On 2026-10-23 that held the dev Pi off its network for 7h 50m
     * with the correct password stored the whole time. Repaired by asking
     * NetworkManager to reconnect (Host.reconnectWifi). Counted only while:
     *   - disconnected — not unavailable, which is the radio switched off;
     *   - the device still autoconnects — `nmcli device disconnect` turns that
     *     off, and a person who disconnected it on purpose is not overruled;
     *   - a saved network for it is in range.
     *
     * ★ DEAF — CONNECTED, AND NOTHING COMES IN. On 2026-11-24 the dev Pi's
     * wlan0 stopped receiving at 02:16 and stayed that way for 6h50m while
     * NetworkManager, wpa_supplicant and the driver all went on calling it
     * connected — no disconnect and no error, so the case above never saw it.
     * A radio off/on cleared it at once. Repaired by taking the interface down
     * and up (Host.restartWifi), the same reset in the driver. Counted only
     * while _isWifiDeaf holds.
     *
     * NetworkManager reconnects by itself within seconds whenever it can, so
     * WIFI_STUCK_SECONDS straight of either is a fault, not a slow join. The
     * repair is retried at the same spacing while it lasts — a password that
     * really did change fails each time, harmlessly, until somebody enters the
     * new one. An adapter can pass from one fault to the other mid-outage (a
     * restart that cannot rejoin leaves it disconnected); the clock keeps
     * running and the next try uses the repair for the fault it has now.
     */
    async _recoverWifi() {
        const Adapters = await this.App.Host?.readWifi();
        if (!Adapters) return;

        const now = Date.now();
        const seen = new Set();
        for (const { device, state, autoconnect, available } of Adapters) {
            seen.add(device);
            const Stuck_ = this._Wifi.get(device);

            // Mid-connection (including the one we asked for), or passing through
            // failed on its way back to disconnected — keep the clock.
            if (state > _NM_DISCONNECTED && state !== _NM_CONNECTED) continue;

            const fault = this._wifiFault(device, state, autoconnect, available);
            if (!fault) {
                if (state === _NM_CONNECTED && Stuck_?.tries) this._recordWifiReconnect(device, Stuck_, now);
                this._Wifi.delete(device);
                continue;
            }
            if (!Stuck_) {
                this._Wifi.set(device, { since: now, fault, tried_at: null, tries: 0, denied: false });
                continue;
            }
            if (now - (Stuck_.tried_at ?? Stuck_.since) < HealthMonitor.WIFI_STUCK_SECONDS * 1000) continue;

            Stuck_.fault    = fault;
            Stuck_.tried_at = now;
            Stuck_.tries++;
            await this._repairWifi(device, Stuck_, now);
        }
        for (const device of this._Wifi.keys()) {
            if (!seen.has(device)) this._Wifi.delete(device);
        }
    }

    // What is wrong with this adapter that _recoverWifi should repair, or null
    // when nothing is — or when what is wrong is somebody's choice.
    _wifiFault(device, state, autoconnect, available) {
        if (state === _NM_CONNECTED) return this._isWifiDeaf(device) ? 'deaf' : null;
        if (state === _NM_DISCONNECTED && autoconnect && available) return 'disconnected';
        return null;
    }

    /**
     * NetworkManager says this adapter is connected, and the network is gone
     * anyway. Every part must hold:
     *   - the network subsystem is CONFIRMED down — the debounced verdict, with
     *     its witnesses, never one failed ping. A false "down" would make the
     *     restart a real outage;
     *   - the default route runs over this adapter — a dead wired link is not
     *     this adapter's fault;
     *   - the ping went to that route's own gateway. With health.gateway aimed
     *     past the router, "down" can mean the internet is out while the LAN is
     *     fine, and restarting the WiFi would cut the server's local control
     *     every five minutes for nothing.
     */
    _isWifiDeaf(device) {
        const Network_ = this._status.network;
        return Network_.configured && Network_.down
            && this._Network_Link?.link === 'wifi' && this._Network_Link.iface === device
            && this._pinged_route_gateway;
    }

    // One repair try, chosen by the fault the adapter has now.
    async _repairWifi(device, Stuck_, now) {
        const deaf      = Stuck_.fault === 'deaf';
        const stuck_for = formatDurationWords((now - Stuck_.since) / 1000);
        try {
            if (deaf) await this.App.Host.restartWifi(device);
            else      await this.App.Host.reconnectWifi(device);
            // Said once per outage; a password that really changed would
            // otherwise repeat it every five minutes for as long as it lasts.
            log(this.App, Stuck_.tries === 1 ? 'WARN' : 'DEBUG', 'HealthMonitor', deaf
                ? `WiFi ${device} connected but unable to reach the network for ${stuck_for} — restarted it (try ${Stuck_.tries})`
                : `WiFi ${device} disconnected for ${stuck_for} with a saved network in range — asked NetworkManager to reconnect (try ${Stuck_.tries})`);
        } catch (err) {
            if (err.code !== 'PERMISSION_DENIED') {
                log(this.App, 'WARN', 'HealthMonitor', `WiFi ${device} ${deaf ? 'restart' : 'reconnect request'} failed`, err);
            } else if (!Stuck_.denied) {
                Stuck_.denied = true;
                log(this.App, 'ERROR', 'HealthMonitor', deaf
                    ? `WiFi ${device} is connected but cannot reach the network, and sudo will not let this server restart it — re-run the installer to update the sudoers rule`
                    : `WiFi ${device} is stuck disconnected, but sudo will not let this server reconnect it — re-run the installer to update the sudoers rule`);
            }
        }
    }

    /**
     * Has the interface the LAN runs over lost IPv6 altogether?
     *
     * ★★ THE NETWORK CAN BE UP AND MATTER STILL CUT OFF. The network probe
     * answers over IPv4, so after a Wi-Fi drop that left the interface with no
     * IPv6 (ensure_lan_ipv6 in deploy/_lib.sh has the mechanism) it reported
     * "recovered" while every Wi-Fi Matter device stayed unreachable — nearly
     * seven hours on 2026-11-12, with one offline device as the only clue,
     * naming the device rather than the cause.
     *
     * A REASON on the network row (`no_ipv6`), not a network outage: the
     * gateway, email and the cloud protocols all still work, and calling that
     * "down" would sound the network alarm over something it does not mean.
     * Its own notices instead, debounced on the same threshold, once per loss
     * and once per return.
     *
     * Asked only while a protocol here needs it (needs_lan_ipv6) and while
     * there is a default route to name the interface; with neither there is no
     * answer, so the state is held rather than cleared — a loss that outlives a
     * network outage is still announced as restored when it ends.
     */
    async _checkLanIpv6() {
        const iface  = this._Network_Link?.iface ?? null;
        const needed = this.App.Adapters?.some(Adapter => Adapter.needs_lan_ipv6) ?? false;
        const has    = needed && iface ? await hasIpv6Address(iface) : null;
        const State_ = this._Ipv6;

        if (has === false) {
            this._Gaps.network = ['no_ipv6'];
            State_.failures += 1;
            if (!State_.lost && State_.failures >= this._threshold) {
                State_.lost = true;
                await this._fireLanIpv6(iface, true);
            }
            return;
        }

        delete this._Gaps.network;
        State_.failures = 0;
        if (has === true && State_.lost) {
            State_.lost = false;
            await this._fireLanIpv6(iface, false);
        }
    }

    async _fireLanIpv6(iface, lost) {
        log(this.App, 'WARN', 'HealthMonitor',
            lost ? `${iface} has no IPv6 address — devices reached over the LAN by IPv6 cannot be reached`
                 : `${iface} has IPv6 again`);
        try {
            await this.App.Notification?.fireSystem(lost ? 'network.ipv6_lost' : 'network.ipv6_restored');
        } catch (err) {
            log(this.App, 'ERROR', 'HealthMonitor', `Failed to announce IPv6 ${lost ? 'lost' : 'restored'}`, err);
        }
    }

    _recordWifiReconnect(device, Stuck_, now) {
        const stuck_seconds = Math.round((now - Stuck_.since) / 1000);
        log(this.App, 'INFO', 'HealthMonitor',
            `WiFi ${device} back on the network after ${formatDurationWords(stuck_seconds)} ${Stuck_.fault} (${Stuck_.tries} ${Stuck_.tries === 1 ? 'try' : 'tries'})`);
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.WIFI_RECONNECT,
            source:       'system',
            target_cid:   null,
            new_value:    'connected',
            initiated_by: ORIGIN.TIMER,
            metadata:     { device, fault: Stuck_.fault, stuck_seconds, tries: Stuck_.tries },
        });
    }

    /**
     * Every running protocol's own health (ProtocolAdapter.health), by the
     * CONFIG_SECTION its subsystem row is keyed on. A protocol with no section
     * (Local) has no row of its own — its speakers are `local_audio`.
     *
     * ⚠ SAY WHY IT FAILED. A read that throws is logged and reads "cannot
     * tell": a probe that cannot run is news, and degrading in silence is what
     * once hid a TypeError for every cycle of its life.
     *
     * @returns {Promise<Map<string, {reachable: boolean|null, gaps: string[], ble_in_use: boolean}>>}
     */
    async _readProtocolHealth() {
        const Health_ = new Map();
        for (const Adapter of this.App.Adapters ?? []) {
            const section = Adapter.constructor.CONFIG_SECTION;
            if (!section) continue;
            Health_.set(section, await Adapter.health().catch(err => {
                log(this.App, 'ERROR', 'HealthMonitor', `${Adapter.protocol} health unreadable`, err);
                return { reachable: null, gaps: [], ble_in_use: false };
            }));
        }
        return Health_;
    }

    // The border router a protocol's mesh runs through — the first protocol
    // that has one (ProtocolAdapter.borderRouterHealth), or null.
    async _borderRouterHealth() {
        for (const Adapter of this.App.Adapters ?? []) {
            const Health_ = await Adapter.borderRouterHealth();
            if (Health_) return Health_;
        }
        return null;
    }

    // Reachability probe for one subsystem.
    // Returns true = up, false = down, null = not applicable / indeterminate.
    async _probe(key) {
        switch (key) {
            case 'border_router': {
                // Degraded rides on gaps, like Backup below.
                const Health_ = (await this._borderRouterHealth()) ?? { reachable: null, gaps: [] };
                this._Gaps.border_router   = Health_.gaps;
                this._Causes.border_router = { message: Health_.message ?? null, detail: Health_.detail ?? null,
                                               hold_recovery: Health_.hold_recovery === true };
                return Health_.reachable;
            }
            case 'bluetooth':
                return await this._isBluetoothReady();
            case 'remote_access': {
                // App.Remote reads its own state; nothing is dialled here.
                // Off or switched off is not_configured; degraded rides on gaps
                // (no CAA record, a certificate not renewing, a rename waiting).
                const { reachable, gaps } = this.App.Remote?.health() ?? { reachable: null, gaps: [] };
                this._Gaps.remote_access = gaps;
                return reachable;
            }
            case 'email':
                return this._isEmailReady();
            case 'network':
                return await this._isNetworkReachable();
            case 'database':
                // Connected is the answer; a problem the nightly check found
                // (Maintenance.nightly) rides on gaps, so it reads degraded.
                this._Gaps.database = this.App.Maintenance?.databaseGaps() ?? [];
                return this.App.Database ? this.App.Database.isConnected() : null;
            case 'local_audio':
                return this._areSpeakersPresent();
            case 'tts':
                return await this._isSpeechReady();
            case 'memory':
                return this._judgeShare('memory', this._Host?.memory,
                    this._limit('memory_low_percent', HEALTH_MEMORY_LOW_PERCENT_DEFAULT));
            case 'disk':
                return this._judgeShare('disk', this._Host?.disk,
                    this._limit('disk_low_percent', HEALTH_DISK_LOW_PERCENT_DEFAULT));
            case 'temperature':
                return this._judgeTemperatures();
            case 'backup': {
                // App.Backup judges its own health from runs it already has in
                // memory; nothing is spawned here. Degraded rides on gaps, like
                // Matter without credentials.
                const { reachable, gaps } = this.App.Backup?.health() ?? { reachable: null, gaps: [] };
                this._Gaps.backup = gaps;
                return reachable;
            }
            case 'os_updates': {
                const { reachable, gaps } = this.App.OsUpdates?.health() ?? { reachable: null, gaps: [] };
                this._Gaps.os_updates = gaps;
                return reachable;
            }
            default: {
                // A protocol's own row, keyed by its CONFIG_SECTION, from this
                // cycle's read. No adapter running — switched off, or refused at
                // start — has nothing to report: not_configured. Degraded rides
                // on gaps (Matter without credentials).
                const Health_ = this._Protocol_Health.get(key);
                this._Gaps[key] = Health_?.gaps ?? [];
                return Health_ ? Health_.reachable : null;
            }
        }
    }

    /**
     * Is every configured audio output still there?
     *
     * ⚠ THE PROBE IS ALSO THE REFRESH, and that is deliberate: the adapter
     * caches its answer for the hot path, and a second independent read here
     * would be two probes a few lines apart that can disagree — showing as a
     * green pip beside a service card marked unavailable. One read, both
     * surfaces.
     *
     * ★ AGGREGATE, BECAUSE A SUBSYSTEM IS PER-HOST. With three speakers this pip
     * can only ever say "one of these is missing"; WHICH one is the service
     * card's job. That is why per-endpoint availability exists alongside this
     * and not instead of it.
     *
     * Everything it knows about audio it asks the Local adapter — which outputs
     * exist and what "present" means are that adapter's business, and a copy of
     * either here is a copy that drifts.
     *
     * @returns {Promise<boolean|null>} null = no outputs configured
     */
    async _areSpeakersPresent() {
        if (!this.App.Local) return null;
        return await this.App.Local.outputsPresent()
            .catch(err => {
                log(this.App, 'ERROR', 'HealthMonitor', 'Audio output probe failed', err);
                return null;
            });
    }

    // A config.health limit, or its default when absent or nonsense.
    _limit(name, fallback) {
        const n = Number(this.App.config?.health?.[name]);
        return Number.isFinite(n) && n > 0 ? n : fallback;
    }

    // Is `key` past its limit? It becomes so the moment it crosses, and stops
    // only once it is back by RECOVERY_MARGIN — in between it stays as it was.
    _strain(key, over, clear) {
        if (over) this._Strained.add(key);
        else if (clear) this._Strained.delete(key);
        return this._Strained.has(key);
    }

    /**
     * Is enough of this share — RAM or disk — still available? Records the
     * figures, with the verdict as `low`, for the System card.
     *
     * @returns {boolean|null} null = could not be read (not_configured)
     */
    _judgeShare(key, Figures, limit_percent) {
        if (!Figures) { delete this._Readings[key]; return null; }
        const percent = 100 * Figures.available / ((Figures.used + Figures.available) || 1);
        const low = this._strain(key, percent < limit_percent,
                                 percent >= limit_percent + HealthMonitor.RECOVERY_MARGIN);
        this._Readings[key] = { ...Figures, low };
        return !low;
    }

    /**
     * Is every temperature sensor under its limit — its own stated limit when
     * it has one, else the server's? Each sensor carries its verdict as `hot`,
     * so the card names WHICH part is hot. The fans ride along: a hot CPU with
     * a stopped fan is the reading worth seeing, but a stopped fan alone is
     * normal on a cool machine, so they are never judged.
     *
     * @returns {boolean|null} null = no sensor on this machine (not_configured)
     */
    _judgeTemperatures() {
        const Sensors = this._Host?.temperatures ?? [];
        if (Sensors.length === 0) { delete this._Readings.temperature; return null; }
        const fallback = this._limit('temp_limit_c', HEALTH_TEMP_LIMIT_C_DEFAULT);
        const Judged = Sensors.map(S => {
            const limit_c = S.max_c ?? fallback;
            const hot = this._strain(`temperature.${S.key}`, S.celsius >= limit_c,
                                     S.celsius <= limit_c - HealthMonitor.RECOVERY_MARGIN);
            return { ...S, limit_c, hot };
        });
        this._Readings.temperature = { sensors: Judged, fans: this._Host.fans ?? [] };
        return !Judged.some(S => S.hot);
    }

    // Apply debounce + fire transition alerts for one subsystem.
    // reachable: true | false | null/undefined (indeterminate → not_configured).
    async _evaluate(name, reachable, alerting) {
        const s = this._status[name];

        // Not applicable / indeterminate → not_configured. Clear counters so a
        // later transition to a real state starts clean.
        if (reachable === null || reachable === undefined) {
            s.configured = false;
            s.failures   = 0;
            s.down       = false;
            s.recovery_due = false;
            return;
        }
        s.configured = true;

        if (reachable) {
            if (s.down) {
                s.down = false;
                s.recovery_due = true;
            }
            s.failures = 0;
            // Up, but its probe says "restored" is not true yet: announced on
            // the first pass that no longer holds it.
            if (s.recovery_due && !this._Causes[name]?.hold_recovery) {
                s.recovery_due = false;
                if (alerting) await this._fire(name, 'recovered');
            }
            return;
        }

        // Unreachable
        s.failures += 1;
        if (!s.down && s.failures >= this._threshold) {
            s.down = true;
            // Down again before its recovery was announced: already told.
            const told = s.recovery_due;
            s.recovery_due = false;
            if (alerting && !told) await this._fire(name, 'offline');
        }
    }

    // ========================================================================
    // STATUS SURFACE (read by SYSTEM_STATUS → System Settings strip)
    // ========================================================================

    // Ordered subsystem states for the UI. Derives a display state from the
    // debounce fields: not_configured > down > degraded (in the debounce
    // window) > up.
    //
    // `detail` is optional per-subsystem identity the UI needs to draw the
    // subsystem honestly — today only network carries it (which medium, and the
    // RSSI on WiFi). It is deliberately NOT folded into `state`: the pip means
    // reachability for every subsystem alike, so a weak-but-working link stays
    // `up` and its strength is carried by the icon instead.
    // `state` stays the subsystem's own liveness word (up / degraded / down /
    // not_configured) because that is genuinely what a pip reports — it is NOT a
    // severity, which is why the old code could never rank it against a device.
    // Alongside it now travel the two facts the severity matrix needs, so the
    // client can resolve this subsystem onto the same 0-3 scale as everything
    // else and roll it into the home badge.
    //
    // `detail` is optional per-subsystem identity the UI needs to draw the
    // subsystem honestly — today only network carries it.
    getStatus() {
        return this._subsystems.map(({ key, group }) => {
            const s = this._status[key];
            let state;
            let situation = null;
            if (!s.configured)       { state = 'not_configured'; situation = SITUATIONS.SUBSYSTEM_NOT_CONFIGURED; }
            else if (s.down)         { state = 'down';           situation = SITUATIONS.SUBSYSTEM_DOWN; }
            else if (s.failures > 0) { state = 'degraded';       situation = SITUATIONS.SUBSYSTEM_DEGRADED; }
            else                     { state = 'up'; }

            // ★ A subsystem can be REACHABLE and still unable to do its job —
            // Matter with a live link but no network credentials commissions
            // nothing. That is not an outage (nothing may alert, and every
            // existing device still works) but it is emphatically not `up`
            // either, and reporting it as `up` is exactly the green tick this
            // whole change exists to remove.
            const Gaps = this._Gaps[key] ?? [];
            if (state === 'up' && Gaps.length > 0) {
                state     = 'degraded';
                situation = SITUATIONS.SUBSYSTEM_DEGRADED;
            }

            const Row = { key, group, state, situations: situation ? [situation] : [] };
            if (key === 'network' && this._Network_Link) Row.detail = this._Network_Link;
            // Reasons ride on `detail` alongside network's medium/RSSI — the
            // same channel, meaning "what this subsystem needs the UI to know".
            if (Gaps.length > 0) Row.detail = { ...(Row.detail ?? {}), gaps: Gaps, ...(this._Causes[key]?.detail ?? {}) };
            // A resource's figures and verdicts — what the System card draws.
            if (this._Readings[key]) Row.detail = { ...(Row.detail ?? {}), ...this._Readings[key] };
            return Row;
        });
    }

    // Announce a confirmed transition, at the severity this subsystem being
    // down carries. Routed through fireSubsystem rather than fireSystem so a
    // subsystem outage is gated by its severity level exactly like a device
    // going offline — before this, subsystem alerts were the one path that fired
    // every configured channel regardless of how bad the outage was.
    async _fire(name, phase) {
        // The cause as it reads at the moment the outage is confirmed.
        const message = phase === 'offline' ? (this._Causes[name]?.message ?? null) : null;
        log(this.App, 'WARN', 'HealthMonitor', `Health transition → ${name} ${phase}${message ? `: ${message}` : ''}`);
        this.App.ServerEvents?.subsystem(name, phase, message);
        try {
            // How loudly a subsystem speaks is the alert's own business, inside
            // fireSubsystem — it is a user setting now, not a constant here.
            await this.App.Notification?.fireSubsystem(name, phase, { message });
        } catch (err) {
            log(this.App, 'ERROR', 'HealthMonitor', `Failed to fire ${name} ${phase}`, err);
        }
    }

    // ========================================================================
    // PROBES
    // ========================================================================

    /**
     * What the network check pings: the configured gateway, else the one the
     * default route names — and only ever an IP address. A configured value
     * that is not one (config.json edited by hand; Config.write refuses it) is
     * ignored, said once per value rather than on every poll.
     *
     * @param {string|null} route_gateway
     * @returns {string|null}
     */
    _pingTarget(route_gateway) {
        const configured = this.App.config?.health?.gateway ?? null;
        if (configured != null && !isGatewayAddress(configured) && configured !== this._Ignored_Gateway) {
            this._Ignored_Gateway = configured;
            log(this.App, 'WARN', 'HealthMonitor',
                `health.gateway "${configured}" is not an IP address — pinging the route's gateway instead`);
        }
        if (isGatewayAddress(configured))    return configured;
        if (isGatewayAddress(route_gateway)) return route_gateway;
        return null;
    }

    /**
     * True if the default gateway is reachable; false if there is no route or
     * nothing answers; null if the probe could not be run at all.
     *
     * ⚠ THIS USED TO WAKE THE SERVER OVER ONE LOST PACKET. It sent a single ICMP
     * echo and treated ANY failure as "the network is down", so two dropped
     * packets 30s apart were the entire evidence for an outage that sounds the
     * annunciator and emails everyone. On 2026-09-07 it fired four times in one
     * morning while Matter reports were arriving over the LAN and email was
     * being delivered to the internet DURING the declared outage. Three things
     * were wrong, and each is answered below:
     *
     *   1. ONE PACKET. Now three, ~0.3s apart — ping exits 0 if ANY of them is
     *      answered.
     *   2. ONE PROTOCOL. ICMP echo is the most-dropped thing on a LAN and it was
     *      the only question asked. Two more witnesses answer now, and neither
     *      speaks ICMP — see _rxSinceLastProbe and _isGatewayConfirmed.
     *   3. THE REASON WAS THROWN AWAY. A bare catch could not tell "the gateway
     *      did not reply" from "ping could not be launched", so a fork failure
     *      under memory pressure read as an outage, and the only line in the log
     *      was the transition itself. Every branch now says which one it was.
     *
     * ⚠ IT FIRED AGAIN 15 MINUTES AFTER THAT FIX SHIPPED, and the reason is the
     * one worth remembering. The first diagnosis blamed the gateway for
     * de-prioritising echoes addressed to itself. That was WRONG: the same
     * probe by hand answers 3/3 in 1-2ms. The loss is on OUR side of the link
     * and it arrives in BURSTS — 5 of 6 failed polls fell inside one 3-minute
     * window, on a NIC doing power management.
     *
     * ★★ AND A BURST DEFEATS BOTH ICMP AND THE NEIGHBOUR TABLE AT ONCE, because
     * both have to get a packet OUT to answer. Adding a second witness that
     * shares the first one's failure mode is asking the same question twice, not
     * asking two questions. That is why the witness added third is the only kind
     * that could have helped: evidence already in hand, needing no packet.
     * Do not add a fourth that has to transmit — it will fail in the same burst.
     *
     * ★ NONE OF THIS IS A PROPERTY OF ONE HOUSE. Any host can be behind a link
     * that drops in bursts — wifi power management, a saturated uplink, a
     * contended virtual switch — so the answer is a probe that survives bursts
     * anywhere, not a NIC setting tuned on one machine.
     *
     * @returns {Promise<boolean|null>} null = probe could not run (unknown)
     */
    async _isNetworkReachable() {
        const Route = await this._readDefaultRoute();

        // Record what the route actually runs over, so the status surface can
        // name and draw the medium it measured instead of implying a link type
        // nobody verified. Refreshed every cycle: a host that fails over from
        // wired to WiFi re-reports on the next poll.
        this._Network_Link = await this._readLink(Route.iface);

        // A configured gateway overrides the discovered one as the ping target,
        // but the route is still read above — that's where the interface, and
        // therefore the medium, comes from.
        const gateway = this._pingTarget(Route.gateway);
        this._pinged_route_gateway = gateway !== null && gateway === Route.gateway;
        if (!gateway) {
            // Says so out loud: a route that vanishes for one cycle during a
            // lease renewal is indistinguishable, in the old log, from a gateway
            // that stopped answering. Now they read differently.
            log(this.App, 'WARN', 'HealthMonitor', 'No default route — network unreachable');
            return false;
        }

        const Ping = await execAsync('ping', ['-c', '3', '-i', '0.3', '-W', '2', gateway])
            .then(()   => ({ replied: true }))
            .catch(err => ({ replied: false, err }));

        // Read every cycle, AFTER the ping, so the next probe's baseline is
        // fresh and a reply to this one is never counted as the next one's
        // evidence.
        const rx_gained = await this._rxSinceLastProbe(Route.iface);

        if (Ping.replied) return true;

        // Exit 1 is the only code that means "ran fine, nothing answered".
        // Anything else — no exit code at all, ENOENT, EAGAIN under fork
        // pressure — means the probe never ran, which is NOT evidence of an
        // outage. Same ruling _check makes for unreadable commission facts:
        // degrading to unknown is right, degrading in silence is what made it
        // undebuggable. null → _evaluate reads it as indeterminate.
        if (Ping.err?.code !== 1) {
            log(this.App, 'ERROR', 'HealthMonitor',
                `Network probe could not run — reporting unknown, not down`, Ping.err);
            return null;
        }

        // WITNESS ONE: packets that already arrived on this interface. Asked
        // first because it is the only one that does not depend on a packet of
        // ours getting OUT during the probe — see _rxSinceLastProbe.
        if (rx_gained > 0) {
            log(this.App, 'INFO', 'HealthMonitor',
                `Gateway ${gateway} ignored 3 pings but ${Route.iface} received ${rx_gained} packets since the last check — network up`);
            return true;
        }

        // WITNESS TWO: the kernel's neighbour table.
        if (await this._isGatewayConfirmed(gateway)) {
            log(this.App, 'INFO', 'HealthMonitor',
                `Gateway ${gateway} ignored 3 pings but the kernel reports it reachable — network up`);
            return true;
        }

        log(this.App, 'WARN', 'HealthMonitor', `Gateway ${gateway} did not answer 3 pings`
            + (rx_gained === null ? '' : ` and ${Route.iface} received ${rx_gained} packets since the last check`));
        return false;
    }

    /**
     * Packets the route's interface received since the last probe, read from
     * the kernel's own counter (/sys/class/net/<iface>/statistics/rx_packets);
     * null when there is no earlier reading on this interface, or the counter
     * cannot be read. Updates the baseline every call.
     *
     * ★ THE WITNESS THAT DOES NOT HAVE TO TRANSMIT. The ping and the neighbour
     * entry both need a packet of ours to get OUT, so a link that drops in
     * BURSTS — wifi power management, a congested uplink, a busy virtual switch
     * — fails them together. A healthy LAN delivers broadcast and multicast
     * (ARP, mDNS, the router's IGMP queries and RAs) every minute without being
     * asked, so a counter that moved is evidence already in hand.
     *
     * ★★ IT MEASURES THE INTERFACE IN QUESTION, AND NOTHING ELSE. Its
     * predecessor counted DEVICE REPORTS from any protocol, assuming they all
     * crossed the LAN. On 2026-12-12 the dev box's wlan0 went deaf for 14 hours
     * while Thread devices kept reporting through this host's own border radio
     * (wpan0), and every poll read those reports as "network up" — so the deaf
     * WiFi restart (_isWifiDeaf) never ran. Any protocol with its own radio on
     * the host (Thread, Bluetooth, a Zigbee stick) has the same blind spot.
     *
     * ★ IT CAN ONLY EVER VETO: read after ping has already failed, and a counter
     * that did not move falls through to the neighbour witness, then to ping's
     * verdict. The counter is below the firewall, so frames UFW drops count.
     *
     * @param {string|null} iface
     * @returns {Promise<number|null>}
     */
    async _rxSinceLastProbe(iface) {
        const Last = this._Rx_Last;
        this._Rx_Last = null;
        if (!iface) return null;

        let rx_packets;
        try {
            rx_packets = Number((await fsp.readFile(`/sys/class/net/${iface}/statistics/rx_packets`, 'utf8')).trim());
        } catch {
            return null;    // no sysfs, or the interface vanished — no opinion
        }
        if (!Number.isFinite(rx_packets)) return null;

        this._Rx_Last = { iface, rx_packets };
        // A different interface, or a counter that went backwards (the
        // interface was recreated), is a new baseline rather than evidence.
        if (Last?.iface !== iface || rx_packets < Last.rx_packets) return null;
        return rx_packets - Last.rx_packets;
    }

    /**
     * Does the kernel independently believe the gateway is on the LAN?
     *
     * A SECOND WITNESS, deliberately one that does not speak ICMP: the neighbour
     * entry is confirmed by ARP and by ordinary traffic already flowing through
     * the gateway, neither of which a router rate-limits the way it rate-limits
     * echoes addressed to itself. It costs no packets — the kernel has already
     * done the work — and it needs no configured host to aim at, which is why it
     * beats naming a second ping target that every house would have to get right.
     *
     * ★ IT CAN ONLY EVER VETO. It is asked only after ping has already failed,
     * and only REACHABLE — the kernel's word for "confirmed within the last
     * ~30s" — overturns that. STALE and the rest mean "nobody has checked
     * lately", which is not evidence either way, so ping's verdict stands. A
     * witness that could also CREATE an outage would be a second way to be
     * wrong; this one can only correct the first.
     *
     * ★ It is STRONGEST EXACTLY WHEN NEEDED: the failed ping itself drives a
     * stale neighbour into DELAY → PROBE, an actual ARP request. A gateway that
     * is alive but silent on ICMP answers that and lands freshly REACHABLE.
     *
     * ⚠ THE COST: a real outage can be vetoed ONCE, because confirmation lingers
     * up to ~45s after the gateway dies — so a genuine outage is declared one
     * poll later than it used to be. It is very unlikely to be vetoed twice:
     * with nothing getting through, the entry leaves REACHABLE before the next
     * poll. That trade is deliberate — one poll of delay on a real outage buys
     * silence on the false ones, which is the failure that actually happened.
     *
     * @param {string} gateway
     * @returns {Promise<boolean>} true only on a positive kernel confirmation
     */
    async _isGatewayConfirmed(gateway) {
        try {
            const { stdout } = await execAsync('ip', ['neigh', 'show', gateway]);
            return /\bREACHABLE\b/.test(stdout);
        } catch {
            return false;   // no entry, or ip unavailable — no opinion, not a veto
        }
    }

    // Gateway + the interface carrying it, from one `ip route` call. Reading
    // both together means the medium is decided by the route in use rather than
    // by guessing at interface names.
    async _readDefaultRoute() {
        try {
            const { stdout } = await execAsync('ip', ['route', 'show', 'default']);
            return {
                gateway: stdout.match(/default via (\S+)/)?.[1] ?? null,
                iface:   stdout.match(/\bdev (\S+)/)?.[1]       ?? null,
            };
        } catch {
            return { gateway: null, iface: null };
        }
    }

    // Link medium for `iface`, plus signal strength when it is wireless. Both
    // come from files the kernel already publishes — no extra package, no root:
    //   /sys/class/net/<iface>/wireless  exists only for wireless interfaces.
    //   /proc/net/wireless               one row per wireless interface, whose
    //                                    `level` column is the live RSSI in dBm
    //                                    (" wlan0: 0000  64.  -46.  -256 ...").
    // A wireless interface whose RSSI can't be read reports rssi: null rather
    // than a zero reading, so the UI falls back to the neutral icon instead of
    // claiming no signal.
    async _readLink(iface) {
        if (!iface) return { link: null, rssi: null, iface: null };

        try { await fsp.access(`/sys/class/net/${iface}/wireless`); }
        catch { return { link: 'wired', rssi: null, iface }; }

        let rssi = null;
        try {
            const table = await fsp.readFile('/proc/net/wireless', 'utf8');
            const row   = table.split('\n').find(l => l.trim().startsWith(`${iface}:`));
            // Columns: iface | status | link | level | noise — the kernel writes
            // each with a trailing dot, which parseInt stops at.
            const level = parseInt(row?.trim().split(/\s+/)[3], 10);
            if (Number.isFinite(level)) rssi = level;
        } catch { /* wext compat file absent — the medium is still known */ }

        return { link: 'wifi', rssi, iface };
    }

    // ⚠ THIS USED TO BE A LIE. It asked BlueZ one question — is the radio
    // powered — and returned true, which painted a green tick on servers where
    // commissioning could not find a single device. A powered radio is true on
    // every host that has ever failed this way.
    //
    // The radio is now only the FIRST of the facts; the rest come from the
    // protocol that uses it (MatterAdapter.health owns Matter's use of the
    // radio) and the verdict is resolved by the shared rule, so the pip and the
    // Bluetooth card can never tell different stories. See
    // shared/CommissionReadiness.js for what each fact means and why.
    //
    // Returns the debounce axis (true | false | null) and records the gaps for
    // getStatus() to hand the UI.
    // ★ THE HOST RADIO ONLY. A protocol's capability and adapter facts
    // are NOT read here — they belong to it and are reported there. This
    // subsystem answers one question: does this machine have a working Bluetooth
    // controller? Mixing in Matter's problems is what made a healthy
    // radio report a fault under a heading that named the wrong owner.
    async _isBluetoothReady() {
        // ★ THE CHOSEN RADIO, when one is chosen and present. BlueZ's default
        // controller is only the radio pairing uses on a host with one radio;
        // with a USB dongle beside the built-in one, the default can be on while
        // the radio Matter pairs through is off.
        const Chosen_ = findAdapter(this.App.config?.bluetooth_adapter ?? null, await listAdapters());
        const Radio   = await readRadio(Chosen_?.address ?? null);

        const { state, gaps } = bleReadiness({
            radio_powered: Radio.powered,
            radio_tooling: Radio.tooling,
            // Corroborating EVIDENCE, not a protocol gap: a protocol visibly
            // holding an adapter proves a radio exists even when BlueZ will not
            // say so — which happens precisely because that process holds it.
            ble_in_use:    [...this._Protocol_Health.values()].some(Health_ => Health_.ble_in_use === true),
        });

        this._Gaps.bluetooth = gaps;
        if (state === 'not_configured') return null;
        return state === 'up';
    }

    // Email delivery. A new user had no way to tell whether email was working,
    // broken, or simply never set up — the monitor did not carry it at all, and
    // the only evidence was ERROR lines in a log they had no reason to read.
    //
    // ★ NOT CONFIGURED IS NOT DOWN. Email is optional; an install with no SMTP
    // credentials is complete, not broken, and reports the same grey `–` as a
    // box with no YoLink account. Only a server that HAS credentials and is
    // being refused with them is red.
    //
    // No probe of its own: the answer comes from the one verify done at startup
    // plus every real send since. See Notification.emailHealthy() for why a
    // per-poll SMTP round-trip is the wrong price for this answer.
    _isEmailReady() {
        const N = this.App.Notification;
        if (!N || N.channelUnavailable('email')) return null;
        return N.emailHealthy();
    }

    /**
     * The local speech service. Same shape as email above, and for the same
     * reason: an optional install that a fresh box is CORRECT not to have.
     *
     * ⚠ THE PROBE IS ALSO THE REFRESH — the AudioPlayer caches what this learns
     * and every announcement reads that cache rather than making its own
     * round-trip. One read, two surfaces, exactly as _areSpeakersPresent does
     * for the outputs. A second independent probe would be two answers a few
     * lines apart, free to disagree about the same instant.
     *
     * Everything it knows about speech it asks the AudioPlayer, which owns the
     * service URL and the unit name. A copy of either here is a copy that drifts.
     */
    async _isSpeechReady() {
        const Audio = this.App.Notification?.Audio;
        if (!Audio) return null;
        return await Audio.probeSpeech()
            .catch(err => {
                log(this.App, 'ERROR', 'HealthMonitor', 'Speech service probe failed', err);
                return null;
            });
    }
}
