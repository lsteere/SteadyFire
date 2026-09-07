// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SYSTEM CONFIG HANDLERS — admin-only access to config.json and .env
// ============================================================================

import { requireParams, getLatestRelease, isNewerVersion } from './_shared.js';
import { sudoersRule } from '../../Host.js';
import { currentTimezone, isValidTimezone } from '../../Config.js';
import { listAdapters, adapterPresent } from '../../Bluetooth.js';
import { isBleGap, orderGaps } from '../../../../shared/CommissionReadiness.js';
import { COMMANDS } from '../../../../shared/Shared.js';
import { log } from '../../../../shared/Utils.js';
import { NAME as BRAND, REPO } from '../../../../shared/Brand.js';
import os from 'os';
import { exec } from 'child_process';
import { promises as fsp } from 'fs';
import path from 'path';

// ot-ctl talks to otbr-agent over a local socket; if that is wedged it never
// returns at all. Bounded so the request fails instead of stranding.
const _OTCTL_TIMEOUT_MS = 10_000;

export function systemConfigHandlers(app) {
    return {

        [COMMANDS.SYSTEM_CONFIG_GET]: async (_params, user) => {
            let thread_credentials_set  = false;
            let wifi_credentials_set    = false;
            let matterjs_server_version = null;
            let matterjs_lib_version    = null;
            let wifi_ssid = null;
            try {
                const info = await app.Matter?.getServerInfo();
                thread_credentials_set  = !!info?.thread_credentials_set;
                wifi_credentials_set    = !!info?.wifi_credentials_set;
                wifi_ssid               = info?.wifi_ssid ?? null;
            } catch { /* Matter not connected — leave defaults */ }

            const server_path = app.config.matterjs_server_path;
            if (server_path) {
                // matterjs-server version: read from git tag (works for git-checkout installs)
                try {
                    matterjs_server_version = await new Promise((resolve, reject) => {
                        exec('git describe --tags --always', { cwd: server_path, timeout: 2000 },
                            (err, stdout) => err ? reject(err) : resolve(stdout.trim()));
                    });
                } catch { /* not a git repo or git unavailable */ }

                // matter.js library version: read from node_modules
                try {
                    const pkg_path = path.join(server_path, 'node_modules', '@matter', 'main', 'package.json');
                    const pkg      = JSON.parse(await fsp.readFile(pkg_path, 'utf8'));
                    matterjs_lib_version = pkg.version ?? null;
                } catch { /* path not found or unreadable */ }
            }

            // Redact the YoLink UAC secret — it persists in config.json but must
            // never be shipped to a client. Expose only whether it is set, so the
            // page can render it as a write-only field (mirrors the password flags).
            const safe_config = JSON.parse(JSON.stringify(app.config));
            const yolink_secret_is_set = !!safe_config.yolink?.uac_secret;
            if (safe_config.yolink) safe_config.yolink.uac_secret = '';

            // ★ Report the zone IN FORCE, not the one config.json happens to
            // name. Unset means "follow the host", and a card showing an empty
            // timezone on a server keeping perfectly good time would be lying
            // about the field that decides when every schedule fires. Filling
            // it here also keeps the editor's dirty check honest: the draft it
            // hydrates from equals what is running, so opening the page cannot
            // arrive pre-dirty.
            safe_config.location = { ...safe_config.location, timezone: currentTimezone() };

            // Own-app update notice — release repo is configurable, check can
            // be disabled entirely via update_check.enabled = false.
            const update_check       = app.config.update_check ?? {};
            const app_latest_version = update_check.enabled === false
                ? null
                : await getLatestRelease(update_check.repo ?? REPO);

            return {
                config: safe_config,
                // The LAN URL used to build invite / reset / deep-link emails.
                // Auto-detected at runtime (no user input) unless overridden by
                // config.invite.public_url; shown read-only on the config page.
                public_url_effective:     app.getPublicUrl(),
                email_password_is_set:    !!process.env.EMAIL_PASSWORD,
                db_password_is_set:       !!process.env.DB_PASSWORD,
                yolink_secret_is_set,
                thread_credentials_set,
                wifi_credentials_set,
                wifi_ssid,
                app_version:      app.version ?? null,
                os_user:          os.userInfo().username,
                // The one sudoers rule this install needs, composed from the
                // commands the code actually runs (Host's, plus whatever the
                // Matter adapter declares). The page prints it verbatim as the
                // repair step for any PERMISSION_DENIED, so it cannot drift
                // from what sudo is being asked to allow.
                sudoers_rule:     sudoersRule(os.userInfo().username,
                                              app.Matter?.sudoCommands?.() ?? []),
                app_latest_version,
                app_update_available: isNewerVersion(app.version, app_latest_version),
                schema_version:   app.Migrator?.schemaVersionLabel ?? null,
                matterjs_server_version,
                // The version THIS release is pegged to (tested against);
                // the update target and the basis for the "update available" prompt.
                matterjs_server_recommended_version: app.matterjsServerRecommended ?? null,
                matterjs_server_update_available: isNewerVersion(matterjs_server_version, app.matterjsServerRecommended),
                // Upstream's actual latest release — informational only; updating to
                // it (past the pegged version) is an explicit advanced action.
                matterjs_server_latest_version: await getLatestRelease('matter-js/matterjs-server'),
                matterjs_lib_version,
            };
        },

        [COMMANDS.SYSTEM_CONFIG_SET]: async (params, user) => {
            requireParams(params, ['patch']);
            await app.Config.write(params.patch);
            return {};
        },

        [COMMANDS.SYSTEM_ENV_SET]: async (params, user) => {
            requireParams(params, ['key', 'value']);
            await app.Config.writeEnv(params.key, params.value);
            return {};
        },

        // Resolve a free-text place (city / ZIP / address) to candidate
        // coordinates via OpenStreetMap Nominatim. The SERVER performs the
        // lookup, so it works even though the browser cannot use the
        // Geolocation API over plain HTTP. Returns up to 5 candidates for the
        // user to disambiguate; the chosen lat/lon is saved via CONFIG_SET.
        [COMMANDS.SYSTEM_GEOCODE]: async (params, user) => {
            requireParams(params, ['query']);
            const query = String(params.query).trim();
            if (!query) return { results: [] };

            const url = 'https://nominatim.openstreetmap.org/search'
                + `?q=${encodeURIComponent(query)}&format=jsonv2&limit=5&addressdetails=1`;
            let rows;
            try {
                const res = await fetch(url, {
                    headers: { 'User-Agent': 'auto-home-server/1.0 (home automation)' },
                    signal:  AbortSignal.timeout(8000),
                });
                if (!res.ok) throw new Error(`Geocoding service returned ${res.status}`);
                rows = await res.json();
            } catch (err) {
                if (err.name === 'TimeoutError' || err.name === 'AbortError') {
                    throw new Error('Geocoding timed out — check the server\'s internet connection');
                }
                throw new Error(`Geocoding failed: ${err.message}`);
            }

            const results = (Array.isArray(rows) ? rows : []).map(r => ({
                label:     r.display_name,
                latitude:  Math.round(parseFloat(r.lat) * 10000) / 10000,
                longitude: Math.round(parseFloat(r.lon) * 10000) / 10000,
            })).filter(r => Number.isFinite(r.latitude) && Number.isFinite(r.longitude));

            return { results };
        },

        // Resolve an IANA timezone from coordinates. The other half of the
        // question SYSTEM_GEOCODE answers, and the reason it is a SEPARATE
        // command rather than a field on that response: geocoding returns up to
        // five candidates and the user picks one, so resolving all five would be
        // four wasted round-trips — and the hand-typed lat/lon path needs this
        // without geocoding anything at all. One command, two callers.
        //
        // ★★ IT ANSWERS; IT NEVER APPLIES. The client puts the result in the
        // draft beside the coordinates and still waits for Save. Deriving the
        // zone silently whenever coordinates move would re-time every Do, curve
        // and Allow window in the house AND restart the server, because a zone
        // change is restart-class (Config.write). A coordinate nudge must not be
        // able to do that.
        //
        // ★ Open-Meteo rather than a bundled dataset, measured both ways:
        //   • Nearest-neighbour over tzdata's own zone1970.tab needs no network
        //     and no package, and scores 7/15 on known locations — those points
        //     are CITIES, not centroids, so the nearest one crosses national
        //     borders (Miami→America/Havana, Austin→America/Matamoros,
        //     Seattle→America/Vancouver). It got this house wrong by two states.
        //   • tz-lookup (the npm polygon set) is 152KB and offline, but was last
        //     published in 2019 — before America/Ciudad_Juarez existed and
        //     before Mexico abolished DST, so it is stale on exactly the
        //     boundary cases it would be consulted for.
        //   • This resolves the county-level Indiana split and tells the Navajo
        //     Nation (America/Denver, observes DST) from Phoenix (America/
        //     Phoenix, does not). No key, no registration, no package.
        [COMMANDS.SYSTEM_TIMEZONE_AT]: async (params, user) => {
            requireParams(params, ['latitude', 'longitude']);
            const lat = Number(params.latitude);
            const lon = Number(params.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)
                || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
                throw new Error('Latitude must be -90…90 and longitude -180…180');
            }

            // forecast_days=1 with no variables requested is the smallest shape
            // that still carries the resolved zone — the weather is not wanted,
            // the `timezone=auto` resolution is.
            const url = 'https://api.open-meteo.com/v1/forecast'
                + `?latitude=${lat}&longitude=${lon}&timezone=auto&forecast_days=1`;

            let body;
            try {
                const res = await fetch(url, {
                    headers: { 'User-Agent': 'auto-home-server/1.0 (home automation)' },
                    signal:  AbortSignal.timeout(8000),
                });
                if (!res.ok) throw new Error(`Timezone service returned ${res.status}`);
                body = await res.json();
            } catch (err) {
                if (err.name === 'TimeoutError' || err.name === 'AbortError') {
                    throw new Error('Timezone lookup timed out — check the server\'s internet connection');
                }
                throw new Error(`Timezone lookup failed: ${err.message}`);
            }

            // ⚠ Validated before it is handed back. A zone this runtime cannot
            // parse would be refused by Config.write anyway, but refusing it
            // here means the user never sees a suggestion they cannot save.
            const zone = body?.timezone;
            if (!isValidTimezone(zone)) {
                throw new Error('No timezone could be determined for those coordinates');
            }

            return { timezone: zone };
        },

        [COMMANDS.SYSTEM_EMAIL_TEST]: async (_params, user) => {
            if (!app.Notification._emailTransporter) {
                throw new Error('Email not configured');
            }
            const cfg = app.config.email;
            await app.Notification._emailTransporter.sendMail({
                from:    cfg.from || cfg.user,
                to:      cfg.user,
                subject: `${BRAND} SMTP Test`,
                text:    'SMTP configuration is working correctly.',
            });
            return { sent_to: cfg.user };
        },

        [COMMANDS.SYSTEM_BT_INFO_GET]: async (_params, user) => {
            // matterjs-server (sole BLE consumer) supplies the deployment paths the
            // client needs to render one-time setup instructions; null when Matter
            // is disabled. The host owns enumerating the radios themselves.
            const setup = (await app.Matter?.getBluetoothSetupInfo?.()) ?? null;

            // What is actually stopping BLE from working, read from the SAME
            // place the System Monitor pip reads. Deliberately not recomputed
            // here: the card and the pip disagreeing about Bluetooth is the
            // exact failure this whole change exists to remove, and two
            // derivations of one fact will always eventually drift.
            //
            // Sent whether or not the user has tried to save, because the worst
            // of these gaps (the server having no raw access to the radio)
            // cannot be discovered by saving — it makes discovery return empty
            // rather than fail, so nothing ever raises an error to react to.
            //
            // ★ BOTH subsystems, because REPAIRS LIVE IN ONE PLACE even though
            // reporting is split by owner. The strip files a capability gap
            // under Matter (whose middleware it is) and a dead radio under
            // Bluetooth (whose hardware it is) — but the person fixing them does
            // both on this one card, in one sitting, and sending them to two
            // screens to do it would be a worse app for a tidier model.
            const Status  = app.Health?.getStatus?.() ?? [];
            const gapsFor = key => Status.find(Row => Row.key === key)?.detail?.gaps ?? [];
            const gaps    = orderGaps([...gapsFor('bluetooth'), ...gapsFor('matter').filter(isBleGap)]);

            // Enumerated in Bluetooth.js so the picker and HealthMonitor read
            // one list. Each entry carries hci_id — the number the middleware
            // wants — so the client never has to infer it from row position.
            return { adapters: await listAdapters() ?? [], setup, gaps };
        },

        // Bluetooth is a HOST radio setting. Converge the BLE consumer(s) around
        // persisting the choice: Matter (the only consumer today) owns staging the
        // matterjs-server env and the restart, and those stay in the Matter adapter.
        // Order mirrors a single transaction — stage, persist, restart — so a
        // SETUP_REQUIRED never leaves a persisted-but-unstaged choice behind.
        // A no-op convergence when Matter is disabled: the preference is still recorded.
        [COMMANDS.SYSTEM_SET_BT_ADAPTER]: async (params, user) => {
            // An hci id (the number in `hci0`), NOT a row position — see
            // Bluetooth.parseHciAdapters. The middleware takes this verbatim.
            const adapter = parseInt(params.adapter, 10);
            if (isNaN(adapter) || adapter < 0) throw new Error('Invalid adapter id');

            // ★ Refuse an id this host does not have. Accepting one is silent:
            // matterjs-server reports bluetooth_enabled TRUE for an adapter that
            // does not exist, so the monitor goes green and discovery finds
            // nothing. `null` (cannot enumerate) is not a refusal — only a
            // definite absence is.
            if (adapterPresent(adapter, await listAdapters()) === false) {
                throw new Error(`No Bluetooth adapter hci${adapter} on this server`);
            }

            if (app.Matter?.prepareBluetoothAdapter) await app.Matter.prepareBluetoothAdapter(adapter);
            await app.Config.write({ bluetooth_adapter: adapter });
            if (app.Matter?.restartServer) await app.Matter.restartServer();
            return { success: true };
        },

        // ── System power ────────────────────────────────────────────────────
        // Three actions, three blast radii, one place to read all of them.
        //
        // Reboot and shutdown are fully attempted before they answer — see
        // Host._power for why that is not optional — so an error here is a real
        // one and success means the transition is enqueued. Restart is the
        // exception: it cannot report on itself, because the reply has to leave
        // across a socket the exit is about to close.

        [COMMANDS.SYSTEM_RESTART]: async (_params, user) => {
            // The same path a restart-class config save takes. Needs no
            // privilege: the process exits and systemd relaunches it.
            log(app, 'WARN', 'SystemConfig',
                `Server restart requested by ${user?.email || user?.user_id || 'unknown'}`);
            await app.Config.restart();
            return { success: true, action: 'restart' };
        },

        [COMMANDS.SYSTEM_REBOOT]:   async (_params, user) => app.Host.reboot(user),

        [COMMANDS.SYSTEM_SHUTDOWN]: async (_params, user) => app.Host.shutdown(user),

        [COMMANDS.SYSTEM_OTBR_DATASET_GET]: async (_params, user) => {
            const dataset = await new Promise((resolve, reject) => {
                // ⚠ `-n` AND A TIMEOUT, both for the same reason: this must fail
                // rather than hang. A plain `sudo` with no matching sudoers rule
                // sits on a password prompt nobody can answer (the reason
                // Host._sudo passes -n), and ot-ctl itself does not return when
                // otbr-agent is wedged — which is a state this deployment has
                // been in before. Either one left the promise unsettled forever,
                // stranding the request and orphaning the child; repeated calls
                // accumulated both.
                exec('sudo -n ot-ctl dataset active -x', { timeout: _OTCTL_TIMEOUT_MS }, (error, stdout, stderr) => {
                    if (error) {
                        if (error.killed || error.signal) {
                            reject(new Error(
                                `ot-ctl did not answer within ${_OTCTL_TIMEOUT_MS / 1000}s — is otbr-agent running?`));
                            return;
                        }
                        const msg = stderr || error.message || '';
                        if (msg.includes('password') || msg.includes('Permission') || msg.includes('NOPASSWD')) {
                            const err = new Error('PERMISSION_DENIED');
                            err.code  = 'PERMISSION_DENIED';
                            reject(err);
                        } else {
                            reject(new Error(msg || 'Failed to read Thread dataset'));
                        }
                        return;
                    }
                    const hex = stdout.trim().split('\n')[0].trim();
                    if (!hex || !/^[0-9a-fA-F]+$/.test(hex)) {
                        reject(new Error('Unexpected output from ot-ctl — is OTBR running?'));
                        return;
                    }
                    resolve(hex);
                });
            });
            return { dataset };
        },

        [COMMANDS.SYSTEM_PIPER_MODEL_LIST]: async (_params, user) => {
            const voices_dir = app.config.piper_voices_dir;
            if (!voices_dir) return { models: [] };
            try {
                const files = await fsp.readdir(voices_dir);
                const models = files
                    .filter(f => f.endsWith('.onnx'))
                    .map(f => ({
                        name: f.slice(0, -5).replace(/[_-]/g, ' ').trim(),
                        path: path.join(voices_dir, f),
                    }))
                    .sort((a, b) => a.name.localeCompare(b.name));
                return { models };
            } catch (err) {
                log(app, 'WARN', 'Config', `Could not read piper voices dir "${voices_dir}": ${err.message}`);
                return { models: [] };
            }
        },

        // ★ The enumeration itself belongs to AudioPlayer, which owns the host's
        // sound hardware. It is the SAME list the Local adapter checks its
        // configured outputs against, and two copies of the parse would mean the
        // picker could offer a device the adapter then reads as unplugged.
        //
        // `devices`   what ALSA reports — the Scan sheet's picklist.
        // `configured` presence for each entry ALREADY in config, so the card can
        //             mark a speaker that has gone missing.
        //
        // ⚠ `configured` IS A SEPARATE MAP, NOT A FLAG ON THE CONFIG ENTRIES.
        // That card edits `audio_devices` and saves the array straight back to
        // config.json, so anything folded into those objects would be written
        // out as if the user had set it — a derived, momentary fact persisted
        // into a settings file, wrong the moment a speaker is plugged back in.
        //
        // ★ And presence is ASKED, not re-derived. The membership test lives in
        // Local.isEndpointAvailable and nowhere else; a client-side diff of
        // `devices` against config would be a second copy of it, free to tell
        // the user a speaker is fine while the adapter has it marked missing.
        [COMMANDS.SYSTEM_APLAY_ENUMERATE]: async (_params, user) => {
            const devices = await app.Notification?.Audio?.listOutputs() ?? [];

            const Local = app.Local;
            await Local?.refreshEndpointAvailability?.().catch(() => {});
            const configured = (app.config?.audio_devices ?? []).map(Device_ => ({
                id:      Device_.id ?? Device_.alsa_device ?? null,
                present: Local ? Local.isOutputPresent(Device_.id ?? Device_.alsa_device) : true,
            }));

            return { devices, configured };
        },

    };
}
