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
//
// ★ ATTACHED EQUIPMENT SITS BESIDE ITS PARENT, not on a ring. The border
// router that runs on this server is part of the same machine — a radio
// plugged into it — so it is pinned level with the server, joined by a pipe,
// and the circle is turned so what it carries fans out on its side. Only its
// own place moves: what it carries keeps the rings it had, so the first ring
// on its side stays clear for it.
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
// Centre to centre between a node and the equipment attached to it: room for
// the two names side by side, close enough to read as one machine.
export const ATTACH = 110;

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
    const attached = new Set();   // "a|b" for each attached pair, both ways
    for (const L of Mesh.links ?? []) {
        if (L.placement === false) continue;   // drawn, but not where it sits
        neighbours.get(L.from)?.push(L.to);
        neighbours.get(L.to)?.push(L.from);
        if (L.kind === 'attached') attached.add(`${L.from}|${L.to}`).add(`${L.to}|${L.from}`);
    }

    // Breadth-first from the root: each device's tree parent is the
    // first one that reached it, which is its shortest path home.
    const kids   = new Map([[root, []]]);
    const depth  = new Map([[root, 0]]);
    const pinned = new Set();   // attached to its tree parent
    let frontier = [root];
    while (frontier.length > 0) {
        const next = [];
        for (const id of frontier) {
            for (const other of neighbours.get(id) ?? []) {
                if (depth.has(other)) continue;
                depth.set(other, depth.get(id) + 1);
                kids.get(id).push(other);
                kids.set(other, []);
                if (attached.has(`${id}|${other}`)) pinned.add(other);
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
    // grows downward) and two sit either side of it — unless something is
    // attached to the root, when the turn puts the middle of its slice level
    // with the root, on the right, so it sits beside it.
    let turn = Math.PI / 2;
    const Beside = kids.get(root).find(k => pinned.has(k));
    for (let at = 0, i = 0; Beside && i < kids.get(root).length; i++) {
        const k = kids.get(root)[i];
        const span = 2 * Math.PI * leaves.get(k) / leaves.get(root);
        if (k === Beside) { turn = -(at + span / 2); break; }
        at += span;
    }

    const place = (id, from, to, Parent) => {
        const d = depth.get(id);
        const angle = (from + to) / 2 + turn;
        if (pinned.has(id)) {
            positions.set(id, { x: Parent.x + ATTACH * Math.cos(angle), y: Parent.y + ATTACH * Math.sin(angle) });
        } else {
            const r = (kids.get(id).length === 0 ? maxDepth : d) * ring;
            positions.set(id, d === 0 ? { x: 0, y: 0 } : { x: r * Math.cos(angle), y: r * Math.sin(angle) });
        }
        let at = from;
        for (const k of kids.get(id)) {
            const span = (to - from) * leaves.get(k) / leaves.get(id);
            place(k, at, at + span, positions.get(id));
            at += span;
        }
    };
    place(root, 0, 2 * Math.PI, null);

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
 * connections (`c:<connection>`); nothing ticked lets everything through,
 * otherwise only devices on a ticked connection are shown.
 *
 * ★ WHATEVER CARRIES A SHOWN DEVICE HOME STAYS, filtered or not. Ticking
 * Bridged shows the bridged devices AND the Wi-Fi bridge they hang off — a
 * bridged device with no bridge is a device floating free of the server, a
 * picture of a connection that does not exist. (The first version hid the
 * device instead, so Bridged on its own showed nothing at all.) Equipment
 * follows the same rule: it stays exactly while it carries something shown.
 *
 * @param {{nodes: object[], links: object[]}} Network
 * @param {string[]} filters
 * @returns {{nodes: object[], links: object[]}}
 */
export function visibleNetwork(Network, filters) {
    const Ticked_ = new Set(filters);
    const shown = N => !N.infra && (Ticked_.size === 0 || Ticked_.has(`c:${N.connection}`));

    // Each node's way home, over the WHOLE network.
    const root = Network.nodes.find(N => N.role === 'server')?.id;
    const neighbours = new Map(Network.nodes.map(N => [N.id, []]));
    for (const L of Network.links) {
        if (L.placement === false) continue;   // a hub's own uplink: drawn, not its way home
        neighbours.get(L.from)?.push(L.to);
        neighbours.get(L.to)?.push(L.from);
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

    // Every shown device that reaches the server, and whatever carries it.
    const keep = new Set([root]);
    for (const N of Network.nodes) {
        if (!shown(N) || !parent.has(N.id)) continue;
        for (let id = N.id; id != null && !keep.has(id); id = parent.get(id)) keep.add(id);
    }
    return {
        nodes: Network.nodes.filter(N => keep.has(N.id)),
        links: Network.links.filter(L => keep.has(L.from) && keep.has(L.to)),
    };
}
