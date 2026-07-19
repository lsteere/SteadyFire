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
// Subsystems (see SUBSYSTEMS):
//   matter         — connection to matterjs-server (adapter isConnected).
//   yolink         — YoLink cloud MQTT link (adapter isConnected; not_configured
//                    when the adapter isn't enabled).
//   border_router  — Thread border router; delegated to Matter (OTBR service),
//                    keeping the Thread-specific detail inside Matter.js.
//   bluetooth      — host BLE adapter powered (the transport Matter/other
//                    protocols commission over); host resource, not protocol
//                    -specific, so probed here rather than in an adapter.
//   network        — Pi LAN/WiFi reachability (ping the default gateway).
//   database       — SQL adapter connection.
//
// Only `alerting` subsystems fire Notification.fireSystem (network,
// border_router have seeded system alerts). The rest are status-only: they
// surface in the UI strip but don't raise alerts.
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

import { exec }      from 'child_process';
import { promisify } from 'util';
import { log }       from '../../../shared/Utils.js';

const execAsync = promisify(exec);

export class HealthMonitor {
    // Ordered registry — also the display order of the status strip.
    // alerting=true subsystems fire Notification.fireSystem on transitions.
    static SUBSYSTEMS = [
        { key: 'matter',        alerting: false },
        { key: 'yolink',        alerting: false },
        { key: 'border_router', alerting: true  },
        { key: 'bluetooth',     alerting: false },
        { key: 'network',       alerting: true  },
        { key: 'database',      alerting: false },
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
                if (alerting) await this._fire(`${name}.reachable`);
            }
            s.failures = 0;
            return;
        }

        // Unreachable
        s.failures += 1;
        if (!s.down && s.failures >= this._threshold) {
            s.down = true;
            if (alerting) await this._fire(`${name}.unreachable`);
        }
    }

    // ========================================================================
    // STATUS SURFACE (read by SYSTEM_STATUS → Server Config strip)
    // ========================================================================

    // Ordered subsystem states for the UI. Derives a display state from the
    // debounce fields: not_configured > down > degraded (in the debounce
    // window) > up.
    getStatus() {
        return HealthMonitor.SUBSYSTEMS.map(({ key }) => {
            const s = this._status[key];
            let state;
            if (!s.configured)       state = 'not_configured';
            else if (s.down)         state = 'down';
            else if (s.failures > 0) state = 'degraded';
            else                     state = 'up';
            return { key, state };
        });
    }

    async _fire(key) {
        log(this.App, 'WARN', 'HealthMonitor', `Health transition → ${key}`);
        try {
            await this.App.Notification?.fireSystem(key, { event_type: 'system' });
        } catch (err) {
            log(this.App, 'ERROR', 'HealthMonitor', `Failed to fire ${key}`, err);
        }
    }

    // ========================================================================
    // PROBES
    // ========================================================================

    // True if the default gateway answers a ping; false if no route or no reply.
    async _isNetworkReachable() {
        let gateway = this.App.config?.health?.gateway ?? null;
        if (!gateway) {
            try {
                const { stdout } = await execAsync('ip route show default');
                gateway = stdout.match(/default via (\S+)/)?.[1] ?? null;
            } catch { gateway = null; }
        }
        if (!gateway) return false;   // no default route → network is down

        try {
            await execAsync(`ping -c 1 -W 2 ${gateway}`);
            return true;
        } catch {
            return false;
        }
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
