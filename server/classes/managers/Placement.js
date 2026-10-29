// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PLACEMENT — where each reading shows on a service or kit, and in what order
// ============================================================================
// Every reading a service shows, and the worst level across its Ranges, sits
// under the picture, as a chip, or hidden (design/Ranges_Design.md §5.6). The
// catalog decides the default; this class holds only the choices a person
// made, so a catalog change still reaches every service nobody has touched.
//
// A row carries a placement, an order, or both (migration 4003). The order is
// where a person dragged the attribute in the Attributes sheet; one never
// dragged has none and follows the ordered ones in the catalog's order. A row
// left with neither is deleted.
//
// Display only. A hidden reading still wears its Range, still decides the
// picture's worst level, and still charts.
//
// Memory only, loaded at boot:
//   HOSTS   host_cid → { item_key: placement }
//   ORDERS  host_cid → [item_key, …] in the order a person set
//
// Mounted on App.Placement.
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { ENTITY, parseId } from '../../../shared/cid.js';
import { EVENTS } from '../../../shared/Shared.js';
import { PLACEMENTS, LEVEL_ITEM, underPicture } from '../../../shared/Placements.js';

// The row is worth keeping only while it says something.
const DROP_EMPTY = `DELETE FROM reading_placement
                    WHERE host_cid = ? AND placement IS NULL AND sort_order IS NULL`;

export class Placement {
    constructor(App) {
        this.App    = App;
        this.HOSTS  = {};
        this.ORDERS = {};
    }

    async load() {
        this.HOSTS  = {};
        this.ORDERS = {};
        const rows = await this.App.Database.all(
            `SELECT host_cid, item_key, placement, sort_order FROM reading_placement
              ORDER BY host_cid, sort_order`);
        for (const r of rows) {
            if (r.placement != null)  (this.HOSTS[r.host_cid]  ??= {})[r.item_key] = r.placement;
            if (r.sort_order != null) (this.ORDERS[r.host_cid] ??= []).push(r.item_key);
        }
        log(this.App, 'INFO', 'Placement', `${rows.length} placement choice(s) loaded`);
    }

    /** The choices made on one service or kit — a copy; {} when none. */
    forHost(host_cid) {
        return { ...(this.HOSTS[host_cid] ?? {}) };
    }

    /** The order a person set on one service or kit — a copy; [] when none. */
    orderFor(host_cid) {
        return [...(this.ORDERS[host_cid] ?? [])];
    }

    /**
     * Put one item somewhere, or back to its default (`placement` null).
     * Under the picture is one slot: putting an item there sends whatever was
     * chosen for it before back to its default.
     */
    async set(host_cid, item_key, placement) {
        if (placement != null && !PLACEMENTS.includes(placement)) {
            throw new Error(`Unknown placement: ${placement}`);
        }
        const Host_ = { ...(this.HOSTS[host_cid] ?? {}) };
        const displaced = underPicture(placement)
            ? Object.keys(Host_).filter(k => k !== item_key && underPicture(Host_[k]))
            : [];
        const cleared = placement == null ? [item_key, ...displaced] : displaced;

        await this.App.Database.transaction(async (tx) => {
            for (const key of cleared) {
                await tx.run(`UPDATE reading_placement SET placement = NULL WHERE host_cid = ? AND item_key = ?`,
                    [host_cid, key]);
            }
            if (placement != null) {
                await tx.run(
                    `INSERT INTO reading_placement (host_cid, item_key, placement) VALUES (?, ?, ?)
                     ON CONFLICT(host_cid, item_key) DO UPDATE SET placement = excluded.placement`,
                    [host_cid, item_key, placement]);
            }
            await tx.run(DROP_EMPTY, [host_cid]);
        });

        for (const key of cleared) delete Host_[key];
        if (placement != null) Host_[item_key] = placement;
        if (Object.keys(Host_).length) this.HOSTS[host_cid] = Host_;
        else delete this.HOSTS[host_cid];

        this._announce(host_cid);
        return this.forHost(host_cid);
    }

    /**
     * The whole order at once, as the sheet holds it after a drag: `keys` first
     * to last. Anything not named loses its place and follows them in the
     * catalog's order. An empty list puts everything back.
     */
    async setOrder(host_cid, keys) {
        await this.App.Database.transaction(async (tx) => {
            await tx.run(`UPDATE reading_placement SET sort_order = NULL WHERE host_cid = ?`, [host_cid]);
            for (const [i, key] of keys.entries()) {
                await tx.run(
                    `INSERT INTO reading_placement (host_cid, item_key, sort_order) VALUES (?, ?, ?)
                     ON CONFLICT(host_cid, item_key) DO UPDATE SET sort_order = excluded.sort_order`,
                    [host_cid, key, i]);
            }
            await tx.run(DROP_EMPTY, [host_cid]);
        });

        if (keys.length) this.ORDERS[host_cid] = [...keys];
        else delete this.ORDERS[host_cid];

        this._announce(host_cid);
        return this.orderFor(host_cid);
    }

    /**
     * Whether `item_key` is something this host shows: the worst level, one
     * of its own (or, on a kit, a member's) attributes, or a calculated reading it or a member hosts. The refusal a
     * stray key gets, rather than a row that names a reading the service does
     * not have.
     */
    belongsTo(host_cid, item_key) {
        if (item_key === LEVEL_ITEM) return true;
        const endpoints = parseId(host_cid).type_id === ENTITY.KIT
            ? (this.App.Kit?.getKit(host_cid)?.members ?? [])
            : [host_cid];
        if (parseId(item_key).type_id === ENTITY.CALC) {
            const host = this.App.Calc?.CALCS?.[item_key]?.host_cid;
            return host === host_cid || endpoints.includes(host);
        }
        return endpoints.some(e => item_key.startsWith(`${e}.`));
    }

    /** Re-read everything — the cid sweep or a re-pair changed rows underneath. */
    async reload() {
        await this.load();
    }

    // Both halves travel together: the client replaces its copy of each.
    _announce(host_cid) {
        this.App.broadcastEvent?.(EVENTS.PLACEMENTS_CHANGED,
            { host_cid, placements: this.forHost(host_cid), order: this.orderFor(host_cid) });
    }
}
