// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CONFIG
// ============================================================================
// Runtime accessor for config.json and .env. Persists patches to disk,
// updates the live this.App.config object, reinitializes affected components
// (email transporter, etc.), and fires a process exit when a setting
// requires a full restart.
//
// Mounted on App.Config. No initialize() — methods are called on demand.
// ============================================================================

import fs              from 'fs/promises';
import path            from 'path';
import { fileURLToPath } from 'url';

import { log }    from '../../shared/Utils.js';
import { EVENTS } from '../../shared/Shared.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config.json');
const ENV_PATH    = path.join(__dirname, '..', '..', '.env');

const ALLOWED_ENV_KEYS = ['EMAIL_PASSWORD', 'DB_PASSWORD'];
const RESTART_KEYS     = ['port', 'pwaPort', 'matterServerUrl', 'matter', 'db', 'yolink'];

/**
 * Secrets that Server.js merges from .env into the live config at boot, and
 * that write() must therefore strip back out before touching disk.
 *
 * ★ Declared as ONE list because two places have to agree about it: the merge
 * in Server.js ("never store these in config.json") and the strip here. They
 * were maintained separately as ad-hoc `if` lines, and they diverged —
 * yolink.uac_secret was merged in but never stripped, so every config save
 * wrote the YoLink account secret into config.json in plaintext, exactly what
 * the merge site says not to do. A list makes the next injected secret one
 * edit instead of two, and forgetting the second edit is what caused this.
 *
 * .env stays authoritative: Server.js OVERWRITES these from the environment on
 * every boot and exits if a required one is absent, so a copy on disk is never
 * read — only leaked.
 */
const RUNTIME_SECRETS = [
    ['email',  'password'],      // EMAIL_PASSWORD
    ['db',     'password'],      // DB_PASSWORD
    ['yolink', 'uac_secret'],    // YOLINK_UAC_SECRET
];

export class Config {
    constructor(App) {
        this.App = App;
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    async write(patch) {
        this._deepMerge(this.App.config, patch);

        // Strip runtime secrets before writing — these live in .env only.
        const disk_config = JSON.parse(JSON.stringify(this.App.config));
        for (const [section, key] of RUNTIME_SECRETS) {
            if (disk_config[section]) delete disk_config[section][key];
        }

        await fs.writeFile(
            CONFIG_PATH,
            JSON.stringify(disk_config, null, 4),
            'utf8'
        );

        log(this.App, 'INFO', 'Config', `Updated config keys: ${Object.keys(patch).join(', ')}`);

        await this._reloadLiveSettings(patch);

        const needsRestart = RESTART_KEYS.some(k => Object.prototype.hasOwnProperty.call(patch, k));
        if (needsRestart) {
            await this.restart();
        }
    }

    async writeEnv(key, value) {
        if (!ALLOWED_ENV_KEYS.includes(key)) {
            throw new Error(`Refusing to write disallowed env key: ${key}`);
        }

        let content = '';
        try {
            content = await fs.readFile(ENV_PATH, 'utf8');
        } catch (err) {
            if (err.code !== 'ENOENT') throw err;
        }

        const lines  = content.split('\n');
        const prefix = `${key}=`;
        let found    = false;

        for (let i = 0; i < lines.length; i++) {
            if (lines[i].startsWith(prefix)) {
                lines[i] = `${key}=${value}`;
                found = true;
                break;
            }
        }

        if (!found) {
            // Append, keeping a single trailing newline at end of file.
            if (lines.length > 0 && lines[lines.length - 1] === '') {
                lines[lines.length - 1] = `${key}=${value}`;
                lines.push('');
            } else {
                lines.push(`${key}=${value}`);
            }
        }

        await fs.writeFile(ENV_PATH, lines.join('\n'), 'utf8');

        // Reflect immediately in the running process.
        process.env[key] = value;

        log(this.App, 'INFO', 'Config', `Updated env key: ${key}`);
    }

    /**
     * Restart the server process by exiting and letting the supervisor relaunch.
     *
     * ★ Exiting ZERO here is only a restart because the systemd unit says
     * `Restart=always`. Under `Restart=on-failure` — what the unit shipped with
     * originally — systemd reads exit 0 as a job well done and leaves the unit
     * stopped, so every restart-class config save silently took the house
     * offline until someone noticed and started it by hand.
     *
     * The exit code and the unit's Restart= policy are ONE decision living in
     * two files (deploy/systemd/rapidfyer-server.service.template). Changing
     * either alone reintroduces the outage. Exiting non-zero to force a restart
     * is not the fix: it would log a clean reconfigure as a crash and count
     * against systemd's start-limit burst.
     *
     * Run under something other than systemd (a bare `node Server.js`), this
     * exits and stays exited — correct, because there is nothing to restart it.
     */
    async restart() {
        this.App.broadcastEvent(EVENTS.SYSTEM_GOING_DOWN, { action: 'restart' });
        log(this.App, 'INFO', 'Config', 'Restarting server...');
        setTimeout(() => process.exit(0), 500);
    }

    /**
     * Finish renames that config.json is still carrying the old side of.
     *
     * A read-time shim that translates an old key on every read never actually
     * migrates anything: the file keeps the retired shape forever, and the day
     * someone writes the new key the two sit side by side with the stale one
     * looking every bit as authoritative.
     *
     * ★ Reading a legacy key and PERSISTING the change are two different jobs.
     * Doing only the first leaves every install permanently half-migrated. This
     * does the second, once, so what is on disk is what is in effect.
     *
     * Both routing keys are now retired: what an alert does is the alert's own
     * business, edited in the alert editor, and nothing overrides it from
     * config. Neither key was ever anything a stale config.json could still be
     * right about, so they are dropped rather than converted — leaving them
     * would mean a file that looks like it still configures something it cannot.
     *
     * Runs at startup, before anything can fire. A no-op once clean, which is
     * why it can stay here cheaply instead of needing its own version stamp.
     */
    async upgradeLegacyKeys() {
        const cfg     = this.App.config;
        const retired = ['offline_policy', 'severity_routing']
            .filter(key => Object.prototype.hasOwnProperty.call(cfg, key));
        if (retired.length === 0) return;

        // write() serializes this.App.config wholesale, so deleting the keys from
        // the live object before the write is what removes them from disk.
        for (const key of retired) delete cfg[key];
        await this.write({});

        log(this.App, 'INFO', 'Config',
            `Removed retired config.json key(s): ${retired.join(', ')} — `
            + 'alert channels now come from alert_action, loudness from the severity level');
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    async _reloadLiveSettings(patch) {
        const reloaded = [];

        if (patch.email) {
            this.App.Notification?._initEmailTransporter();
            reloaded.push('email');
        }

        if (patch.location) {
            // Armed sun-relative schedule fire times were computed with the
            // old coordinates — recompute them all.
            await this.App.ScheduleDoEngine?.reloadAll();
            this.App.CurveFollower?.reloadAll();   // curve rows can use sun anchors too
            reloaded.push('location');
        }

        if (Object.prototype.hasOwnProperty.call(patch, 'holiday_sets')) {
            // Enabled holiday sets changed — drop the computed cache so the new
            // union resolves, then re-arm holiday-relative schedule fires.
            await this.App.Calendar?.reload();
            await this.App.ScheduleDoEngine?.reloadAll();
            reloaded.push('holiday_sets');
        }

        if (patch.health) {
            this.App.Health?.reload();
            reloaded.push('health');
        }

        if (patch.telemetry) {
            this.App.TelemetryPoller?.reload();
            reloaded.push('telemetry');
        }

        if (patch.discovery) {
            this.App.Discovery?.reload();
            reloaded.push('discovery');
        }

        if (patch.offline_recheck) {
            this.App.SyncService?.reloadOfflineRecheck();
            reloaded.push('offline_recheck');
        }

        if (patch.maintenance) {
            this.App.Maintenance?.reload();
            reloaded.push('maintenance');
        }

        // piper_model, sounds_dir, audio_devices, session,
        // notification_defaults.repeat_suppress_seconds,
        // event_log.coalesce_window_ms — read at call time, no reinit needed.

        if (reloaded.length > 0) {
            log(this.App, 'INFO', 'Config', `Reloaded live settings: ${reloaded.join(', ')}`);
        }
    }

    _isPlainObject(value) {
        return value !== null
            && typeof value === 'object'
            && !Array.isArray(value)
            && Object.getPrototypeOf(value) === Object.prototype;
    }

    _deepMerge(target, source) {
        for (const key of Object.keys(source)) {
            const src_val = source[key];
            const tgt_val = target[key];

            if (this._isPlainObject(src_val) && this._isPlainObject(tgt_val)) {
                this._deepMerge(tgt_val, src_val);
            } else {
                target[key] = src_val;
            }
        }
        return target;
    }
}
