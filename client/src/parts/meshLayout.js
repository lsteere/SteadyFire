// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// meshLayout.js — where each radio sits on the Mesh card's map
// ============================================================================
// A radial tree: the border router in the middle, everything one hop from it
// on the first ring, two hops on the second, and so on. Each device gets a
// slice of the circle sized by how many devices hang below it, so a repeater
// with five children is not squeezed into the same wedge as one with none.
//
// The TREE is only for placement. Every link is still drawn, so two repeaters
// that hear each other are joined even when neither is the other's parent on
// the tree — which is exactly the redundancy a person looking at a mesh wants
// to see.
// ============================================================================

// Distance between rings, in viewBox units. The labels need the room more than
// the circles do.
export const RING = 120;
// Clearance outside the outermost ring for the device names under each node.
export const MARGIN = 80;

// Routers before end devices around any one parent, then by name, so the same
// mesh always draws the same way.
const _ORDER = { border_router: 0, router: 1, end_device: 2 };

/**
 * @param {{devices: object[], links: object[]}} Mesh
 * @returns {{positions: Map<string, {x:number, y:number}>, size:number}}
 *          positions keyed by device id; size is the square viewBox's side,
 *          centred on 0,0
 */
export function layoutMesh(Mesh) {
    const Devices_ = Mesh.devices ?? [];
    const byId = new Map(Devices_.map(D => [D.id, D]));
    const root = (Devices_.find(D => D.role === 'border_router') ?? Devices_[0])?.id;
    const positions = new Map();
    if (!root) return { positions, size: 2 * MARGIN };

    const neighbours = new Map(Devices_.map(D => [D.id, []]));
    for (const L of Mesh.links ?? []) {
        neighbours.get(L.from)?.push(L.to);
        neighbours.get(L.to)?.push(L.from);
    }

    // Breadth-first from the border router: each device's tree parent is the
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

    // Rotated a quarter turn so a lone device sits ABOVE the router (SVG's y
    // grows downward) and two sit either side of it.
    const place = (id, from, to) => {
        const d = depth.get(id);
        const angle = (from + to) / 2 + Math.PI / 2;
        positions.set(id, d === 0 ? { x: 0, y: 0 } : { x: d * RING * Math.cos(angle), y: d * RING * Math.sin(angle) });
        let at = from;
        for (const k of kids.get(id)) {
            const span = (to - from) * leaves.get(k) / leaves.get(id);
            place(k, at, at + span);
            at += span;
        }
    };
    place(root, 0, 2 * Math.PI);

    const maxDepth = Math.max(0, ...depth.values());
    return { positions, size: 2 * (maxDepth * RING + MARGIN) };
}
