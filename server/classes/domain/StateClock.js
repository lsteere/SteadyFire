// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// STATE CLOCK — since when a service has been in its state
// ============================================================================
// "Open for 23 minutes" is asked in two places: the service's counter chip
// ("Open · 23m", sent on the headline as `state_since`), and App.Watch, timing
// a When that waits ("is Open · for at least 10 minutes",
// design/Time_In_State_Design.md). One clock answers both, so the chip and the
// watch cannot disagree about when the door opened.
//
// Memory only:  SINCE  attribute_cid → { state, since (ms), known }
//
// ★ A CHANGE SEEN LIVE IS TIMED FROM NOW (onValue, called by DeviceService the
// moment the index takes the new value, before it is broadcast). A state
// nobody saw begin — boot, back online, a watch just saved — is timed from its
// last logged change (establish), which `is_timeable` guarantees is logged.
//
// ★ NOTHING IN THE LOG IS "FROM NOW" FOR A WATCH, AND "UNKNOWN" FOR A PERSON.
// A leak sensor dry for months has no change left in the log. A watch may
// count from now — it can only fire late, never early — but a chip saying
// "No Leak · <1m" after every restart would be false, so sinceNow (what the
// chip reads) answers null until a change is seen.
//
// ★ OFFLINE IS NO STATE. readState answers null for a node out of the index,
// and since() answers null with it. Back online, refreshNode drops what was
// known and reads it again: the door may have closed and opened again while
// nobody could see.
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { parseId, nodeCidOf } from '../../../shared/cid.js';
import { LOG_EVENT } from '../../../shared/Shared.js';
import { isTimeable } from '../../../shared/Ranges.js';

export class StateClock {
    constructor(App) {
        this.App   = App;
        this.SINCE = new Map();
    }

    /** Can this attribute's state be timed at all (the catalog's is_timeable)? */
    times(attribute_cid) {
        const { protocol, cluster_id, attribute_id } = parseId(attribute_cid);
        return isTimeable(this.App.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id]);
    }

    /**
     * Every timed headline (DeviceService.timedStates — the headline of a
     * timeable state) on one node, or on all of them: timed from the log.
     * Boot, and a device back online.
     */
    async start(node_cid = null) {
        for (const [cluster_cid, Cluster] of Object.entries(this.App.DeviceService?.getAllClusters() ?? {})) {
            if (node_cid && nodeCidOf(cluster_cid) !== node_cid) continue;
            for (const attribute_id of Cluster.getAttributeIds()) {
                const attribute_cid = `${cluster_cid}.${attribute_id}`;
                if (this.App.DeviceService.timedStates(attribute_cid)) await this.establish(attribute_cid);
            }
        }
    }

    /** A device went offline or came back: forget its states, and time them again. */
    async refreshNode(node_cid) {
        for (const attribute_cid of [...this.SINCE.keys()]) {
            if (nodeCidOf(attribute_cid) === node_cid) this.SINCE.delete(attribute_cid);
        }
        await this.start(node_cid);
    }

    /**
     * An attribute changed (DeviceService, as the index takes the new value). A
     * state seen to change begins now; a first report after boot or a return
     * from offline (no old value) is not a change anybody saw — establish
     * times it from the log.
     */
    onValue(attribute_cid, old_value) {
        const state  = this.App.DeviceService?.readState(attribute_cid) ?? null;
        const Known_ = this.SINCE.get(attribute_cid);
        if (state == null) { this.SINCE.delete(attribute_cid); return; }
        if (Known_?.state === state) return;
        if (Known_ || (old_value != null && String(old_value) !== state && this.times(attribute_cid))) {
            this.SINCE.set(attribute_cid, { state, since: Date.now(), known: true });
        }
    }

    /** Since when (ms) the attribute has been in `state`, or null — not in it, offline, or not yet known. */
    since(attribute_cid, state) {
        const Known_ = this.SINCE.get(attribute_cid);
        if (Known_?.state !== state) return null;
        return this.App.DeviceService?.readState(attribute_cid) === state ? Known_.since : null;
    }

    /**
     * Since when the attribute has been in the state it is in now, as ISO —
     * what the counter chip reads. Null unless that is KNOWN: seen, or logged.
     */
    sinceNow(attribute_cid) {
        const since = this.since(attribute_cid, this.App.DeviceService?.readState(attribute_cid) ?? null);
        return since != null && this.SINCE.get(attribute_cid)?.known ? new Date(since).toISOString() : null;
    }

    /**
     * Since when (ms) the attribute has been in the state it is in now — from
     * memory, else from its last logged change into it. Null when it cannot be
     * read.
     */
    async establish(attribute_cid) {
        const state = this.App.DeviceService?.readState(attribute_cid) ?? null;
        if (state == null) { this.SINCE.delete(attribute_cid); return null; }
        const Known_ = this.SINCE.get(attribute_cid);
        if (Known_?.state === state) return Known_.since;

        let since = await this._loggedSince(attribute_cid, state);
        // A change seen during the read was timed by onValue, and is newer.
        const Again_ = this.SINCE.get(attribute_cid);
        if (Again_) return Again_.state === state ? Again_.since : null;
        if (this.App.DeviceService?.readState(attribute_cid) !== state) return null;
        const known = since != null;
        if (!known) {
            since = Date.now();
            log(this.App, 'DEBUG', 'StateClock',
                `${attribute_cid}: no logged change into ${state} — a watch counts from now; the chip says nothing`);
        }
        this.SINCE.set(attribute_cid, { state, since, known });
        return since;
    }

    /**
     * When the attribute entered `state`, from its logged changes: the newest
     * unbroken run of rows into it, back to the one that came from somewhere
     * else. Null when the log has no such row, or its newest row says the
     * attribute is in some other state.
     */
    async _loggedSince(attribute_cid, state) {
        const rows = await this.App.Database.all(
            `SELECT old_value, new_value, timestamp FROM event_log
              WHERE event_type = ? AND target_cid = ?
              ORDER BY timestamp DESC LIMIT 20`,
            [LOG_EVENT.ATTRIBUTE_CHANGE, attribute_cid]);
        let since = null;
        for (const row of rows) {
            if (row.new_value !== state) break;
            since = new Date(row.timestamp).getTime();
            if (row.old_value !== state) break;
        }
        return since;
    }
}
