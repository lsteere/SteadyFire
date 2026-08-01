// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { COMMANDS } from '../../../../shared/Shared.js';
import { cidName } from '../../../../shared/Utils.js';
import { countDisabled, listDisabled } from '../../storage/Disableable.js';

// ============================================================================
// SYSTEM HANDLERS — ping, status
// ============================================================================

// Offline devices for the System Monitor inventory, read from the in-memory
// node index rather than the table — the index is what the adapters keep
// current, and a status the database has not caught up on yet would report a
// device as dark seconds after it came back.
//
// `enabled === 0` devices are excluded: out of service is not offline. Counting
// them here as well as in the disabled inventory would report one decision
// twice and make the two numbers move together for no reason a user could see.
// `acked` is derived the same way the device list derives it (migration 0007):
// the stored ack matches THIS offline episode, not merely some past one. Read
// through one query scoped to the dark nodes — usually a handful, and
// idx_event_log_target_time covers the lookup — rather than per device.
async function _offlineSummary(app) {
    const nodes = Object.values(app.DeviceService?.getAllNodes?.() ?? {});
    const dark  = nodes.filter(n => n.enabled !== 0 && n.status !== 1);
    if (dark.length === 0) return { count: 0, acked: 0, items: [] };

    const cids  = dark.map(n => n.node_cid);
    const holes = cids.map(() => '?').join(',');
    const rows  = await app.Database.all(
        `SELECT n.node_cid,
                n.importance,
                n.offline_acked_since,
                (SELECT MAX(e.timestamp) FROM event_log e
                  WHERE e.event_type = 'node_status'
                    AND e.new_value  = 'offline'
                    AND e.target_cid = n.node_cid) AS offline_since
           FROM node n
          WHERE n.node_cid IN (${holes})`,
        cids
    );

    const acked = rows.filter(r =>
        r.offline_since != null && r.offline_acked_since === r.offline_since).length;

    const importanceOf = new Map(rows.map(r => [r.node_cid, r.importance]));

    // Named HERE, through cidName — the app's one cid→readable chokepoint, and
    // the same call the offline ALERT uses to name the very same device.
    //
    // Not resolved on the client: a node cid is depth 3, and deviceFromCid()
    // returns null below depth 4 (it is built to resolve a SERVICE), so every
    // client-side attempt falls through to printing the raw cid. Rather than
    // loosen a shared helper that six other callers depend on, the name is
    // resolved where a function that already handles node cids lives. Only dark
    // devices are named, so this costs nothing on a healthy system.
    // `importance` rides along as a FACT, not a level — the same contract the
    // device list uses (Device.getAll): the server never stamps a severity, so
    // a policy edit costs a client re-render rather than a rebroadcast. The
    // strip resolves it through the shared resolver, so this list cannot drift
    // from the colour the device's own card shows.
    const items = await Promise.all(cids.map(async cid => ({
        cid,
        name:       await cidName(app, cid),
        importance: importanceOf.get(cid) ?? null,
    })));

    return { count: dark.length, acked, items };
}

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

        [COMMANDS.SYSTEM_STATUS]: async (_params, _user) => {
            const Server_Info = app.Matter?.isConnected()
                ? await app.Matter.getServerInfo()
                : null;

            return {
                server:           'running',
                matterServer:     Server_Info,
                matterConnected:  app.Matter?.isConnected()             || false,
                connectedClients: app.Client?.getClientCount()          || 0,
                deviceCount:      app.DeviceService?.getEndpointCount() || 0,
                fabricId:         app.Matter?.getFabricId()             || null,
                // Ordered live-health states for the Server Config status strip.
                subsystems:       app.Health?.getStatus()               || [],

                // ── System Monitor inventory ────────────────────────────────
                // Counts only. They ride SYSTEM_STATUS rather than getting their
                // own command because the strip that renders them ALREADY polls
                // this every 12s, and Home pre-fetches it and hands the result
                // down to avoid polling twice — a second command would mean a
                // second loop inside the same component and two things for Home
                // to pass. Seven small COUNTs and an in-memory scan is a cheaper
                // answer than that plumbing.
                //
                // The DETAIL behind each count is deliberately NOT here; it is
                // fetched on expand (SYSTEM_DISABLED_LIST). That payload has no
                // business on a 12s loop.
                disabled:         await countDisabled(app),

                // Offline devices, UNFILTERED — every device that is dark, with
                // the acknowledged ones counted separately rather than removed.
                //
                // ★ Not ack-filtered, and that is the point. Home's Current
                // Issues is the ALARM and goes quiet when acknowledged; this is
                // the INVENTORY and stays until the device actually returns.
                // Filter it by ack and it becomes a second ack, and the two
                // will drift. Reporting the acked SUBSET keeps ack meaningful
                // without hiding anything — a permanently-offline benign device
                // can't train the user to ignore a never-zero number if the
                // number that should reach zero is shown separately.
                //
                // A device the user took OUT OF SERVICE is not offline; it is
                // switched off, and it is counted above with the other things
                // the user switched off.
                offline:          await _offlineSummary(app),
            };
        },

        // The expanded detail behind one inventory count — each row carrying the
        // owner cid its link should open. Fetched on demand; see SYSTEM_STATUS.
        [COMMANDS.SYSTEM_DISABLED_LIST]: async (params, _user) => {
            return {
                items: await listDisabled(app, params?.function ?? null, params?.level ?? null),
            };
        },

    };
}
