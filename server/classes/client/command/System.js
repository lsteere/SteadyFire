// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { CommandError, actingPerson, getLatestRelease, isNewerVersion, requireParams } from './_shared.js';
import { cidName, log, personName } from '../../../../shared/Utils.js';
import { REPO } from '../../../../shared/Brand.js';
import { inventoryCounts, inventoryList } from '../../monitor/Inventory.js';
import { runningJobs } from '../../monitor/Jobs.js';
import { networkMap, deviceConnections } from '../../domain/NetworkMap.js';

// Protocols with a mesh this server can map. DERIVED from the adapters, never a
// list: one that gains the ability joins by answering can_map_mesh.
function meshProtocols(app) {
    return [...new Set(Object.values(app.DeviceService?.getAllNodes() ?? {}).map(N => N.protocol))]
        .filter(protocol => app.adapterFor(protocol)?.can_map_mesh)
        .sort();
}

// The adapter that chooses `protocol`'s network, or a refusal a person can read.
function networkAdapter(app, protocol) {
    const adapter = protocol ? app.adapterFor(protocol) : null;
    if (!adapter?.can_choose_network) {
        throw new CommandError(ERRORS.INVALID_OPERATION,
            `${protocol ?? 'That protocol'} has no network of its own to choose.`);
    }
    return adapter;
}

// A Move all's devices by name, for the card: the one moving now, the one it
// stopped at, and the offline ones it left out.
async function nameMoveAll(app, Job) {
    if (!Job) return Job;
    if (Job.current) Job.current_name = await cidName(app, Job.current);
    if (Job.failed)  Job.failed.name  = await cidName(app, Job.failed.node_cid);
    Job.skipped_names = await Promise.all(Job.skipped.map(cid => cidName(app, cid)));
    return Job;
}

// Per protocol that chooses its network, our devices that are not on the
// chosen one — for Current Issues. A second network in the house is not an
// issue by itself (the Thread card lists it); only our devices on it are, and
// not one on its way over, which is what somebody just asked for.
// Only what is already held (the node caches): this rides the status poll, so
// it never browses or asks a border router.
// ★ A device acknowledged on Home (DEVICE_ACK_NETWORK) is left out while it is
// still on the network it was acknowledged on (node.network_acked).
async function networkStatus(app) {
    const Nodes_ = Object.values(app.DeviceService?.getAllNodes() ?? {});
    const Acked_ = new Map((await app.Database.all(
        `SELECT node_cid, network_acked FROM node WHERE network_acked IS NOT NULL`))
        .map(Row => [Row.node_cid, Row.network_acked]));
    const Out_ = [];
    for (const protocol of [...new Set(Nodes_.map(N => N.protocol))].sort()) {
        const adapter = app.adapterFor(protocol);
        if (!adapter?.can_choose_network || !adapter.selectedNetwork()) continue;

        const elsewhere = Nodes_
            .filter(N => {
                if (N.protocol !== protocol) return false;
                const Network_ = adapter.networkOf(N.node_id);
                return Network_?.selected === false && !Network_.moving
                    && Acked_.get(N.node_cid) !== Network_.network_id;
            })
            .map(N => N.node_cid);
        if (elsewhere.length === 0) continue;
        Out_.push({
            protocol,
            // The adapter's, never the last mesh map's: there is no map until the
            // first walk after a start, and the card said "Matter network".
            technology: adapter.network_technology,
            elsewhere,
        });
    }
    return Out_;
}

// What the server has, for the System card: devices and services per protocol
// and connection. The classification is NetworkMap's, so these rows are the
// map's filter groups.
async function deviceCounts(app) {
    const groups = new Map();
    for (const Row of await deviceConnections(app)) {
        const key = `${Row.protocol}|${Row.connection}`;
        const Group_ = groups.get(key) ?? { protocol: Row.protocol, connection: Row.connection, devices: 0, services: 0 };
        Group_.devices  += 1;
        Group_.services += Row.services;
        groups.set(key, Group_);
    }

    // Protocol by name; within one, the largest first and bridged last.
    return [...groups.values()].sort((a, b) =>
        a.protocol.localeCompare(b.protocol)
        || (a.connection === 'bridged') - (b.connection === 'bridged')
        || b.devices - a.devices);
}

// Client crash reports a person may file per hour. A real crash is a handful;
// beyond this it is a loop, and the first few already say what it is.
const _CLIENT_ERRORS_PER_HOUR = 30;
const _CLIENT_ERROR_WINDOW_MS = 60 * 60 * 1000;
const _CLIENT_ERROR_COUNTS    = new Map();   // user_id → { since, count }

function _clientErrorAllowed(app, user) {
    const now     = Date.now();
    let Count_    = _CLIENT_ERROR_COUNTS.get(user.user_id);
    if (!Count_ || now - Count_.since > _CLIENT_ERROR_WINDOW_MS) {
        Count_ = { since: now, count: 0 };
        _CLIENT_ERROR_COUNTS.set(user.user_id, Count_);
    }
    Count_.count += 1;
    if (Count_.count === _CLIENT_ERRORS_PER_HOUR + 1) {
        log(app, 'WARN', 'Client', `More than ${_CLIENT_ERRORS_PER_HOUR} crash reports this hour from ` +
            `${actingPerson(user)?.name ?? 'unknown'} — the rest of the hour's are dropped`);
    }
    return Count_.count <= _CLIENT_ERRORS_PER_HOUR;
}

// ============================================================================
// SYSTEM HANDLERS — ping, status
// ============================================================================

export function systemHandlers(app) {
    return {

        [COMMANDS.SYSTEM_PING]: async (_params, _user) => {
            return { status: 'pong', timestamp: Date.now() };
        },

        // A client crash, into system_log. Every field is the client's word,
        // so each is clipped, and a client in a crash loop is capped per person
        // rather than allowed to fill the log.
        [COMMANDS.SYSTEM_CLIENT_ERROR]: async (params, user) => {
            requireParams(params, ['message']);
            if (!_clientErrorAllowed(app, user)) return {};
            const clip = (value, max) => (value == null ? null : String(value).slice(0, max));
            const page = clip(params.page, 200) ?? '(unknown page)';
            const who  = actingPerson(user)?.name ?? 'unknown';
            log(app, 'ERROR', 'Client', `${clip(params.kind, 20) ?? 'crash'} on ${page} for ${who}: ${clip(params.message, 500)}`, {
                stack:           clip(params.stack, 8000),
                component_stack: clip(params.component_stack, 8000),
                label:           clip(params.label, 100),
                at:              clip(params.at, 40),
                user_agent:      clip(params.user_agent, 300),
            });
            return {};
        },

        // Run the firmware sweep NOW instead of waiting for the daily one.
        //
        // The SAME pass the timer runs — not a lighter variant — so the state it
        // leaves behind is one the scheduled sweep could also have produced. A
        // separate "quick check" path would be a second definition of what an
        // update check is, and the two would answer differently the first time
        // one of them was changed.
        //
        // Returns the fresh status so the card redraws from the sweep's own
        // result rather than racing the next poll. App.Firmware collapses
        // concurrent callers, so a double-tap costs one pass.
        [COMMANDS.SYSTEM_FIRMWARE_SWEEP]: async (_params, _user) => {
            if (!app.Firmware) {
                throw new CommandError(ERRORS.COMMAND_FAILED, 'Firmware sweeps are not running');
            }
            await app.Firmware.sweep();
            return app.Firmware.getStatus();
        },

        // The whole network for the Network card (NetworkMap.js): every
        // device under what it reaches this server through.
        //
        // Only a mesh costs a walk; everything else is read as it stands. So
        // `cached` (what the page opens on) draws Thread from the last walk,
        // and without it each mappable mesh is walked first. A mesh with
        // devices that has not been walked since boot is walked even when
        // cached — an empty Thread section is not a cached answer, it is a
        // missing one. A walk that fails is reported per protocol and the map
        // is still drawn — from the last good walk, so a border router that is
        // down hides nothing else.
        [COMMANDS.SYSTEM_MESH_TOPOLOGY]: async (params, _user) => {
            const errors = [];
            for (const protocol of meshProtocols(app)) {
                const walk = !params?.cached
                    || (!app.DeviceService.getLastMesh(protocol) && app.DeviceService.hasMeshNodes(protocol));
                if (walk) {
                    try {
                        await app.DeviceService.walkMesh(protocol);
                    } catch (err) {
                        errors.push({ protocol, error: err.message });
                    }
                }
            }
            const mesh_captured_at = meshProtocols(app)
                .map(protocol => app.DeviceService.getLastMesh(protocol)?.captured_at)
                .filter(Boolean).sort().at(0) ?? null;
            return { ...await networkMap(app), mesh_captured_at, errors };
        },

        // ── Which network this server uses ──────────────────────────────────
        // `read`: what is seen and who is where. The ones below change the
        // house's network or hand out its key, so they are admin's.
        [COMMANDS.NETWORK_GET_ALL]: async (params) => {
            requireParams(params, ['protocol']);
            const Networks = await networkAdapter(app, params.protocol).getNetworks();
            for (const Node of Networks.elsewhere) Node.name = await cidName(app, Node.node_cid);
            for (const Node of Networks.needs_border_router) Node.name = await cidName(app, Node.node_cid);
            await nameMoveAll(app, Networks.move_all);
            return Networks;
        },

        [COMMANDS.NETWORK_GET_CREDENTIALS]: async (params) => {
            requireParams(params, ['protocol']);
            return { credentials: await networkAdapter(app, params.protocol).getNetworkCredentials() };
        },

        // `{ protocol, own: true }` or `{ protocol, credentials }`. Only records
        // the choice: devices and the border router are moved separately.
        [COMMANDS.NETWORK_SELECT]: async (params, user) => {
            requireParams(params, ['protocol']);
            const adapter = networkAdapter(app, params.protocol);
            const Result = await adapter.chooseNetwork({
                own:         params.own === true,
                credentials: params.credentials ?? null,
            });
            log(app, 'WARN', 'System',
                `${params.protocol} network set to ${Result.network ?? Result.network_id} by ${user?.email || user?.user_id || 'unknown'}`);
            return Result;
        },

        // The last step, once devices have moved. Refused while any still need it.
        [COMMANDS.NETWORK_SWITCH_BORDER_ROUTER]: async (params, user) => {
            requireParams(params, ['protocol']);
            const Result = await networkAdapter(app, params.protocol).switchBorderRouter();
            log(app, 'WARN', 'System',
                `${params.protocol} border router switched to ${Result.network ?? Result.network_id} by ${user?.email || user?.user_id}`);
            return Result;
        },

        // `{ protocol, name? }`. Our radio, running no network, starts one of
        // its own. Refused on a radio already on a network. Does not choose it.
        // The Wi-Fi a protocol hands each new device as it pairs. The reply is
        // what the protocol now holds, so the page draws the saved state
        // without a reload (no event announces it).
        [COMMANDS.NETWORK_SET_WIFI]: async (params, user) => {
            requireParams(params, ['protocol', 'ssid', 'password']);
            const adapter = app.adapterFor(params.protocol);
            if (!adapter?.can_onboard_wifi) {
                throw new CommandError(ERRORS.INVALID_OPERATION,
                    `${params.protocol} does not hand new devices a Wi-Fi network.`);
            }
            await adapter.setWifiCredentials(params.ssid, params.password);
            log(app, 'INFO', 'System',
                `${params.protocol} Wi-Fi for new devices set to "${params.ssid}" by ${user?.email || user?.user_id || 'unknown'}`);
            return adapter.wifiCredentials();
        },

        // ── Which radio our own border router drives (the Radio row) ────────
        // The radio in use rides on NETWORK_GET_ALL; this one looks on the LAN
        // (~2 s), so the card asks only when Change is pressed.
        [COMMANDS.NETWORK_GET_RADIOS]: async (params) => {
            requireParams(params, ['protocol']);
            return networkAdapter(app, params.protocol).getRadios();
        },

        // `{ protocol, choice }`. Asks a network radio what it is first, then
        // restarts the border router on it. A refusal is an answer
        // ({ ok: false, reason, detail }), not an error.
        [COMMANDS.NETWORK_SET_RADIO]: async (params, user) => {
            requireParams(params, ['protocol', 'choice']);
            const Result = await networkAdapter(app, params.protocol).setRadio(params.choice);
            // A refusal for devices that still need the border router names them.
            if (Result.needed) Result.names = await Promise.all(Result.needed.map(cid => cidName(app, cid)));
            log(app, Result.ok ? 'WARN' : 'INFO', 'System',
                `${params.protocol} Thread radio ${Result.ok ? (Result.changed ? 'set' : 'unchanged') : `not set (${Result.reason}: ${Result.detail})`} ` +
                `by ${user?.email || user?.user_id || 'unknown'}`);
            return Result;
        },

        // ── Move all (D20) ──────────────────────────────────────────────────
        // `device.manage`, like a single Move: it is the same move, made for
        // each device in turn. Returns at once; the card follows `move_all`.
        [COMMANDS.NETWORK_MOVE_ALL]: async (params, user) => {
            requireParams(params, ['protocol']);
            try {
                return await nameMoveAll(app, await networkAdapter(app, params.protocol).moveAllToNetwork(personName(user)));
            } catch (err) {
                if (err instanceof CommandError) throw err;
                throw new CommandError(ERRORS.COMMAND_FAILED, err.message);
            }
        },

        // Stops after the device being moved now.
        [COMMANDS.NETWORK_STOP_MOVE_ALL]: async (params, user) => {
            requireParams(params, ['protocol']);
            log(app, 'INFO', 'System', `${params.protocol} Move all stopped by ${user?.email || user?.user_id || 'unknown'}`);
            return nameMoveAll(app, networkAdapter(app, params.protocol).stopMoveAll());
        },

        // `{ protocol }`. Installs this server's own border router, where none
        // is: it changes the machine's networking, so admin's. Returns at once;
        // the card follows `install` on NETWORK_GET_ALL.
        [COMMANDS.NETWORK_INSTALL_BORDER_ROUTER]: async (params, user) => {
            requireParams(params, ['protocol']);
            try {
                return await networkAdapter(app, params.protocol).installBorderRouter(user);
            } catch (err) {
                if (err instanceof CommandError) throw err;
                throw new CommandError(ERRORS.INVALID_OPERATION, err.message);
            }
        },

        [COMMANDS.NETWORK_START]: async (params, user) => {
            requireParams(params, ['protocol']);
            const Result = await networkAdapter(app, params.protocol).startNetwork(params.name ?? null);
            log(app, 'WARN', 'System',
                `${params.protocol} border router started ${Result.network ?? Result.network_id} by ${user?.email || user?.user_id || 'unknown'}`);
            return Result;
        },

        // What this server IS — version, schema, update notice, source repo —
        // for the System Monitor's System card and the About page (version and
        // source link). Fetched once on open, NOT on
        // the SYSTEM_STATUS tick: the update notice is a GitHub round trip, and
        // getLatestRelease caches only a success, so an offline house would
        // pay a 3s timeout every 12s on Home as well.
        //
        // `read`, like system.status: About is open to every account, because
        // the AGPL s13 source link is owed to every remote user, not only
        // admins.
        [COMMANDS.SYSTEM_INFO]: async (_params, _user) => {
            // Release repo is configurable (a fork points it at its own); the
            // check can be disabled entirely via update_check.enabled = false.
            const update_check       = app.config.update_check ?? {};
            const repo               = update_check.repo ?? REPO;
            const app_latest_version = update_check.enabled === false
                ? null
                : await getLatestRelease(repo);
            return {
                app_version:          app.version ?? null,
                app_latest_version,
                app_update_available: isNewerVersion(app.version, app_latest_version),
                schema_version:       app.Migrator?.schemaVersionLabel ?? null,
                source_repo:          repo,
                device_counts:        await deviceCounts(app),
                // The database's health: its last nightly check, with the
                // size and free space read now (Maintenance.databaseReport).
                database:             await app.Maintenance?.databaseReport() ?? null,
            };
        },

        [COMMANDS.SYSTEM_STATUS]: async (_params, _user) => {
            return {
                server:           'running',
                connectedClients: app.Pwa?.getClientCount() ?? 0,
                deviceCount:      app.DeviceService?.getEndpointCount() || 0,
                // Ordered live-health states for the System Monitor strip.
                subsystems:       app.Health?.getStatus()               || [],

                // Devices with a firmware update waiting. Swept on a slow timer
                // by App.Firmware and held in memory, so this is a read of what
                // the last sweep found — never a live trip to a vendor ledger on
                // a status poll.
                firmware:         app.Firmware?.getStatus()
                                  || { count: 0, checked: false, checked_at: null, devices: [] },

                // Our devices left on another radio network. See networkStatus.
                networks:         await networkStatus(app),

                // What is running now that takes minutes — an install, a
                // backup, a Move all — for Home's In progress. See monitor/Jobs.js.
                jobs:             await runningJobs(app),

                // Set only while this system is running FROM its backup disk:
                // { copied_at }. Home shows everyone a banner — anything
                // changed after that date is not on this copy.
                backup_restored:  app.Backup?.restoredNotice() ?? null,

                // ── System Monitor inventory ────────────────────────────────
                // The summary line: how many devices are dark, how many watches
                // and routines cannot do what they say, and how many things the
                // user switched off — plus the acknowledged subset of the first.
                //
                // COUNTS ONLY. They ride SYSTEM_STATUS rather than getting their
                // own command because the strip that renders them ALREADY polls
                // this every 12s, and Home pre-fetches it and hands the result
                // down to avoid polling twice — a second command would mean a
                // second loop inside the same component and two things for Home
                // to pass.
                //
                // ★ Not ack-filtered. Home's Current Issues is the ALARM and goes
                // quiet when acknowledged; this is the INVENTORY and stays until
                // the thing is actually fixed. Filter it by ack and it becomes a
                // second ack, and the two will drift. Reporting the acked SUBSET
                // keeps ack meaningful without hiding anything.
                //
                // The DETAIL behind the counts is deliberately NOT here; it is
                // fetched on expand (SYSTEM_INVENTORY_LIST). That payload has no
                // business on a 12s loop.
                inventory:        await inventoryCounts(app),
            };
        },

        // The expansion behind the summary line — all three sections, each row
        // carrying the owner cid its link should open. Fetched on demand; see
        // SYSTEM_STATUS.
        //
        // One call, not one per group: the summary is a single expander, so
        // opening it needs everything at once and a request per group would put
        // N round trips behind one tap.
        [COMMANDS.SYSTEM_INVENTORY_LIST]: async (_params, _user) => {
            return await inventoryList(app);
        },

    };
}
