// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// THE NETWORK MAP
// ============================================================================
// Every device, placed under what it reaches this server through: the Thread
// mesh, the Wi-Fi access point, a wire, a bridge, or a hub by way of a vendor's
// cloud. The System Monitor's Network card draws it; the System card counts it.
//
// ONE classification, two readers. `deviceConnections` is the only place a
// device is given a connection, so the count on the System card and the group a
// filter chip hides on the map cannot disagree.
//
// What is protocol-neutral lives here — the server at the centre, a bridged
// device hanging off its bridge, names, online state. Everything a protocol
// knows about its own radios is its adapter's `networkSegment()`.
//
// Built from the TABLES, so a device that is offline or no longer indexed is
// still on the map, outlined as not answering — the same existence rule the
// System Monitor inventory follows.
// ============================================================================

import { cidName } from '../../../shared/Utils.js';

// The map's centre. Reserved: an adapter links to it, and adds to it only that
// this server is a border router.
export const SERVER_ID = 'server';

// The house's own network — its router and Wi-Fi, one node because nothing
// reports them as separate boxes (user decision). Reserved like the server:
// every protocol that reaches us over the LAN hangs off it, and so does the
// internet, because the internet is reached through it. Removed from the
// picture by the client when nothing shown hangs off it.
export const LAN_ID = 'lan';

/**
 * Every device with its protocol, its connection, and what a segment needs to
 * place it.
 *
 * A BRIDGED device is 'bridged' whatever its bridge runs on — it is not a
 * device of that protocol, it only reaches us through one. Every other device
 * is classified by its adapter (connectionOf); null when the adapter is absent
 * or cannot say.
 *
 * @param {object} app
 * @returns {Promise<object[]>}
 */
export async function deviceConnections(app) {
    const rows = await app.Database.all(
        `SELECT d.device_cid, d.node_cid, d.bridge_cid,
                n.protocol, n.node_id, n.hardware_id, n.last_gateway_id, n.last_wifi_rssi,
                (SELECT COUNT(*) FROM device_service ds WHERE ds.device_cid = d.device_cid) AS services,
                (SELECT ds.endpoint_cid FROM device_service ds WHERE ds.device_cid = d.device_cid
                  ORDER BY ds.sort LIMIT 1) AS first_endpoint_cid
           FROM device d
           JOIN node n ON n.node_cid = d.node_cid`
    );
    for (const row of rows) {
        row.services   = Number(row.services);
        row.connection = row.bridge_cid
            ? 'bridged'
            : (app.adapterFor(row.protocol)?.connectionOf(row) ?? null);
    }
    return rows;
}

/**
 * The whole network, as nodes and links.
 *
 * Thread comes from the last mesh walk (the caller walks first when asked to);
 * everything else is read as it stands.
 *
 * @param {object} app
 * @returns {Promise<{nodes: object[], links: object[]}>}
 *   nodes  { id, name, role, infra, protocol, connection, online, sleepy,
 *            open_cid, detail, count }
 *            role: 'server' | 'access_point' | 'cloud' | 'border_router' |
 *                  'router' | 'end_device' | 'hub' | 'bridge' | 'device'
 *            infra: equipment the devices hang off rather than a device — a
 *                  filter never hides it directly, it goes when nothing it
 *                  carries is left
 *            border_router: { network } on the server, when it is one itself
 *            count: this many devices that are not ours, drawn as one node
 *   links  { from, to, kind, radio, rssi, quality, measured, readings, placement }
 *            measured: false for a connection nobody reports a signal for —
 *                  drawn plainly, never as a weak link
 *            placement: false for a link that is drawn but does not decide
 *                  where a node sits — a YoLink hub's own Wi-Fi or wire,
 *                  beside the cloud path its commands actually take
 */
export async function networkMap(app) {
    const Rows_ = await deviceConnections(app);

    const nodes = new Map([
        [SERVER_ID, { id: SERVER_ID, role: 'server', infra: true }],
        [LAN_ID,    { id: LAN_ID, role: 'access_point', infra: true, online: true }],
    ]);
    const links = new Map();
    const addLink = L => {
        if (!L.from || !L.to) return;
        links.set(`${L.from}|${L.to}`, {
            kind: null, radio: null, rssi: null, quality: null, measured: false, readings: [], placement: true, ...L,
        });
    };
    addLink({ from: SERVER_ID, to: LAN_ID, kind: 'lan' });

    for (const Row of Rows_) {
        const Node = app.DeviceService?.getNode(Row.node_cid);
        nodes.set(Row.device_cid, {
            id:         Row.device_cid,
            name:       await cidName(app, Row.device_cid),
            role:       'device',
            infra:      false,
            protocol:   Row.protocol,
            connection: Row.connection,
            online:     !!Node?.isAvailable(),
            sleepy:     false,
            open_cid:   Row.first_endpoint_cid ?? Row.node_cid,
        });
    }

    // A bridge carries its bridged devices; nothing reports how well.
    for (const Row of Rows_) {
        if (!Row.bridge_cid) continue;
        if (nodes.has(Row.bridge_cid)) nodes.get(Row.bridge_cid).role = 'bridge';
        addLink({ from: Row.bridge_cid, to: Row.device_cid, kind: 'bridged' });
    }

    // Each protocol places its own. An adapter that is configured off still has
    // devices in the table; they hang off the server, unmeasured, rather than
    // vanish from a map of what the server has.
    const By_Protocol_ = new Map();
    for (const Row of Rows_) {
        if (Row.bridge_cid) continue;
        if (!By_Protocol_.has(Row.protocol)) By_Protocol_.set(Row.protocol, []);
        By_Protocol_.get(Row.protocol).push(Row);
    }
    for (const [protocol, Protocol_Rows_] of By_Protocol_) {
        const Segment = app.adapterFor(protocol)?.networkSegment(Protocol_Rows_)
            ?? { nodes: [], devices: {}, links: Protocol_Rows_.map(Row => ({ from: SERVER_ID, to: Row.device_cid, kind: Row.connection })) };

        // A node two protocols share (the LAN) gathers what each knows of it.
        for (const Node of Segment.nodes ?? []) {
            if (nodes.has(Node.id)) Object.assign(nodes.get(Node.id), Node);
            else nodes.set(Node.id, { infra: true, online: true, sleepy: false, ...Node });
        }
        for (const [device_cid, Fields] of Object.entries(Segment.devices ?? {})) {
            if (nodes.has(device_cid)) Object.assign(nodes.get(device_cid), Fields);
        }
        for (const L of Segment.links ?? []) addLink(L);
    }

    return { nodes: [...nodes.values()], links: [...links.values()] };
}
