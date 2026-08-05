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

const RESTART_KEYS = ['port', 'pwaPort', 'matterServerUrl', 'matter', 'db', 'yolink'];

/**
 * Secrets that Server.js merges from .env into the live config at boot.
 *
 * ★ ONE list, THREE jobs, and every one of them has to agree: the merge in
 * Server.js ("never store these in config.json"), the ROUTE to .env, and the
 * STRIP before config.json is written. Each time one of these was maintained
 * separately it diverged, and each divergence was a shipped bug:
 *
 *   • Strip missing → yolink.uac_secret was written to config.json in
 *     plaintext, exactly what the merge site says not to do.
 *   • Route missing → the fix for THAT bug added the strip and nothing else,
 *     so the secret was deleted on its way to disk and never written anywhere.
 *     The YoLink page sends it in the config patch; write() dropped it; the
 *     restart that the same save triggers then destroyed the only copy in
 *     memory. **The save silently deleted its own input**, and because the
 *     adapter cannot start without it, enabling YoLink bricked the server.
 *
 * So the list carries the env var name too, and the behaviour is DERIVED from
 * it rather than restated. Adding the next injected secret is one row here.
 *
 * .env stays authoritative: Server.js OVERWRITES these from the environment on
 * every boot, so a copy in config.json is never read — only leaked.
 */
export const RUNTIME_SECRETS = [
    { section: 'email',  key: 'password',   env_key: 'EMAIL_PASSWORD'    },
    { section: 'db',     key: 'password',   env_key: 'DB_PASSWORD'       },
    { section: 'yolink', key: 'uac_secret', env_key: 'YOLINK_UAC_SECRET' },
];

// ⚠ DERIVED, never hand-listed. This was a separate literal array that did not
// contain YOLINK_UAC_SECRET, so writeEnv() refused the one key the YoLink page
// most needs — a second, independent block on the same value.
export const ALLOWED_ENV_KEYS = RUNTIME_SECRETS.map(Secret => Secret.env_key);

/**
 * Upsert `KEY=value` into .env content. Pure — the disk half lives in
 * writeEnv().
 *
 * ⚠ A COMMENTED line counts as the key's home. install.sh seeds .env with
 * `# YOLINK_UAC_SECRET=` as documentation, and a `startsWith('KEY=')` test does
 * not match it — so the real value was appended below the comment and the file
 * accumulated a placeholder that looks authoritative next to it. A real
 * assignment still wins over a commented one when both are present, which is
 * why this looks for an uncommented match first.
 */
export function upsertEnvLine(content, key, value) {
    if (/[\r\n]/.test(String(value))) {
        // A newline would end the assignment and inject whatever follows as
        // further env lines. Never write one.
        throw new Error(`Refusing to write env key ${key}: value contains a line break`);
    }

    const lines      = String(content).split('\n');
    const assignment = `${key}=${value}`;
    const isLive     = line => line.startsWith(`${key}=`);
    const isComment  = line => /^#\s*/.test(line) && line.replace(/^#\s*/, '').startsWith(`${key}=`);

    let at = lines.findIndex(isLive);
    if (at === -1) at = lines.findIndex(isComment);

    if (at !== -1) {
        lines[at] = assignment;
        return lines.join('\n');
    }

    // Append, keeping exactly one trailing newline at end of file.
    if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines[lines.length - 1] = assignment;
        lines.push('');
    } else {
        lines.push(assignment);
    }
    return lines.join('\n');
}

/**
 * The runtime secrets carried by a config patch, ready to route to .env.
 * Only a non-empty string counts — the YoLink page omits the field entirely
 * when the user did not retype the secret, and an empty string must not erase
 * a stored one.
 */
export function secretsInPatch(patch) {
    return RUNTIME_SECRETS
        .map(Secret => ({ ...Secret, value: patch?.[Secret.section]?.[Secret.key] }))
        .filter(Secret => typeof Secret.value === 'string' && Secret.value.trim() !== '');
}

/**
 * A patch with blank runtime secrets removed.
 *
 * ⚠ CONFIG_GET redacts these to `''` so they never reach a client, and the
 * editor pages round-trip the whole section back on save. Merging that `''`
 * over the live config ERASES the secret the running adapter is using — a
 * write-only field that quietly clears itself whenever the user edits anything
 * next to it. Only a value the user actually typed may change a secret.
 */
export function withoutBlankSecrets(patch) {
    const clean = { ...patch };

    for (const { section, key } of RUNTIME_SECRETS) {
        const value = clean[section]?.[key];
        if (value !== undefined && String(value).trim() === '') {
            clean[section] = { ...clean[section] };
            delete clean[section][key];
        }
    }
    return clean;
}

/**
 * Sections a patch would leave switched ON with no secret to run them.
 *
 * ★ Refusing the save is what stops the brick. `yolink` is a RESTART_KEY, so
 * persisting `enabled: true` without a secret exits the process into a config
 * the boot path cannot accept — and the UI that would let you undo it is served
 * by the process that will not start. Recovery meant editing config.json over
 * SSH. A save that cannot boot must fail while there is still something running
 * to report it.
 *
 * Generic on purpose: driven entirely by the RUNTIME_SECRETS table plus the
 * presence of an `enabled` flag, so it holds no protocol knowledge and the next
 * adapter is covered by adding its row. Sections without an `enabled` flag
 * (email, db) can never trip it.
 */
export function unbootableSections(patch, live_config = {}, env = process.env) {
    const supplied = new Set(secretsInPatch(patch).map(Secret => Secret.env_key));

    return RUNTIME_SECRETS.filter(({ section, env_key }) => {
        const enabled = patch?.[section]?.enabled ?? live_config?.[section]?.enabled;
        return enabled === true && !supplied.has(env_key) && !env[env_key];
    });
}

export class Config {
    constructor(App) {
        this.App = App;
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    async write(patch) {
        // ⚠ BEFORE the merge, so a refusal leaves the live config untouched and
        // in step with what is on disk. See unbootableSections() for why this
        // is a hard refusal rather than a warning.
        const unbootable = unbootableSections(patch, this.App.config);
        if (unbootable.length > 0) {
            const { section, env_key } = unbootable[0];
            throw new Error(
                `Cannot enable ${section}: ${env_key} is not set. `
                + 'Enter the secret and save again.');
        }

        // ⚠ Blank secrets dropped BEFORE the merge — see withoutBlankSecrets().
        // The routing below still reads the original patch, so a real value is
        // unaffected; only the redacted `''` round-trip is discarded.
        this._deepMerge(this.App.config, withoutBlankSecrets(patch));

        // ★ ROUTE runtime secrets to .env before they are stripped below.
        // Stripping alone is what silently discarded the YoLink secret — see
        // the RUNTIME_SECRETS docblock. Routing first also means a failed .env
        // write aborts the whole save rather than persisting an `enabled: true`
        // whose secret never landed.
        for (const { env_key, value } of secretsInPatch(patch)) {
            await this.writeEnv(env_key, value.trim());
        }

        // Strip runtime secrets before writing — these live in .env only.
        const disk_config = JSON.parse(JSON.stringify(this.App.config));
        for (const { section, key } of RUNTIME_SECRETS) {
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

        await fs.writeFile(ENV_PATH, upsertEnvLine(content, key, value), 'utf8');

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
