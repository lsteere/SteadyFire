// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// networkLayout.js — where each node sits on the Network card's map
// ============================================================================
// A radial tree: this server in the middle, what it reaches directly on the
// first ring (the border router, the access point, a vendor's cloud), what
// those carry on the next, and so on. Each node gets a slice of the circle
// sized by how many devices hang below it, so a hub with twenty devices is not
// squeezed into the same wedge as one with none.
//
// ★ EVERY END OF A BRANCH SITS ON THE OUTER RING, however few hops it is from
// the server; only what carries something sits inside. A Wi-Fi device is one
// hop nearer than a YoLink sensor, and left on its own ring it got two thirds
// of the arc its name needs — the names in the middle of the map ran into
// each other. On one ring, every name gets the same room.
//
// The TREE is only for placement. Every link is still drawn, so two repeaters
// that hear each other are joined even when neither is the other's parent on
// the tree — which is exactly the redundancy a person looking at a mesh wants
// to see.
// ============================================================================

// Least distance between rings, in viewBox units. The labels need the room
// more than the circles do.
export const RING = 120;
// Room around the outermost nodes for their marks and the names under them:
// a mark reaches ~25 above its centre, a three-line name ~85 below it and
// ~65 to either side.
const PAD = { top: 30, bottom: 90, side: 70 };
// Arc each outermost device needs for its name. Rings move apart until every
// device has it, so a big house draws bigger rather than overlapping; the card
// scrolls the map instead of shrinking the names away.
const LEAF_ARC = 95;

// Equipment before relays before devices around any one parent, then by name,
// so the same network always draws the same way.
const _ORDER = {
    server: 0, border_router: 1, access_point: 1, cloud: 1,
    hub: 2, bridge: 2, router: 2, device: 3, end_device: 3,
};

/**
 * @param {{devices: object[], links: object[]}} Mesh
 * @returns {{positions: Map<string, {x:number, y:number}>, box: {x:number, y:number, width:number, height:number}}}
 *          positions keyed by device id; box is the viewBox that just holds
 *          them — fitted, not the full circle, so a side of the ring with
 *          nothing on it is not drawn as empty space
 */
export function layoutNetwork(Mesh) {
    const Devices_ = Mesh.devices ?? [];
    const byId = new Map(Devices_.map(D => [D.id, D]));
    const root = (Devices_.find(D => D.role === 'server') ?? Devices_.find(D => D.role === 'border_router') ?? Devices_[0])?.id;
    const positions = new Map();
    if (!root) return { positions, box: { x: -PAD.side, y: -PAD.top, width: 2 * PAD.side, height: PAD.top + PAD.bottom } };

    const neighbours = new Map(Devices_.map(D => [D.id, []]));
    for (const L of Mesh.links ?? []) {
        neighbours.get(L.from)?.push(L.to);
        neighbours.get(L.to)?.push(L.from);
    }

    // Breadth-first from the root: each device's tree parent is the
    // first one that reached it, which is its shortest path home.
    const kids  = new Map([[root, []]]);
    const depth = new Map([[root, 0]]);
    let frontier = [root];
    while (frontier.length > 0) {
        const next = [];
        for (const id of frontier) {
            for (const other of neighbours.get(id) ?? []) {
                if (depth.has(other)) continue;
                depth.set(other, depth.get(id) + 1);
                kids.get(id).push(other);
                kids.set(other, []);
                next.push(other);
            }
        }
        frontier = next;
    }

    const sortKey = id => {
        const D = byId.get(id);
        return [_ORDER[D?.role] ?? 9, (D?.name ?? id).toLowerCase()];
    };
    for (const list of kids.values()) {
        list.sort((a, b) => {
            const [ra, na] = sortKey(a), [rb, nb] = sortKey(b);
            return ra - rb || na.localeCompare(nb);
        });
    }

    const leaves = new Map();
    const countLeaves = id => {
        const n = kids.get(id).length === 0 ? 1 : kids.get(id).reduce((sum, k) => sum + countLeaves(k), 0);
        leaves.set(id, n);
        return n;
    };
    countLeaves(root);

    const maxDepth = Math.max(0, ...depth.values());
    const ring = maxDepth === 0 ? RING
        : Math.max(RING, Math.ceil(LEAF_ARC * leaves.get(root) / (2 * Math.PI * maxDepth)));

    // Rotated a quarter turn so a lone device sits ABOVE the router (SVG's y
    // grows downward) and two sit either side of it.
    const place = (id, from, to) => {
        const d = depth.get(id);
        const angle = (from + to) / 2 + Math.PI / 2;
        const r = (kids.get(id).length === 0 ? maxDepth : d) * ring;
        positions.set(id, d === 0 ? { x: 0, y: 0 } : { x: r * Math.cos(angle), y: r * Math.sin(angle) });
        let at = from;
        for (const k of kids.get(id)) {
            const span = (to - from) * leaves.get(k) / leaves.get(id);
            place(k, at, at + span);
            at += span;
        }
    };
    place(root, 0, 2 * Math.PI);

    const xs = [...positions.values()].map(P => P.x);
    const ys = [...positions.values()].map(P => P.y);
    const x = Math.min(...xs) - PAD.side, y = Math.min(...ys) - PAD.top;
    return {
        positions,
        box: { x, y, width: Math.max(...xs) + PAD.side - x, height: Math.max(...ys) + PAD.bottom - y },
    };
}

/**
 * The network with the filter applied.
 *
 * The Devices page's filter, read the same way: `filters` holds ticked
 * protocols (`p:<protocol>`) and connections (`c:<connection>`); a section
 * with nothing ticked lets everything through, one with ticks only those. A
 * radio that belongs to no protocol (another hub's, on the Thread mesh) answers
 * to the connection section only.
 *
 * Equipment is never filtered directly: it stays while it still carries a
 * shown device to the server, and goes when nothing is left beneath it. A
 * shown device whose only way to the server ran through something filtered out
 * goes too — a map of devices floating free of the server would be a picture
 * of a connection that does not exist.
 *
 * @param {{nodes: object[], links: object[]}} Network
 * @param {string[]} filters
 * @returns {{nodes: object[], links: object[]}}
 */
export function visibleNetwork(Network, filters) {
    const Ticked_ = new Set(filters);
    const anyTicked = prefix => filters.some(f => f.startsWith(prefix));
    const pass = (prefix, value) => !anyTicked(prefix) || Ticked_.has(`${prefix}${value}`);
    const shown = N => N.infra
        || ((N.protocol == null || pass('p:', N.protocol)) && pass('c:', N.connection));
    const Nodes_ = Network.nodes.filter(shown);
    const ids = new Set(Nodes_.map(N => N.id));
    const Links_ = Network.links.filter(L => ids.has(L.from) && ids.has(L.to));

    const root = Nodes_.find(N => N.role === 'server')?.id;
    const neighbours = new Map(Nodes_.map(N => [N.id, []]));
    for (const L of Links_) {
        neighbours.get(L.from).push(L.to);
        neighbours.get(L.to).push(L.from);
    }
    const parent = new Map([[root, null]]);
    let frontier = [root];
    while (frontier.length > 0) {
        const next = [];
        for (const id of frontier) {
            for (const other of neighbours.get(id) ?? []) {
                if (parent.has(other)) continue;
                parent.set(other, id);
                next.push(other);
            }
        }
        frontier = next;
    }

    // Every reachable device, and whatever carries it home.
    const keep = new Set([root]);
    for (const N of Nodes_) {
        if (N.infra || !parent.has(N.id)) continue;
        for (let id = N.id; id != null && !keep.has(id); id = parent.get(id)) keep.add(id);
    }
    return {
        nodes: Nodes_.filter(N => keep.has(N.id)),
        links: Links_.filter(L => keep.has(L.from) && keep.has(L.to)),
    };
}
