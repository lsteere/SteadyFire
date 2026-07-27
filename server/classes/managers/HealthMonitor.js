// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// HEALTH MONITOR
// ============================================================================
// Periodically checks critical connectivity subsystems and raises system
// alerts (Notification.fireSystem) on confirmed up→down and down→up
// transitions. Mounted on App.Health.
//
// This is the SINGLE source of truth for subsystem health: the Server Config
// status strip reads getStatus() from here, so a dot on screen can never
// disagree with the alert that fired for the same subsystem.
//
// Subsystems, in SUBSYSTEMS order — host resources first, then the protocols:
//   network        — LAN reachability (ping the default gateway). Also reports
//                    which medium the default route runs over, and the RSSI
//                    when that is WiFi, as getStatus() `detail`.
//   database       — SQL adapter connection.
//   bluetooth      — host BLE adapter powered (the transport Matter/other
//                    protocols commission over); host resource, not protocol
//                    -specific, so probed here rather than in an adapter.
//   matter         — connection to matterjs-server (adapter isConnected).
//   border_router  — Thread border router; delegated to Matter (OTBR service),
//                    keeping the Thread-specific detail inside Matter.js.
//   yolink         — YoLink cloud MQTT link (adapter isConnected; not_configured
//                    when the adapter isn't enabled).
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

import { exec }            from 'child_process';
import { promisify }       from 'util';
import { promises as fsp } from 'fs';
import { log }             from '../../../shared/Utils.js';
import { SITUATIONS }     from '../../../shared/Severity.js';

const execAsync = promisify(exec);

export class HealthMonitor {
    // Ordered registry — also the display order of the status strip.
    // alerting=true subsystems fire Notification.fireSubsystem on transitions.
    //
    // `importance` is the second operand of the severity lookup, exactly as
    // node.importance is for a device. Subsystems have no node row to carry it,
    // so it is declared here. This is what puts infrastructure INTO the home
    // rollup: without it a dead border router leaves every Thread device dark
    // while the home badge still reads nominal.
    //
    // ★ Since migration 0018, importance decides whether an outage SPEAKS.
    // subsystem.down resolves critical → 2 (audio + email, bypasses quiet
    // hours) and non_critical → 1 (email + in-app, quiet hours honoured). The
    // line is drawn where it is because of the note above: audio exists for the
    // outages that stop email from being delivered at all. network and
    // border_router are those; matter and yolink are not. Promoting one of
    // these to critical is therefore a decision to announce it out loud at 3am
    // — the levels are policy, so retune the severity_policy row instead if
    // that is not what you meant.
    //
    // matter and yolink are `alerting` because this is now the ONLY path that
    // tells anyone their link died. They used to be status-only while the retry
    // loops behind them raised an alert per failed attempt through the logger —
    // the debounced, importance-weighted path muted and the raw one loud. One
    // confirmed transition, gated by the matrix, replaces both.
    //
    // bluetooth and database stay status-only: bluetooth is benign (it matters
    // only while commissioning), and a database outage cannot be reported by a
    // notification stack that reads its own rows out of that database.
    static SUBSYSTEMS = [
        { key: 'network',       alerting: true,  importance: 'critical'     },
        { key: 'database',      alerting: false, importance: 'critical'     },
        { key: 'bluetooth',     alerting: false, importance: 'benign'       },
        { key: 'matter',        alerting: true,  importance: 'non_critical' },
        { key: 'border_router', alerting: true,  importance: 'critical'     },
        { key: 'yolink',        alerting: true,  importance: 'non_critical' },
    ];

    constructor(app) {
        this.App = app;

        const cfg = app.config?.health ?? {};
        this._pollMs    = (cfg.poll_seconds  ?? 30) * 1000;
        this._threshold = cfg.fail_threshold ?? 2;
        this._timer     = null;

        // Per-subsystem state: consecutive failures, current down flag, and
        // whether the subsystem is applicable (configured=false → not_configured).
        // down=false means "believed up"; we only alert on confirmed transitions.
        this._status = {};
        for (const { key } of HealthMonitor.SUBSYSTEMS) {
            this._status[key] = { failures: 0, down: false, configured: true };
        }

        // Medium + signal behind the default route, refreshed by the network
        // probe. Null until the first check completes.
        this._Network_Link = null;
    }

    start() {
        if (this._timer) return;
        // Run one check immediately so the status strip reflects reality within
        // seconds of boot rather than showing every subsystem "up" until the
        // first interval elapses.
        this._check().catch(() => {});
        this._timer = setInterval(() => this._check().catch(() => {}), this._pollMs);
        log(this.App, 'INFO', 'HealthMonitor',
            `Started — polling every ${this._pollMs / 1000}s, fail threshold ${this._threshold}`);
    }

    stop() {
        if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
        }
    }

    // Re-read poll interval / fail threshold from config and re-arm the timer.
    // Called by App.Config after a live config.health edit so tuning applies
    // without a restart. Per-subsystem failure counters are preserved.
    reload() {
        this.stop();
        const cfg = this.App.config?.health ?? {};
        this._pollMs    = (cfg.poll_seconds  ?? 30) * 1000;
        this._threshold = cfg.fail_threshold ?? 2;
        this.start();
    }

    // ========================================================================
    // CHECK CYCLE
    // ========================================================================

    async _check() {
        for (const { key, alerting } of HealthMonitor.SUBSYSTEMS) {
            await this._evaluate(key, await this._probe(key), alerting);
        }
    }

    // Reachability probe for one subsystem.
    // Returns true = up, false = down, null = not applicable / indeterminate.
    async _probe(key) {
        switch (key) {
            case 'matter':
                return this.App.Matter ? !!this.App.Matter.isConnected() : null;
            case 'yolink':
                // Absent adapter = YoLink not enabled → not_configured.
                return this.App.YoLink ? this.App.YoLink.isConnected() : null;
            case 'border_router':
                return (await this.App.Matter?.isBorderRouterReachable?.()) ?? null;
            case 'bluetooth':
                return await this._isBluetoothReady();
            case 'network':
                return await this._isNetworkReachable();
            case 'database':
                return this.App.Database ? this.App.Database.isConnected() : null;
            default:
                return null;
        }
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
            return;
        }
        s.configured = true;

        if (reachable) {
            if (s.down) {
                s.down = false;
                if (alerting) await this._fire(name, 'recovered');
            }
            s.failures = 0;
            return;
        }

        // Unreachable
        s.failures += 1;
        if (!s.down && s.failures >= this._threshold) {
            s.down = true;
            if (alerting) await this._fire(name, 'offline');
        }
    }

    // ========================================================================
    // STATUS SURFACE (read by SYSTEM_STATUS → Server Config strip)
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
        return HealthMonitor.SUBSYSTEMS.map(({ key, importance }) => {
            const s = this._status[key];
            let state;
            let situation = null;
            if (!s.configured)       { state = 'not_configured'; situation = SITUATIONS.SUBSYSTEM_NOT_CONFIGURED; }
            else if (s.down)         { state = 'down';           situation = SITUATIONS.SUBSYSTEM_DOWN; }
            else if (s.failures > 0) { state = 'degraded';       situation = SITUATIONS.SUBSYSTEM_DEGRADED; }
            else                     { state = 'up'; }
            const Row = { key, state, importance, situations: situation ? [situation] : [] };
            if (key === 'network' && this._Network_Link) Row.detail = this._Network_Link;
            return Row;
        });
    }

    // Announce a confirmed transition, at the severity this subsystem being
    // down carries. Routed through fireSubsystem rather than fireSystem so a
    // subsystem outage is gated by config.severity_routing exactly like a
    // device going offline — before this, subsystem alerts were the one path
    // that fired every configured channel regardless of how bad the outage was.
    async _fire(name, phase) {
        log(this.App, 'WARN', 'HealthMonitor', `Health transition → ${name} ${phase}`);
        try {
            const { importance } = HealthMonitor.SUBSYSTEMS.find(s => s.key === name) ?? {};
            await this.App.Notification?.fireSubsystem(name, phase, importance);
        } catch (err) {
            log(this.App, 'ERROR', 'HealthMonitor', `Failed to fire ${name} ${phase}`, err);
        }
    }

    // ========================================================================
    // PROBES
    // ========================================================================

    // True if the default gateway answers a ping; false if no route or no reply.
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
        const gateway = this.App.config?.health?.gateway ?? Route.gateway;
        if (!gateway) return false;   // no default route → network is down

        try {
            await execAsync(`ping -c 1 -W 2 ${gateway}`);
            return true;
        } catch {
            return false;
        }
    }

    // Gateway + the interface carrying it, from one `ip route` call. Reading
    // both together means the medium is decided by the route in use rather than
    // by guessing at interface names.
    async _readDefaultRoute() {
        try {
            const { stdout } = await execAsync('ip route show default');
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

    // Host BLE adapter readiness, via BlueZ. `bluetoothctl show` runs unprivileged
    // and non-interactively; it only queries BlueZ (doesn't grab the adapter), so
    // it's safe to run while matterjs-server is commissioning over BLE.
    //   Powered: yes → up · Powered: no → down · no controller / not installed →
    //   null (not_configured — e.g. a host without a Bluetooth radio).
    async _isBluetoothReady() {
        try {
            const { stdout } = await execAsync('bluetoothctl show', { timeout: 4000 });
            if (/Powered:\s*yes/i.test(stdout)) return true;
            if (/Powered:\s*no/i.test(stdout))  return false;
            return null;   // no default controller / unexpected output
        } catch {
            return null;   // bluetoothctl absent or no controller
        }
    }
}
