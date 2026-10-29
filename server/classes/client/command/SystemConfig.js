// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SYSTEM CONFIG HANDLERS — admin-only access to config.json and .env
// ============================================================================

import { CommandError, requireParams, requireMatter, getLatestRelease, isNewerVersion } from './_shared.js';
import { sudoersRule } from '../../host/Host.js';
import { currentTimezone, isValidTimezone, isDebugForced, RUNTIME_SECRETS } from '../../Config.js';
import { listAdapters, findAdapter, readBlock, powerOn } from '../../host/Bluetooth.js';
import { chooseBluetoothAdapter } from '../../host/BluetoothChoice.js';
import { isBleGap, orderGaps } from '../../../../shared/CommissionReadiness.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { log } from '../../../../shared/Utils.js';
import { NAME as BRAND } from '../../../../shared/Brand.js';
import os from 'os';
import { exec } from 'child_process';
import { promises as fsp } from 'fs';
import path from 'path';

// A protocol name arrives from a client, so it is checked against the adapter
// classes before anything is asked about it.
function _requireSwitchable(app, protocol) {
    if (!app.SwitchableAdapters.some(Class => Class.PROTOCOL === protocol)) {
        throw new CommandError(ERRORS.INVALID_REQUEST, `Not a protocol that can be switched: ${protocol}`);
    }
}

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

            // Redact EVERY runtime secret — Server.js copies each one from .env
            // into the live config at boot, so all of them are sitting in
            // app.config. Only the YoLink one used to be blanked here, and the
            // SMTP and database passwords went to the page in plain text while
            // the page itself showed only *_is_set. Expose only whether each is
            // set, so the page renders a write-only field; a blank one sent
            // back on save is dropped by Config.write (withoutBlankSecrets).
            const safe_config = JSON.parse(JSON.stringify(app.config));
            const yolink_secret_is_set = !!safe_config.yolink?.uac_secret;
            for (const { section, key } of RUNTIME_SECRETS) {
                if (safe_config[section]) safe_config[section][key] = '';
            }

            // ★ Report the zone IN FORCE, not the one config.json happens to
            // name. Unset means "follow the host", and a card showing an empty
            // timezone on a server keeping perfectly good time would be lying
            // about the field that decides when every schedule fires. Filling
            // it here also keeps the editor's dirty check honest: the draft it
            // hydrates from equals what is running, so opening the page cannot
            // arrive pre-dirty.
            safe_config.location = { ...safe_config.location, timezone: currentTimezone() };

            return {
                config: safe_config,
                // The LAN URL used to build invite / reset / deep-link emails.
                // Auto-detected at runtime (no user input) unless overridden by
                // config.invite.public_url; shown read-only on the config page.
                public_url_effective:     app.getPublicUrl(),
                // ★ `logging.debug` is shipped as SAVED, not as in force — unlike
                // the timezone above, which has no stated value to be wrong
                // about. Here the environment can force debug on over a saved
                // `false`, so reporting the effective state would hydrate the
                // toggle as ON and the next save would write back a setting the
                // user never chose. The page disables the switch and names the
                // override instead.
                debug_forced_by_env:      isDebugForced(),
                email_password_is_set:    !!process.env.EMAIL_PASSWORD,
                db_password_is_set:       !!process.env.DB_PASSWORD,
                yolink_secret_is_set,
                thread_credentials_set,
                wifi_credentials_set,
                wifi_ssid,
                os_user:          os.userInfo().username,
                // The one sudoers rule this install needs, composed from the
                // commands the code actually runs (Host's, plus whatever the
                // Matter adapter declares). The page prints it verbatim as the
                // repair step for any PERMISSION_DENIED, so it cannot drift
                // from what sudo is being asked to allow.
                sudoers_rule:     sudoersRule(os.userInfo().username,
                                              app.Matter?.sudoCommands?.() ?? []),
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

        // ★ SWITCHING A PROTOCOL OFF FORGETS ITS DEVICES, in this same save.
        // Refused first if anything still uses them — the page asked
        // SYSTEM_PROTOCOL_OFF_CHECK before sending, but something may have been
        // built since. The forget runs inside Config.write, after its own
        // refusals, so a save refused for a bad port forgets nothing.
        // `unpair` asks a protocol that owns pairing to tell each device too.
        [COMMANDS.SYSTEM_CONFIG_SET]: async (params, user) => {
            requireParams(params, ['patch']);
            const switching_off = app.ProtocolSwitch.switchingOff(params.patch);
            for (const protocol of switching_off) {
                const { blockers } = await app.ProtocolSwitch.describe(protocol);
                if (blockers.length > 0) {
                    throw new CommandError(ERRORS.INVALID_OPERATION,
                        `${protocol} cannot be switched off while ${blockers.length} ` +
                        `record(s) still use its devices`);
                }
            }
            await app.Config.write(params.patch, {
                beforeMerge: async () => {
                    for (const protocol of switching_off) {
                        await app.ProtocolSwitch.forget(protocol, { unpair: params.unpair === true });
                    }
                },
            });
            return {};
        },

        // What switching a protocol off — or forgetting the devices of one that
        // is not running — involves: the records in the way, and for a protocol
        // that owns pairing, whether unpairing is possible and which devices it
        // cannot reach. See ProtocolSwitch.describe.
        [COMMANDS.SYSTEM_PROTOCOL_OFF_CHECK]: async (params, user) => {
            requireParams(params, ['protocol']);
            _requireSwitchable(app, params.protocol);
            return await app.ProtocolSwitch.describe(params.protocol);
        },

        // Forget the devices of a protocol that is NOT running — switched off
        // by hand in config.json, or switched on with no way to start. A
        // running protocol is switched off on its settings page instead, where
        // the save does this; forgetting under a running adapter would only
        // watch the next sync bring every device back.
        [COMMANDS.SYSTEM_PROTOCOL_FORGET]: async (params, user) => {
            requireParams(params, ['protocol']);
            _requireSwitchable(app, params.protocol);
            if (!app.ProtocolSwitch.downReason(params.protocol)) {
                throw new CommandError(ERRORS.INVALID_OPERATION,
                    `${params.protocol} is running — switch it off on its settings page instead`);
            }
            return await app.ProtocolSwitch.forget(params.protocol);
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

        // Bluetooth is a HOST radio setting; BluetoothChoice converges the BLE
        // consumer(s) around it. The choice is the radio's ADDRESS, never its
        // hci number — the numbers move between boots (Bluetooth.findAdapter).
        [COMMANDS.SYSTEM_SET_BT_ADAPTER]: async (params, user) => {
            if (typeof params.adapter !== 'string') throw new Error('Invalid adapter');
            await chooseBluetoothAdapter(app, params.adapter);
            return { success: true };
        },

        // Switch the radio pairing uses back on: the chosen one, or every radio
        // when none is chosen yet. rfkill's switch needs root (Host); powering
        // the controller up does not (Bluetooth.powerOn).
        //
        // ★ Answers with the radio's state READ BACK, not with "done". BlueZ can
        // take the request and still leave the radio off, and the card should
        // say what happened rather than what was asked for.
        [COMMANDS.SYSTEM_BT_POWER_ON]: async (_params, user) => {
            const adapters = await listAdapters();
            if (!adapters?.length) throw new Error('No Bluetooth adapter on this server');
            const Chosen_  = findAdapter(app.config.bluetooth_adapter ?? null, adapters);
            const Targets_ = Chosen_ ? [Chosen_] : adapters;

            const Blocks_ = await Promise.all(Targets_.map(Adapter_ => readBlock(Adapter_.hci_id)));
            if (Blocks_.some(Block_ => Block_?.hard)) {
                throw new Error('The Bluetooth radio is switched off by a hardware switch');
            }
            if (Blocks_.some(Block_ => Block_?.soft)) await app.Host.unblockBluetooth();

            for (const Adapter_ of Targets_) await powerOn(Adapter_.hci_id);

            log(app, 'INFO', 'SystemConfig',
                `Bluetooth turned on (${Targets_.map(Adapter_ => Adapter_.name).join(', ')}) by ${user?.email || user?.user_id || 'unknown'}`);

            // ★ Restart the middleware onto the radio rather than leave it to
            // notice. On the dev Pi (2026-10-25), switching the radio off and on
            // under a running matterjs-server wedged it three seconds later —
            // main thread parked in a netlink recvmsg, every Matter device
            // unreachable until systemd killed it. The cause is not pinned down;
            // a restart is ~10s of Matter and can never leave it wedged.
            if (app.Matter) await app.Matter.restartServer();

            // Read back by NUMBER: a radio blocked since boot has only now read
            // its address, so the address it was found by may not match yet.
            const After_ = await listAdapters();
            const up     = Targets_.every(Adapter_ =>
                After_?.find(Now_ => Now_.hci_id === Adapter_.hci_id)?.up === true);
            return { powered: up };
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
            requireMatter(app);
            return { dataset: await app.Matter.readThreadDataset() };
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
