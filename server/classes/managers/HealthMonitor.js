// ============================================================================
// HEALTH MONITOR
// ============================================================================
// Periodically checks critical connectivity subsystems and raises system
// alerts (Notification.triggerSystem) on confirmed up→down and down→up
// transitions. Mounted on App.Health.
//
// Subsystems:
//   network        — Pi LAN/WiFi reachability (ping the default gateway).
//   border_router  — Thread border router; delegated to Matter (OTBR service),
//                    keeping the Thread-specific detail inside Matter.js.
//
// Debounce: a subsystem must fail `fail_threshold` consecutive checks before
// it's declared down, so a single blip doesn't alert. A recovery alert fires on
// the first good check after a down state.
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
    constructor(app) {
        this.App = app;

        const cfg = app.config?.health ?? {};
        this._pollMs    = (cfg.poll_seconds  ?? 30) * 1000;
        this._threshold = cfg.fail_threshold ?? 2;
        this._timer     = null;

        // Per-subsystem state: consecutive failures + current down flag.
        // down=false means "believed up"; we only alert on confirmed transitions.
        this._status = {
            network:       { failures: 0, down: false },
            border_router: { failures: 0, down: false },
        };
    }

    start() {
        if (this._timer) return;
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

    // ========================================================================
    // CHECK CYCLE
    // ========================================================================

    async _check() {
        await this._evaluate('network',       await this._isNetworkReachable());
        await this._evaluate('border_router', await this.App.Matter?.isBorderRouterReachable?.());
    }

    // Apply debounce + fire transition alerts for one subsystem.
    // reachable: true | false | null/undefined (indeterminate → skip this cycle).
    async _evaluate(name, reachable) {
        if (reachable === null || reachable === undefined) return;

        const s = this._status[name];

        if (reachable) {
            if (s.down) {
                s.down = false;
                await this._fire(`${name}.reachable`);
            }
            s.failures = 0;
            return;
        }

        // Unreachable
        s.failures += 1;
        if (!s.down && s.failures >= this._threshold) {
            s.down = true;
            await this._fire(`${name}.unreachable`);
        }
    }

    async _fire(key) {
        log(this.App, 'WARN', 'HealthMonitor', `Health transition → ${key}`);
        try {
            await this.App.Notification?.triggerSystem(key, { event_type: 'system' });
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
}
