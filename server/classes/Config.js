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

import dotenv          from 'dotenv';
import { realpathSync } from 'fs';
import fs              from 'fs/promises';
import net             from 'net';
import path            from 'path';
import { fileURLToPath } from 'url';

import { log, setDebug } from '../../shared/Utils.js';
import { EVENTS, SWIPE_CANCEL_SECONDS_DEFAULT, SWIPE_HOLD_MS_DEFAULT, TOGGLE_HOLD_MS_DEFAULT, BACKUP_TIME_SPEC_DEFAULT, FEATURES, featureOn, PWA_PORT_MIN, PWA_PORT_MAX } from '../../shared/Shared.js';
import { repeatLimits } from '../../shared/RoutineBlocks.js';
import { parseSpec } from '../../shared/TimeSpec.js';
import { defaultNoticeDays, houseNoticeDays } from '../../shared/DateRules.js';
import { patchRestarts } from '../../shared/ConfigRestart.js';
import { isOutputDevice } from '../../shared/Audio.js';
import { isValidServerName, serverName, SERVER_NAME_MAX } from '../../shared/Manifest.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

export const CONFIG_PATH = path.join(__dirname, '..', '..', 'config.json');
const ENV_PATH    = path.join(__dirname, '..', '..', '.env');

/**
 * The install's own directory: where the real config.json is, and so where
 * everything the server keeps beside it goes. NOT the release's — there
 * config.json is a symlink, the directory belongs to root, and the next update
 * replaces it.
 */
export function installRoot() {
    let config = CONFIG_PATH;
    try { config = realpathSync(CONFIG_PATH); } catch { /* use as given */ }
    return path.dirname(config);
}
const _RESTART_SHUTDOWN_LIMIT_MS = 15000;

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
 *
 * ★ `sent_to` names the settings in the same section that decide WHERE the
 * secret goes, and `retype` is what a person is told when they change one —
 * see secretsRedirected().
 */
export const RUNTIME_SECRETS = [
    // Optional forever: Notification disables the email channel and logs a
    // warning, so a fresh install boots with no secrets at all.
    { section: 'email',  key: 'password',   env_key: 'EMAIL_PASSWORD',
      requiredWhen: () => false,
      sent_to: ['host'],
      retype:  'The email password is sent to the mail server, so type the password again to change the server.' },

    // SQLite is a local file with no credentials; Postgres cannot start without
    // one. ⚠ The Database card is hidden during the alpha and cannot edit
    // `type`, so this is latent rather than reachable — but it is the same
    // brick, and a hidden card is one edit away from a visible one.
    { section: 'db',     key: 'password',   env_key: 'DB_PASSWORD',
      requiredWhen: Section => !String(Section?.type ?? 'postgres').toLowerCase().startsWith('sqlite'),
      sent_to: ['host'],
      retype:  'The database password is sent to the database host, so type the password again to change the host.' },

    // The YoLink adapter cannot authenticate without it.
    { section: 'yolink', key: 'uac_secret', env_key: 'YOLINK_UAC_SECRET',
      requiredWhen: Section => Section?.enabled === true,
      sent_to: ['api_url', 'token_url', 'mqtt_url'],
      retype:  'The YoLink secret is sent to these addresses, so type the secret again to change one.' },

    // What a newly paired device is handed so it can join the house's networks.
    // Optional: a house may have only one of them, and pairing says so if it
    // needs the other. The Thread dataset holds that network's key.
    { section: 'matter', key: 'wifi_password',  env_key: 'MATTER_WIFI_PASSWORD',
      requiredWhen: () => false },
    { section: 'matter', key: 'thread_dataset', env_key: 'MATTER_THREAD_DATASET',
      requiredWhen: () => false },
    // The network this server's own border router last ran, key included: what a
    // new radio is given. Recorded by the adapter, never typed. It can differ
    // from the one above, which is where new devices are paired.
    // check-release-secrets.mjs looks inside every env key ending THREAD_DATASET.
    { section: 'matter', key: 'border_router_thread_dataset', env_key: 'MATTER_BORDER_ROUTER_THREAD_DATASET',
      requiredWhen: () => false },

    // The server's credential at the remote-access relay, issued when a
    // one-time code is redeemed and never typed by anyone (RemoteAccess.js).
    // Sent to the relay, so moving to another relay means registering again.
    { section: 'remote_access', key: 'credential', env_key: 'REMOTE_ACCESS_CREDENTIAL',
      requiredWhen: () => false,
      sent_to: ['relay_url'],
      retype:  'This server is registered with its relay. Remove remote access first, then connect to the other relay with a new code.' },
];

// ⚠ DERIVED, never hand-listed. This was a separate literal array that did not
// contain YOLINK_UAC_SECRET, so writeEnv() refused the one key the YoLink page
// most needs — a second, independent block on the same value.
export const ALLOWED_ENV_KEYS = RUNTIME_SECRETS.map(Secret => Secret.env_key);

/**
 * One .env line that reads back as exactly `value`.
 *
 * ★ Unquoted, dotenv takes a `#` as the start of a comment, so a password with
 * one in it was silently cut short: a 9-character Wi-Fi password read as 6, and
 * the first anyone heard of it was a device refusing to pair. Single quotes come
 * first because they are literal, where double quotes expand `\n`. Proven by
 * reading it back, because a secret that would come back changed must fail here
 * rather than at whatever uses it next.
 */
function _envAssignment(key, value) {
    const quote = /^[^\s#"'`\\]*$/.test(value) ? '' : ["'", '`', '"'].find(Mark => !value.includes(Mark));
    const assignment = `${key}=${quote ?? ''}${value}${quote ?? ''}`;
    if (quote === undefined || dotenv.parse(assignment)[key] !== value) {
        throw new Error(`Refusing to write env key ${key}: its value cannot be stored so that it reads back the same`);
    }
    return assignment;
}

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
    const assignment = _envAssignment(key, String(value));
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
 * Stored secrets a patch would send somewhere new without being typed again.
 *
 * ★★ A SECRET NOBODY CAN READ CAN STILL BE SENT. CONFIG_GET blanks every one of
 * these, so not even an admin sees the mail password — but the mail SERVER was
 * an ordinary setting, and the stored password went to whatever it named. Point
 * `email.host` at a machine of your own, press Test, and it arrives. So the
 * address a secret is sent to changes only together with the secret: whoever
 * moves it must already know it.
 *
 * ★ Blank and absent are one value (the page sends `''` for an address left at
 * its default), and a section with no secret stored has nothing to send.
 *
 * @param {object} patch
 * @param {object} config   the live config, before the patch
 * @param {object} [env]    where stored secrets are read from
 * @returns {object[]} the RUNTIME_SECRETS rows refused
 */
export function secretsRedirected(patch, config, env = process.env) {
    const same  = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();
    const typed = new Set(secretsInPatch(patch).map(Secret => Secret.env_key));

    return RUNTIME_SECRETS.filter(Secret => {
        if (!Secret.sent_to || !env[Secret.env_key] || typed.has(Secret.env_key)) return false;
        const Wanted_ = patch?.[Secret.section];
        if (Wanted_ === null || typeof Wanted_ !== 'object') return false;
        return Secret.sent_to.some(key =>
            Object.prototype.hasOwnProperty.call(Wanted_, key)
            && !same(Wanted_[key], config?.[Secret.section]?.[key]));
    });
}

// The listening port, which is the OTHER way a save can make the app
// unreachable — see portProblems(). A list so a second listener is one entry.
export const PORT_KEYS = ['pwaPort'];

/**
 * Ports a patch would leave the server unable to bind.
 *
 * ★★ THE SAME BUG SHAPE AS THE YOLINK SECRET, from a different card. The
 * port is a restart key (shared/ConfigRestart.js) fed by an unconstrained number input, so typing 80 into
 * System Settings persisted a config the server cannot boot: an unprivileged
 * process cannot bind a privileged port, `start()` rejects, initialize() throws,
 * and under `Restart=always` that is a relaunch every 5 seconds forever — with
 * the UI that would undo it served by the process that will not start.
 *
 * So this is checked BEFORE the value is persisted, while something is still
 * running to report it. The two ways it fails:
 *
 *   range       — not a usable port number at all. `Number('')` is 0, which
 *                 binds a RANDOM port: the server comes up and is simply
 *                 unreachable, which is worse than refusing to start.
 *   privileged  — below 1024 while not root. The service deliberately runs
 *                 unprivileged, so this can never work here.
 *
 * Pure. Occupancy by ANOTHER process is a separate, I/O question — see
 * assertBindable() — because it can be true at save time and false by restart.
 */
export function portProblems(patch, { uid = process.getuid?.() } = {}) {
    const problems = [];

    for (const key of PORT_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(patch ?? {}, key)) continue;

        const value = patch[key];
        if (!Number.isInteger(value) || value < 1 || value > PWA_PORT_MAX) {
            problems.push({ key, reason: 'range' });
        } else if (value < PWA_PORT_MIN && uid !== 0) {
            problems.push({ key, reason: 'privileged' });
        }
    }

    return problems;
}

// One message per way a port can be refused. Kept beside the rule so a new
// reason cannot ship without words for the person who has to act on it.
const _PORT_MESSAGE = {
    range:      (key, value) =>
        `${key} must be a port number between 1 and 65535 (got ${JSON.stringify(value)}).`,
    privileged: (key, value) =>
        `${key} ${value} needs root, and the server runs unprivileged. Use 1024 or above.`,
};

/**
 * Can this process actually bind that port right now?
 *
 * ⚠ Not a duplicate of portProblems(): that asks whether the NUMBER is usable,
 * this asks whether the MACHINE will give it to us. A port another process holds
 * passes every static check and still takes the server down on restart.
 *
 * Best-effort by design — a port free now can be taken by the time the server
 * restarts, which is why the unit also carries StartLimitBurst. This catches the
 * common, immediately-diagnosable case while someone is watching.
 */
export async function assertBindable(port) {
    await new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.unref();
        probe.once('error', err => reject(new Error(
            err?.code === 'EADDRINUSE'
                ? `Port ${port} is already in use by another program.`
                : `Port ${port} cannot be opened (${err?.code ?? err?.message}).`)));
        probe.listen(port, () => probe.close(resolve));
    });
}

/**
 * The IANA zone the process is actually keeping time in.
 *
 * ★ THIS IS THE SCHEDULER'S CLOCK, not a display preference. ScheduleDoEngine,
 * CurveFollower and ScheduleAllow all read the process clock through
 * getHours()/getDay(), so whatever this returns is what "fire at 8:00 PM" means.
 * It answered to /etc/localtime alone until the setting existed — invisible from
 * the app and changeable only with root.
 */
export function currentTimezone() {
    return process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Is remote access through the relay OFFERED on this server at all?
 *
 * ★ ONLY THE HOUSE'S OWN SERVERS. `remote_access.offered: true` is typed into
 * config.json by hand, appears on no settings card, and Config.write refuses it
 * from any patch — so an admin of somebody else's server has no way to turn it
 * on from the app (user decision 2026-11-25). Absent or anything but `true`
 * reads as NOT offered, which is every install but the house's.
 *
 * Off, nothing about it exists: App.Remote is never built, so nothing dials the
 * relay and its commands refuse; the Remote Access card, the Monitor's icon and
 * the routine editor's "Remote access" test are not shown (offeredSubsystems in
 * shared/Subsystems.js); and its four system routines are not listed
 * (remote_access.* system keys, command/Routine.js).
 *
 * The flag is about not OFFERING the feature. What actually keeps another
 * server off the relay is the relay, which refuses any house without a code.
 *
 * ⚠ Not `remote_access.enabled`: that is the card's own Connect / Disconnect,
 * written by RemoteAccess. One flag, one question.
 */
export function remoteAccessOffered(config) {
    return config?.remote_access?.offered === true;
}

/**
 * The server settings EVERY client reads, not just an admin — which is why they
 * travel with the user row (USER_AUTH / USER_LOGIN) rather than through
 * SYSTEM_CONFIG_GET, which is gated on system.admin. The client merges them into
 * its one `settings` object. One builder, so the two login paths and the live
 * broadcast cannot ship different shapes.
 */
export function siteSettings(app) {
    const config = app.config;
    const secs = Number(config?.swipe_cancel_seconds);
    const hold = Number(config?.toggle_hold_ms);
    const arm  = Number(config?.swipe_hold_ms);
    return {
        timezone:             currentTimezone(),
        swipe_cancel_seconds: Number.isFinite(secs) && secs > 0 ? secs : SWIPE_CANCEL_SECONDS_DEFAULT,
        toggle_hold_ms:       Number.isFinite(hold) && hold >= 0 ? hold : TOGGLE_HOLD_MS_DEFAULT,
        swipe_hold_ms:        Number.isFinite(arm)  && arm  >= 0 ? arm  : SWIPE_HOLD_MS_DEFAULT,
        features:             Object.fromEntries(FEATURES.map(k => [k, featureOn(config?.features, k)])),
        // Every routine author's editor checks a Repeat against these before
        // saving, and authors need not be admins.
        repeat_limits:        repeatLimits(config?.routines),
        // A new organizer date's notice (design/Dates_Design.md D18).
        default_notice_days:  defaultNoticeDays(config?.organizer?.default_notice_days),
        // A holiday's or special date's, for anyone who has not chosen one.
        house_notice_days:    houseNoticeDays(config?.organizer?.house_notice_days),
        // The server's remote address, for the handoff banner every user sees
        // (design/Remote_Access_Design.md §4.4); null while it cannot be opened.
        remote_url:           app.Remote?.servingUrl() ?? null,
        // Whether to show remote access at all — the card, the Monitor icon and
        // the routine editor's test. See remoteAccessOffered.
        remote_access_offered: remoteAccessOffered(config),
        // The server's name, for the app header (shared/Manifest.js has the rule).
        server_name:          serverName(config?.server_name),
        // The version running, so a page built for another one reloads
        // (client/src/utils/chunkRecovery.js reloadIfServerUpdated).
        server_version:       app.version,
        // What a new install still has to be told, for Getting Started on Home
        // and the empty Devices page (client cardGettingStarted.jsx): every
        // protocol a settings page can switch on, whether the server knows
        // where it is, and whether any holidays are on. `section` is the config
        // section, which is also the key the client opens its settings page by.
        protocols:            (app.SwitchableAdapters ?? []).map(Class => ({
            protocol: Class.PROTOCOL,
            section:  Class.CONFIG_SECTION,
            on:       Class.isSwitchedOn(config),
        })),
        home_location_set:    config?.location?.latitude != null && config?.location?.longitude != null,
        holidays_on:          app.Calendar?.isConfigured() ?? false,
    };
}

/**
 * Is this something the network check may ping — an IP address and nothing
 * else? `health.gateway` is typed by hand, and the probe once reached a shell,
 * so `1.1.1.1; <anything>` ran as the service account. Asked at save
 * (Config.write) and again at use (HealthMonitor), since config.json can be
 * edited by hand.
 */
export function isGatewayAddress(value) {
    return typeof value === 'string' && net.isIP(value) !== 0;
}

/**
 * Is this a zone the runtime can actually keep time in?
 *
 * Asked by construction rather than against Intl.supportedValuesOf(): the list
 * omits links (US/Eastern, Europe/Kiev) that the formatter accepts perfectly
 * well, and refusing a zone a config.json already carries would be the wrong
 * answer to a question nobody asked.
 */
export function isValidTimezone(zone) {
    if (typeof zone !== 'string' || zone.trim() === '') return false;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

/**
 * Put the server's zone into effect for this process.
 *
 * ⚠ AN INVALID ZONE MUST NOT BE APPLIED. Node falls back to UTC for a TZ it
 * cannot parse, and a scheduler silently running five hours out is far worse
 * than one running on the host's zone — every Do fires, at the wrong time, with
 * nothing anywhere reporting a fault. Config.write() refuses to persist one, so
 * this guard covers the config.json that was edited by hand.
 *
 * Called once at boot, before anything arms a fire time. A LATER change comes
 * back through here via a restart rather than by reassigning TZ underneath a
 * scheduler that has already computed its next instants.
 *
 * @returns {string} the zone now in effect
 */
export function applyTimezone(zone, { warn = console.warn } = {}) {
    if (zone == null || String(zone).trim() === '') return currentTimezone();

    if (!isValidTimezone(zone)) {
        warn(`WARN: config.location.timezone "${zone}" is not a timezone this system knows — `
            + `keeping ${currentTimezone()}`);
        return currentTimezone();
    }

    process.env.TZ = zone;
    return zone;
}

/**
 * True when the command line or the environment is forcing DEBUG logging on.
 *
 * ★ ONE computation, read in two places: Server.js ORs it with the
 * `logging.debug` setting at boot, and SYSTEM_CONFIG_GET ships it so the System
 * Settings page can disable its toggle and say what is overriding it. Written out
 * twice it would drift, and the drift is invisible — the page would show a live
 * switch that the next restart ignores.
 *
 * The environment can only force debug ON. `--debug` is for a hand-started
 * process and DEBUG=1 for a unit file; both exist to reach a server whose UI
 * cannot be, so neither may be used to switch the setting off.
 */
export function isDebugForced() {
    return process.argv.slice(2).includes('--debug')
        || ['1', 'true', 'yes', 'on'].includes(String(process.env.DEBUG).toLowerCase());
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
 * ★ Driven by the SAME `requiredWhen` the boot path uses, so "this secret is
 * required" is declared once. When the save guard and the boot check derive
 * that separately they eventually disagree, and the disagreement is always
 * discovered the same way: a server that will not start.
 *
 * Judged on the MERGED section — the patch over the live config — because the
 * question is what the config will look like AFTER this save, not what the user
 * happened to retype.
 */
export function unbootableSections(patch, live_config = {}, env = process.env) {
    const supplied = new Set(secretsInPatch(patch).map(Secret => Secret.env_key));

    return RUNTIME_SECRETS.filter(({ section, env_key, requiredWhen }) => {
        // ⚠ Only sections THIS SAVE TOUCHES. A pre-existing problem elsewhere is
        // not this save's business, and refusing on it would lock the user out
        // of fixing anything at all — including the thing that is wrong.
        if (!Object.prototype.hasOwnProperty.call(patch ?? {}, section)) return false;

        const merged = { ...live_config?.[section], ...patch?.[section] };
        return requiredWhen(merged) && !supplied.has(env_key) && !env[env_key];
    });
}

/**
 * Does a patch carry a key named `__proto__` anywhere?
 *
 * ★★ The refusals in write() ask whether a section HAS a key, and one hidden in
 * `__proto__` it does not have — but _deepMerge assigning it makes it the
 * section's prototype, and the setting then reads as if it were there. That
 * moved the mail server a stored password is sent to, past secretsRedirected.
 */
function _hidesPrototype(value) {
    if (value === null || typeof value !== 'object') return false;
    if (Object.hasOwn(value, '__proto__')) return true;
    return Object.values(value).some(_hidesPrototype);
}

export class Config {
    constructor(App) {
        this.App = App;
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * @param {object}   patch
     * @param {object}   [options]
     * @param {Function} [options.beforeMerge] - runs once every refusal below
     *        has passed and before anything is written: switching a protocol
     *        off forgets its devices there (SYSTEM_CONFIG_SET), so a save that
     *        is refused for some other reason forgets nothing.
     * @param {boolean}  [options.keep_running] - never restart for this save
     */
    async write(patch, { beforeMerge = null, keep_running = false } = {}) {
        // ⚠ EVERY refusal below runs BEFORE the merge, so a rejected save leaves
        // the live config untouched and in step with what is on disk.
        //
        // ★ These guards exist because a save that cannot boot is unrecoverable
        // FROM THE APP: the settings page is served by the process the bad value
        // stops from starting, so the only way back is a text editor over SSH.
        // Refuse while something is still running to say why.
        if (_hidesPrototype(patch)) {
            throw new Error('A setting cannot be named "__proto__".');
        }

        const unbootable = unbootableSections(patch, this.App.config);
        if (unbootable.length > 0) {
            const { section, env_key } = unbootable[0];
            throw new Error(
                `Cannot enable ${section}: ${env_key} is not set. `
                + 'Enter the secret and save again.');
        }

        // Set by hand in config.json only — see remoteAccessOffered.
        if (patch?.remote_access && Object.hasOwn(patch.remote_access, 'offered')) {
            throw new Error('remote_access.offered can only be set by editing config.json on the server.');
        }

        const bad_port = portProblems(patch)[0];
        if (bad_port) {
            throw new Error(_PORT_MESSAGE[bad_port.reason](bad_port.key, patch[bad_port.key]));
        }

        const redirected = secretsRedirected(patch, this.App.config)[0];
        if (redirected) throw new Error(redirected.retype);

        // ★ Same doctrine as the two guards above, and for the same reason: a
        // timezone change restarts the server (see needsRestart below), and a
        // zone Node cannot parse boots the scheduler into UTC. Nothing reports
        // that — every Do still fires, just at the wrong hour — so the only
        // place it can be caught is here, before it is persisted.
        const wanted_gateway = patch?.health?.gateway;
        if (wanted_gateway != null && !isGatewayAddress(wanted_gateway)) {
            throw new Error(
                `"${wanted_gateway}" is not an IP address. `
                + 'Type the gateway\'s address, or leave it blank to detect it.');
        }

        // A speaker's device name goes to `aplay`, which will write a file or
        // run a command for a name that is not an address — see isOutputDevice.
        const Outputs_   = Array.isArray(patch?.audio_devices) ? patch.audio_devices : [];
        const bad_output = Outputs_.find(Device_ =>
            Device_?.alsa_device != null && !isOutputDevice(Device_.alsa_device));
        if (bad_output) {
            throw new Error(
                `"${bad_output.alsa_device}" is not a sound output. `
                + 'Add speakers on the Speakers card.');
        }

        // The server name goes under every phone's icon (shared/Manifest.js).
        const wanted_name = patch?.server_name;
        if (!isValidServerName(wanted_name)) {
            throw new Error(
                `A server name can be at most ${SERVER_NAME_MAX} characters, with no line breaks.`);
        }

        const wanted_tz = patch?.location?.timezone;
        if (wanted_tz != null && !isValidTimezone(wanted_tz)) {
            throw new Error(
                `"${wanted_tz}" is not a timezone this system knows. `
                + 'Pick one from the list.');
        }

        // Read BEFORE the merge below overwrites the live config with the patch:
        // afterwards there is nothing left to compare the new zone against, and
        // process.env.TZ is the only record of what is actually in effect.
        // keep_running: an adapter recording its own state, not a person changing a
        // setting. It already acts on the value, and a pairing would die mid-way.
        const needsRestart = !keep_running && patchRestarts(patch, currentTimezone());
        // Refused before anything is written: restart() below would refuse too,
        // with the setting already saved and waiting for a restart.
        if (needsRestart) this.App.ServerUpdate?.refuseWhileBusy();

        // Occupancy is asked separately because it is I/O and it is about OTHER
        // processes, not about the number being sane. Only a port this save
        // actually changes is tested — re-saving the current one would collide
        // with the server doing the asking.
        for (const key of PORT_KEYS) {
            if (!Object.prototype.hasOwnProperty.call(patch ?? {}, key)) continue;
            if (patch[key] === this.App.config?.[key]) continue;
            await assertBindable(patch[key]);
        }

        if (beforeMerge) await beforeMerge();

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

        // Which saves restart is shared/ConfigRestart.js — the settings pages
        // warn by the same rule. A zone change restarts because Node caches
        // the zone: a restart re-enters applyTimezone() at boot with
        // everything downstream of it computed fresh.
        if (needsRestart) {
            await this.restart({ reason: 'settings' });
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
     * stopped, so every restart-class config save silently took the server
     * offline until someone noticed and started it by hand.
     *
     * The exit code and the unit's Restart= policy are ONE decision living in
     * two files (deploy/systemd/steadyfire-server.service.template). Changing
     * either alone reintroduces the outage. Exiting non-zero to force a restart
     * is not the fix: it would log a clean reconfigure as a crash and count
     * against systemd's start-limit burst.
     *
     * Run under something other than systemd (a bare `node Server.js`), this
     * exits and stays exited — correct, because there is nothing to restart it.
     *
     * ★ ONCE. A second request while one is under way — two Saves in a row, a
     * radio change during a save — would run the whole shutdown twice at once.
     *
     * @param {{reason: string, by?: object}} Why  for the event log
     */
    async restart(Why) {
        if (this._restarting) return;
        // An update restarts the server itself, and a restart in the middle of
        // it is counted against the new version (ServerUpdate.refuseWhileBusy).
        this.App.ServerUpdate?.refuseWhileBusy();
        this._restarting = true;
        this.App.ServerEvents?.stopping(Why);

        log(this.App, 'INFO', 'Config', 'Restarting server...');
        // ★ Shut down rather than just exit: Matter's store is open in this process,
        // and the time limit is there because a restart must never hang on it.
        setTimeout(async () => {
            setTimeout(() => process.exit(0), _RESTART_SHUTDOWN_LIMIT_MS).unref();
            try {
                await this.App.shutdown();
            } catch (error) {
                console.error('ERROR: Shutdown error:', error.message);
            }
            process.exit(0);
        }, 500);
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
     *
     * ★ `discovery.enabled` became the Feature `features.discovery` (2026-11-25).
     * Absent reads ON, so only an old `false` needs carrying — dropping it
     * instead would quietly start scanning in a house that had turned it off.
     * `update_check.enabled` became `features.update_check` (2026-12-16) the
     * same way, for the same reason: it would start asking GitHub.
     *
     * ★ The `features.backup` switch is gone (2026-12-20). An old `false` over a
     * chosen disk becomes a schedule with no day picked, which is how backups
     * are paused (Backup.paused): dropped alone, the server would start writing
     * to that disk every night again. The disk and the time are kept.
     *
     * ★ `backup.target`, the one disk, became the first of `backup.disks`
     * (2026-12-27). Backup._completeDisks gives it a name, and its last good
     * backup from the run history, which cannot be read yet.
     */
    async upgradeLegacyKeys() {
        const cfg     = this.App.config;
        const retired = ['offline_policy', 'severity_routing']
            .filter(key => Object.prototype.hasOwnProperty.call(cfg, key));
        const discovery_moved = this._isPlainObject(cfg.discovery)
            && Object.prototype.hasOwnProperty.call(cfg.discovery, 'enabled');
        const update_check_moved = this._isPlainObject(cfg.update_check)
            && Object.prototype.hasOwnProperty.call(cfg.update_check, 'enabled');
        const backup_switch = this._isPlainObject(cfg.features)
            && Object.prototype.hasOwnProperty.call(cfg.features, 'backup');
        const backup_target = this._isPlainObject(cfg.backup)
            && Object.prototype.hasOwnProperty.call(cfg.backup, 'target');
        const backup_paused = backup_switch && cfg.features.backup === false && !!cfg.backup?.target;
        // Each protocol's own retired settings. Every one is asked: the edit IS
        // the question, so this must not stop at the first.
        const protocols = (this.App.SwitchableAdapters ?? [])
            .filter(Class => Class.upgradeConfig(cfg))
            .map(Class => Class.PROTOCOL);
        if (retired.length === 0 && !discovery_moved && !update_check_moved && !backup_switch
            && !backup_target && protocols.length === 0) return;

        // write() serializes this.App.config wholesale, so deleting the keys from
        // the live object before the write is what removes them from disk.
        for (const key of retired) delete cfg[key];
        if (discovery_moved) {
            if (cfg.discovery.enabled === false) {
                cfg.features = { ...(cfg.features ?? {}), discovery: false };
            }
            delete cfg.discovery.enabled;
        }
        if (update_check_moved) {
            if (cfg.update_check.enabled === false) {
                cfg.features = { ...(cfg.features ?? {}), update_check: false };
            }
            delete cfg.update_check.enabled;
            // Left holding nothing (no repo override), the section goes too.
            if (Object.keys(cfg.update_check).length === 0) delete cfg.update_check;
        }
        if (backup_paused) {
            const spec = parseSpec(cfg.backup.time_spec) ?? BACKUP_TIME_SPEC_DEFAULT;
            cfg.backup.time_spec = { ...spec, days: [] };
        }
        if (backup_switch) delete cfg.features.backup;
        if (backup_target) {
            const { target } = cfg.backup;
            if (target?.ptuuid) {
                cfg.backup.disks = [
                    { ...target, id: target.ptuuid, name: target.label, chosen_at: target.chosen_at ?? null },
                    ...(cfg.backup.disks ?? []),
                ];
            }
            delete cfg.backup.target;
        }
        await this.write({});

        if (retired.length > 0) {
            log(this.App, 'INFO', 'Config',
                `Removed retired config.json key(s): ${retired.join(', ')} — `
                + 'delivery is now stated by a routine\'s actions');
        }
        if (discovery_moved) {
            log(this.App, 'INFO', 'Config',
                'Moved discovery.enabled to features.discovery');
        }
        if (update_check_moved) {
            log(this.App, 'INFO', 'Config',
                'Moved update_check.enabled to features.update_check');
        }
        if (backup_switch) {
            log(this.App, 'INFO', 'Config', backup_paused
                ? 'Removed features.backup — backups were switched off, so no backup day is picked now'
                : 'Removed features.backup — the Backup card no longer needs a switch');
        }
        if (backup_target) {
            log(this.App, 'INFO', 'Config', 'Moved backup.target to the list backup.disks');
        }
        if (protocols.length > 0) {
            log(this.App, 'INFO', 'Config',
                `Removed a retired default setting: ${protocols.join(', ')}`);
        }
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
            // Armed sun-relative fire times were computed with the old
            // coordinates — recompute them all. A timezone change in the same
            // section is answered by the restart in write() instead; this pass
            // still runs and is simply superseded by it.
            await this.App.rearmClockDriven?.();
            reloaded.push('location');
        }

        if (Object.prototype.hasOwnProperty.call(patch, 'holiday_sets')) {
            // Enabled holiday sets changed — drop the computed cache so the new
            // union resolves, then re-arm everything that counts a holiday.
            await this.App.Calendar?.reload();
            await this.App.rearmClockDriven?.();
            reloaded.push('holiday_sets');
        }

        // The backup schedule: re-arm, or disarm, at once rather than at the
        // next edge.
        if (patch.backup) {
            this.App.Backup?.rearm();
            reloaded.push('backup');
        }

        // The nightly upkeep's own time follows the OS updates' switch (a
        // feature) and their time.
        if (patch.os_updates || patch.features) {
            this.App.Upkeep?.rearm();
            reloaded.push('upkeep');
        }

        if (patch.health) {
            this.App.Health?.reload();
            reloaded.push('health');
        }

        if (patch.telemetry) {
            this.App.TelemetryPoller?.reload();
            reloaded.push('telemetry');
        }

        // The scan interval, or the Features switch that turns scanning off.
        if (patch.discovery || patch.features) {
            this.App.Discovery?.reload();
            reloaded.push('discovery');
        }

        // The Features switch that turns the daily update check off.
        if (patch.features) {
            this.App.UpdateCheck?.reload();
            reloaded.push('update_check');
        }

        if (patch.offline_recheck) {
            this.App.SyncService?.reloadOfflineRecheck();
            reloaded.push('offline_recheck');
        }

        if (patch.maintenance) {
            this.App.Maintenance?.reload();
            reloaded.push('maintenance');
        }

        // ★ Applied LIVE, and `logging` is deliberately not a RESTART_KEY: the
        // whole point of the switch is to watch what the server is doing right
        // now, and a restart to reach that both loses the moment and takes the
        // server down for it.
        //
        // ⚠ The env var still wins. isDebugForced() is ORed back in so saving
        // `false` on a box started with DEBUG=1 cannot half-apply — the page
        // reports that state rather than offering the switch.
        if (patch.logging) {
            setDebug(isDebugForced() || this.App.config.logging?.debug === true);
            // A protocol library with a log level of its own follows the switch.
            for (const Adapter of this.App.Adapters) Adapter.applyDebug();
            reloaded.push('logging');
        }

        // ⚠ AN AUDIO OUTPUT IS A SERVICE NOW, not just a row read at call time.
        // This list used to name audio_devices among the keys needing no reinit,
        // and that was true while Notification was the only reader. The Local
        // adapter turned each output into an ANNUNCIATOR endpoint, so adding or
        // removing one changes which services this host has — and only a sync
        // notices. Without this, deleting a speaker left its card and its cid in
        // place until someone restarted the server, and a newly scanned one had
        // no service until the same restart.
        //
        // A full sync of Local is cheap by construction: one node, one endpoint
        // per configured output, nothing on a wire. Device.js then deletes the
        // device_service rows whose endpoints disappeared.
        if (Object.prototype.hasOwnProperty.call(patch, 'audio_devices') && this.App.Local) {
            await this.App.SyncService?.syncAdapter(this.App.Local);
            reloaded.push('audio_devices');
        }

        // ★ sounds_dir NOW DECIDES WHAT THE SOUND LIST CONTAINS. It used to be
        // read at call time and needed no reinit; since the directory replaced
        // the sound_library table, the list is SCANNED into App.Sound
        // and pointing the key somewhere else leaves every sound in the picker
        // naming a file that is no longer there. Same shape as the audio_devices
        // case above: a config key that used to be a value read on demand became
        // one that defines a set.
        if (Object.prototype.hasOwnProperty.call(patch, 'sounds_dir') && this.App.Notification) {
            await this.App.Sound?.load();
            reloaded.push('sounds_dir');
        }

        // Read by every client, so a save has to reach the ones already
        // connected — otherwise it lands on each phone only at its next
        // reconnect. The timezone needs no broadcast here: changing it restarts.
        // `routines` carries the Repeat limits every editor checks against;
        // `server_name` is the name every header shows. `location` is whether a
        // home location is set at all (home_location_set); `holiday_sets` is
        // whether any holidays are on (holidays_on).
        const siteKeys = ['swipe_cancel_seconds', 'swipe_hold_ms', 'toggle_hold_ms', 'features', 'routines', 'organizer', 'server_name', 'location', 'holiday_sets']
            .filter(k => Object.prototype.hasOwnProperty.call(patch, k));
        if (siteKeys.length > 0) {
            this.App.broadcastEvent(EVENTS.SITE_SETTINGS_CHANGED, siteSettings(this.App));
            reloaded.push(...siteKeys);
        }

        // piper_model, session, login,
        // notification_defaults.repeat_suppress_seconds / .run_failed_remind_hours,
        // event_log.coalesce_window_ms, state_verification_hold_seconds,
        // reboot_settle_seconds — read at call time, no reinit needed.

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

    // ★ A `time_spec` is ONE value, replaced whole. Its optional keys mean
    // something by their ABSENCE (no `days` = every day), and a merge cannot
    // remove a key — saving "every day" over two weekdays kept the two.
    _deepMerge(target, source) {
        for (const key of Object.keys(source)) {
            const src_val = source[key];
            const tgt_val = target[key];

            if (key !== 'time_spec' && this._isPlainObject(src_val) && this._isPlainObject(tgt_val)) {
                this._deepMerge(tgt_val, src_val);
            } else {
                target[key] = src_val;
            }
        }
        return target;
    }
}
