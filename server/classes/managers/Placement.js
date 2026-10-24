// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PLACEMENT — where each reading shows on a service or kit
// ============================================================================
// Every reading a service shows, and the worst level across its Ranges, sits
// under the picture, as a chip, or hidden (design/Ranges_Design.md §5.6). The
// catalog decides the default; this class holds only the choices a person
// made, so a catalog change still reaches every service nobody has touched.
//
// Display only. A hidden reading still wears its Range, still decides the
// picture's worst level, and still charts.
//
// Memory only, loaded at boot:
//   HOSTS  host_cid → { item_key: placement }
//
// Mounted on App.Placement.
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { ENTITY, parseId } from '../../../shared/cid.js';
import { EVENTS } from '../../../shared/Shared.js';
import { PLACEMENT, PLACEMENTS, LEVEL_ITEM, TIME_IN_STATE_ITEM } from '../../../shared/Placements.js';

export class Placement {
    constructor(App) {
        this.App   = App;
        this.HOSTS = {};
    }

    async load() {
        this.HOSTS = {};
        const rows = await this.App.Database.all(
            `SELECT host_cid, item_key, placement FROM reading_placement`);
        for (const r of rows) (this.HOSTS[r.host_cid] ??= {})[r.item_key] = r.placement;
        log(this.App, 'INFO', 'Placement', `${rows.length} placement choice(s) loaded`);
    }

    /** The choices made on one service or kit — a copy; {} when none. */
    forHost(host_cid) {
        return { ...(this.HOSTS[host_cid] ?? {}) };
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
        const displaced = placement === PLACEMENT.PICTURE
            ? Object.keys(Host_).filter(k => k !== item_key && Host_[k] === PLACEMENT.PICTURE)
            : [];

        await this.App.Database.transaction(async (tx) => {
            for (const key of [item_key, ...displaced]) {
                await tx.run(`DELETE FROM reading_placement WHERE host_cid = ? AND item_key = ?`, [host_cid, key]);
            }
            if (placement != null) {
                await tx.run(`INSERT INTO reading_placement (host_cid, item_key, placement) VALUES (?, ?, ?)`,
                    [host_cid, item_key, placement]);
            }
        });

        for (const key of displaced) delete Host_[key];
        if (placement == null) delete Host_[item_key];
        else Host_[item_key] = placement;
        if (Object.keys(Host_).length) this.HOSTS[host_cid] = Host_;
        else delete this.HOSTS[host_cid];

        this.App.broadcastEvent?.(EVENTS.PLACEMENTS_CHANGED, { host_cid, placements: this.forHost(host_cid) });
        return this.forHost(host_cid);
    }

    /**
     * Whether `item_key` is something this host shows: the worst level, the
     * time-in-state counter, one of its own (or, on a kit, a member's)
     * attributes, or a calculated reading it or a member hosts. The refusal a
     * stray key gets, rather than a row that names a reading the service does
     * not have.
     */
    belongsTo(host_cid, item_key) {
        if (item_key === LEVEL_ITEM || item_key === TIME_IN_STATE_ITEM) return true;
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
}
