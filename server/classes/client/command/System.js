// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { CommandError, getLatestRelease, isNewerVersion } from './_shared.js';
import { cidName } from '../../../../shared/Utils.js';
import { REPO } from '../../../../shared/Brand.js';
import { inventoryCounts, inventoryList } from '../../storage/Inventory.js';
import { networkMap, deviceConnections } from '../../domain/NetworkMap.js';
import os   from 'os';
import fs   from 'fs';
import path from 'path';

// ============================================================================
// HOST RESOURCES — RAM and disk for the System card, on the SYSTEM_STATUS tick
// ============================================================================
// Bytes on the wire; the client formats them.
//
// ★ RAM "available" is os.freemem(), which on Linux is MemAvailable — what the
// kernel can hand out without swapping, page cache included. Used is
// total − available. MemFree would read a healthy Pi as nearly full, because
// Linux spends idle RAM on cache.
//
// ★ Disk is the filesystem holding the DATABASE FILE — the one whose filling up
// actually breaks the server — falling back to the working directory when the
// database is not a local file (Postgres). The figures match `df`: available
// is what this process may write, so used + available is short of total by
// the blocks reserved for root. That gap is df's too.
function hostResources(app) {
    const total     = os.totalmem();
    const available = os.freemem();
    const memory    = { total, used: total - available, available };

    const dbPath = app.Database?.config?.path;
    let disk = null;
    try {
        const s = fs.statfsSync(dbPath ? path.dirname(dbPath) : process.cwd());
        disk = {
            total:     s.blocks * s.bsize,
            used:      (s.blocks - s.bfree) * s.bsize,
            available: s.bavail * s.bsize,
        };
    } catch { /* unreadable — the card says so rather than showing zeros */ }

    return { memory, disk };
}

// Protocols with a mesh this server can map. DERIVED from the adapters, never a
// list: one that gains the ability joins by answering can_map_mesh.
function meshProtocols(app) {
    return [...new Set(Object.values(app.DeviceService?.getAllNodes() ?? {}).map(N => N.protocol))]
        .filter(protocol => app[protocol]?.can_map_mesh)
        .sort();
}

// What the house has, for the System card: devices and services per protocol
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

// ============================================================================
// SYSTEM HANDLERS — ping, status
// ============================================================================

export function systemHandlers(app) {
    return {

        [COMMANDS.SYSTEM_PING]: async (_params, _user) => {
            return { status: 'pong', timestamp: Date.now() };
        },

        [COMMANDS.SYSTEM_DUMP]: async (_params, _user) => {
            const fabric = app.Matter?.getFabric();
            const output = { fabrics: [] };

            if (fabric) {
                const Fabric_Entry = {
                    fabric_cid: fabric.fabric_cid,
                    protocol:   fabric.protocol,
                    nodes:      []
                };

                const allNodes     = app.DeviceService.getAllNodes();
                const allEndpoints = app.DeviceService.getAllEndpoints();

                const endpointsByNode = {};
                for (const [, ep] of Object.entries(allEndpoints)) {
                    const node_cid = `${ep.fabric_cid}.${ep.node_id}`;
                    if (!endpointsByNode[node_cid]) endpointsByNode[node_cid] = [];
                    endpointsByNode[node_cid].push(ep);
                }

                for (const [node_cid, node] of Object.entries(allNodes)) {
                    const Node_Entry = {
                        node_cid:     node.node_cid,
                        status:       node.status,
                        is_bridge:    node.is_bridge,
                        vendor_id:    node.vendor_id,
                        product_name: node.product_name,
                        endpoints:    []
                    };

                    for (const ep of (endpointsByNode[node_cid] || [])) {
                        Node_Entry.endpoints.push({
                            endpoint_cid:  ep.endpoint_cid,
                            display_name:  ep.getDisplayName(),
                            type_name:     ep.endpoint_type_name,
                            category:      ep.endpoint_type_category,
                        });
                    }

                    Fabric_Entry.nodes.push(Node_Entry);
                }

                output.fabrics.push(Fabric_Entry);
            }

            output.groups = Object.values(app.Group?.getAllGroups() || {}).map(g => ({
                cluster_group_cid: g.cluster_group_cid,
                name:               g.name,
                member_count:       g.members.length,
                members:            g.members
            }));

            output.active_mode  = await app.Mode?.getActiveMode()   || null;

            output.summary = {
                node_count:     app.DeviceService?.getNodeCount()     || 0,
                endpoint_count: app.DeviceService?.getEndpointCount() || 0,
                group_count:    app.Group?.getGroupCount()             || 0,
            };

            return output;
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

        // What this server IS — version, schema, update notice, source link —
        // for the System Monitor's System card. Fetched once on open, NOT on
        // the SYSTEM_STATUS tick: the update notice is a GitHub round trip, and
        // getLatestRelease caches only a success, so an offline house would
        // pay a 3s timeout every 12s on Home as well.
        //
        // `read`, like system.status: the page is open to anyone who can see
        // the Monitor, and the AGPL s13 source link is owed to every remote
        // user, not only admins.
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
            };
        },

        [COMMANDS.SYSTEM_STATUS]: async (_params, _user) => {
            const Server_Info = app.Matter?.isConnected()
                ? await app.Matter.getServerInfo()
                : null;

            return {
                server:           'running',
                matterServer:     Server_Info,
                matterConnected:  app.Matter?.isConnected()             || false,
                // BOTH transports, or the number is 0 on every production
                // install: real clients arrive on PwaServer (the origin the app
                // was served from) and only a Vite dev browser lands on
                // ClientConnector. Asking one of the two dates from when they
                // were separate classes that happened to share a method name.
                connectedClients: (app.Client?.getClientCount() ?? 0)
                                + (app.Pwa?.getClientCount()    ?? 0),
                deviceCount:      app.DeviceService?.getEndpointCount() || 0,
                fabricId:         app.Matter?.getFabricId()             || null,
                // Ordered live-health states for the System Monitor strip.
                subsystems:       app.Health?.getStatus()               || [],

                // Devices with a firmware update waiting. Swept on a slow timer
                // by App.Firmware and held in memory, so this is a read of what
                // the last sweep found — never a live trip to a vendor ledger on
                // a status poll.
                firmware:         app.Firmware?.getStatus()
                                  || { count: 0, checked: false, checked_at: null, devices: [] },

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

                // RAM and disk for the System Monitor's System card. Rides this
                // tick so the card updates with the Monitor beneath it — two
                // syscalls, nothing worth a command of its own.
                host:             hostResources(app),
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
