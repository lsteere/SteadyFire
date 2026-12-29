// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// REMOVED NAMES
// ============================================================================
// What a removed record was called, and how it went.
//
// A routine step aimed at a kit that has since been deleted keeps the kit's cid
// and is flagged dangling (CID_REFERENCES). The kit's row is gone, so before
// this ledger nothing could name it: the reason line read "Kit.01a15c7f-…".
// Every removal now writes the name down just BEFORE the row goes, while
// cidName can still resolve it, and cidName and the client's label resolver
// fall back to this ledger when a live lookup finds nothing.
//
//   deleted  a person removed it in this app
//   missing  it went without anyone removing it here — a service gone from its
//            device, a node removed outside the app, a kit that fits no type
//
// ★★ NEVER AN EXISTENCE CHECK. The live tables still answer "is it there", so
// pickers, cards and dangling flags are untouched. A record that comes back (a
// YoLink device re-paired under its vendor id) resolves live again and its
// ledger row is simply never read.
//
// ★ 'missing' NEVER REPLACES AN ENTRY; 'deleted' ALWAYS DOES. Remove Device
// records 'deleted' before it unpairs, and the protocol's own node-removed
// event can arrive while the rows are still there — it must not turn a deletion
// into a disappearance. A record deleted again after coming back is rewritten
// with the name it had the second time. Accepted cost: one deleted, re-paired
// and then lost keeps reading as deleted, under its first name.
//
// Only a record that still exists is written — the name is read from its row,
// and a second pass over something already gone has nothing to say.
//
// Mounted on App.RemovedNames. load() reads the table into memory; the ledger
// grows by one row per removal and nothing prunes it — it is the history.
// ============================================================================

import { log, cidName } from '../../../shared/Utils.js';
import { EVENTS }       from '../../../shared/Shared.js';
import { isProtocolCid, parseId, recordCidOf } from '../../../shared/cid.js';
import { cidExists }    from '../storage/CidReferences.js';

export const REMOVED_HOW = Object.freeze({ DELETED: 'deleted', MISSING: 'missing' });

export class RemovedNames {

    constructor(app) {
        this.App = app;
        // record cid → { name, how, removed_at }
        this.REMOVED = {};
    }

    async load() {
        const rows = await this.App.Database.all(
            `SELECT cid, name, how, removed_at FROM removed_record`);
        this.REMOVED = {};
        for (const row of rows) {
            this.REMOVED[row.cid] = { name: row.name, how: row.how, removed_at: row.removed_at };
        }
    }

    /** The ledger entry for whatever record a cid names, or null. */
    get(cid) {
        const key = recordCidOf(cid);
        return (key && this.REMOVED[key]) || null;
    }

    /** What the record a cid names was called when it was removed, or null. */
    nameOf(cid) {
        return this.get(cid)?.name ?? null;
    }

    /** The whole ledger — what removed.getAll hands a client. */
    getAll() {
        return this.REMOVED;
    }

    /**
     * Write down what these records are called, before they are removed.
     *
     * ⚠ CALL IT BEFORE THE DELETE AND OUTSIDE ANY TRANSACTION. Before, because
     * the name is read from the row the delete removes; outside, because it
     * reads and writes through App.Database, which on SQLite queues behind an
     * open transaction and would wait on it forever.
     *
     * A cid nothing can name is skipped rather than stored as its own name —
     * the ledger exists so a cid never reaches a person.
     *
     * @param {string[]} cids
     * @param {'deleted'|'missing'} how
     */
    async record(cids, how) {
        const removed_at = new Date().toISOString();
        const written = [];
        for (const cid of new Set((cids ?? []).map(recordCidOf).filter(Boolean))) {
            try {
                if (how === REMOVED_HOW.MISSING && this.REMOVED[cid]) continue;
                if (!(await cidExists(this.App, cid))) continue;
                const name = await this._nameOf(cid);
                if (!name) continue;
                await this.App.Database.run(
                    `INSERT INTO removed_record (cid, name, how, removed_at) VALUES (?, ?, ?, ?)
                     ON CONFLICT (cid) DO UPDATE SET name = excluded.name, how = excluded.how,
                                                     removed_at = excluded.removed_at`,
                    [cid, name, how, removed_at]);
                this.REMOVED[cid] = { name, how, removed_at };
                written.push(cid);
            } catch (error) {
                // A removal must never fail because its name could not be kept.
                log(this.App, 'ERROR', 'RemovedNames', 'Could not record a removed name', { cid, error });
            }
        }
        if (written.length === 0) return;
        this.App.broadcastEvent(EVENTS.REMOVED_CHANGED);

        // One line for a device that went, not one for each of its services.
        // Listed first by the caller, whichever of node and device it lost.
        if (how === REMOVED_HOW.MISSING) {
            const whole = written.find(cid => !isProtocolCid(cid) || !parseId(cid).endpoint_cid);
            for (const cid of whole ? [whole] : written) {
                this.App.ServerEvents?.presence('missing', cid, this.REMOVED[cid].name);
            }
        }
    }

    /**
     * The name a person would recognise, through cidName first — the same
     * words a log line would have used. A service whose endpoint has already
     * left the device index (it vanished from a surviving node) and a node
     * that has not come up are named from their stored rows instead.
     */
    async _nameOf(cid) {
        const name = await cidName(this.App, cid);
        if (name && name !== cid) return name;
        if (!isProtocolCid(cid)) return null;
        return parseId(cid).endpoint_cid
            ? await this.App.Device.labelForService(cid)
            : await this.App.Device.labelForNode(cid);
    }
}
