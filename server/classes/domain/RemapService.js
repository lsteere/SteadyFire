// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// REMAP SERVICE — moving a configuration from one node onto another
// ============================================================================
// Two operations, one mechanism. Both answer "this hardware should now be the
// device that other hardware was", and both do it by rewriting one segment of a
// protocol cid:
//
//     Matter.<fabric>.<OLD>.…   →   Matter.<fabric>.<NEW>.…
//
//   RE-PAIR   the SAME unit, factory-reset, back on the fabric under a new node
//             id. Detected automatically by identity. The old node row is
//             absorbed; history moves with it, because it is the same unit's
//             history.
//   REPLACE   a DIFFERENT unit taking over an existing device's role. Chosen by
//             the user. The old node row STAYS — the hardware may still work —
//             and its history stays with it, because the new unit did not
//             generate it.
//
// They differ by `same_unit` and nothing else. Design: design/Recommissioning_Design.md.
//
// ★ WHY THIS IS SAFE AT ALL: it runs only while the new device is UNTOUCHED.
// The moment the user names it, groups it, or points anything at it, they have
// chosen to treat it as a new device and the offer is gone (§0). That
// precondition is what lets step 1 below delete the new side's rows without
// asking, and it is why there is no merge logic anywhere in this file.
//
// ★ PROTOCOL-AGNOSTIC. The caller supplies two node cids and nothing else. A
// YoLink node_id IS the vendor deviceId and survives a reset, so YoLink never
// needs a re-pair — but a YoLink Replace works here unchanged, and so will the
// next adapter's.
//
// ★★ A RE-PAIR MUST ALSO RETIRE THE OLD FABRIC ENTRY. Our tables are a
// projection of the fabric, and the fabric is the source. A factory reset wipes
// the device's copy of the fabric but not the CONTROLLER's copy, so the old node
// id is still commissioned and still enumerated. Delete our row without
// unpairing and the next sync reads that entry, finds no matching row, and
// admits it as a brand new device — an auto-named ghost that is permanently
// offline and can never come back. NODE_REMOVE already refuses for exactly this
// reason ("the next sync rebuilds it from the vendor account"); the same rule
// binds here. That is why re-pair demands `can_remove_node` up front.
//
// Replace is exempt: the old unit is alive, its node row stays, and the next
// sync matches it to that row. There is no ghost because nothing was deleted.

import { log, isAutoName } from '../../../shared/Utils.js';
import { parseId, isProtocolCid } from '../../../shared/cid.js';
import {
    CID_REFERENCES,
    sweepCidReferences,
    deriveWatchDangling,
    cidExists,
} from '../storage/CidReferences.js';
import { Node as NodeDef } from './Node.js';

// Which columns say WHICH PHYSICAL UNIT a node row is (migration 2074).
//
// ★★ `unique_id` IS DELIBERATELY ABSENT, AND MUST STAY ABSENT. It was MEASURED
// on 2026-08-29 and it does NOT survive a factory reset — the device comes back
// reporting a different one. That makes it useless for the only question asked
// here ("is this the same unit as before"), because the one moment it would be
// consulted is the one moment it has already changed. The column is still
// written and still worth having: it answers what the vendor calls this unit
// RIGHT NOW, which is a different question. Do not add it back to this list.
//
// What is left is not a composite, and must never become one: a key built from
// fields that read null intermittently changes value between reads and silently
// stops matching. Each column stands alone and a match on either one counts.
//
// ⚠ COVERAGE IS THINNER THAN IT LOOKS. Of 11 Matter nodes all 11 report a
// hardware address but only 9 report a serial, so the two Leviton dimmers
// (vendor 4251) now rest on `hardware_id` ALONE. It is the radio's factory
// address and should be as permanent as hardware gets — but if it ever turns
// out to be re-generated the way UniqueID is, those two devices become
// unmatchable and re-pair stops working for them specifically.
const IDENTITY_COLUMNS = Object.freeze(['serial_number', 'hardware_id']);

// device.node_cid and device_service.endpoint_cid are minted by sync itself the
// moment a node is commissioned, so their presence proves nothing about whether
// a human has been here. Every OTHER cid column in the registry only ever gets a
// row by user action, which is what makes "untouched" answerable without storing
// a flag.
const _SYNC_MINTED = Object.freeze(new Set(['device.node_cid', 'device_service.endpoint_cid']));

// Columns holding history: rows the old unit generated. They move only when the
// unit is the same one (§11.2).
const _HISTORY_TABLES = Object.freeze(new Set([
    'event_log', 'telemetry', 'telemetry_rollup', 'notification_log',
]));


export class RemapService {

    constructor(app) {
        this.App = app;
    }

    // ========================================================================
    // ASKING — all three questions are derived, none is stored
    // ========================================================================

    /**
     * Which offline node, if any, is the same physical unit as `node_cid`?
     *
     * Two edge cases are DEFINED here rather than guessed at, because guessing
     * either one transplants a whole configuration onto the wrong hardware and
     * every symptom afterwards points somewhere else:
     *
     *   - the columns DISAGREE (serial says node A, hardware_id says node B) —
     *     offer nothing.
     *   - the candidate is ONLINE — offer nothing. The same unit cannot be on
     *     the fabric twice, so this means two units share an identity string.
     *
     * @param {string} node_cid - the newly commissioned node
     * @returns {Promise<{node_cid: string, matched_on: string[]}|null>}
     */
    async findSameUnit(node_cid) {
        const Fresh = await this.App.Database.get(
            `SELECT ${IDENTITY_COLUMNS.join(', ')} FROM node WHERE node_cid = ?`, [node_cid]);
        if (!Fresh) return null;

        const matches = new Map();          // candidate node_cid → columns that matched

        for (const column of IDENTITY_COLUMNS) {
            const value = Fresh[column];
            if (value == null || value === '') continue;   // never match on absence

            const rows = await this.App.Database.all(
                `SELECT node_cid, status FROM node WHERE ${column} = ? AND node_cid != ?`,
                [value, node_cid]);

            for (const row of rows) {
                if (!matches.has(row.node_cid)) matches.set(row.node_cid, { columns: [], status: row.status });
                matches.get(row.node_cid).columns.push(column);
            }
        }

        if (matches.size === 0) return null;

        if (matches.size > 1) {
            log(this.App, 'WARN', 'RemapService',
                `Identity of ${node_cid} matches ${matches.size} nodes (${[...matches.keys()].join(', ')}) — offering nothing`);
            return null;
        }

        const [candidate_cid, Match] = [...matches][0];

        // Status 1 is online. An online candidate is not a re-pair; it is two
        // units answering to one identity string, and merging them would be a
        // disaster that looks like a success.
        if (Match.status === 1) {
            log(this.App, 'WARN', 'RemapService',
                `${node_cid} shares an identity with ONLINE node ${candidate_cid} — offering nothing`);
            return null;
        }

        return { node_cid: candidate_cid, matched_on: Match.columns };
    }

    /**
     * Has the user done anything with this node yet?
     *
     * The `CID_REFERENCES` walk run BACKWARDS — everything pointing at the new
     * node that sync did not put there itself. No second inventory to keep in
     * step, and it fails in the safe direction: a cid column added later is
     * unknown to `_SYNC_MINTED`, so it reads as evidence of touching, which
     * withholds the courtesy rather than letting it delete something real.
     *
     * A renamed device counts too — the leading "·" IS the flag that a name is
     * still the server's own (shared/Utils.js), so its absence is a human.
     *
     * @param {string} node_cid
     * @returns {Promise<{untouched: boolean, touched_by: string[]}>}
     */
    async describeTouched(node_cid) {
        const touched_by = [];

        for (const Reference of CID_REFERENCES) {
            const key = `${Reference.table}.${Reference.column}`;
            if (_SYNC_MINTED.has(key)) continue;
            if (_HISTORY_TABLES.has(Reference.table)) continue;   // the device reporting is not the user acting

            const n = await this._countPrefixed(this.App.Database, Reference.table, Reference.column, node_cid);
            if (n > 0) touched_by.push(`${key} (${n})`);
        }

        // A device the user renamed. The leading "·" IS the flag that the server
        // still owns a name, so isAutoName is the whole test — there is no
        // separate "was this edited" column to consult, and inventing one would
        // be a second answer to a question the prefix already answers.
        const Named = await this.App.Database.all(
            'SELECT name FROM device WHERE node_cid = ?', [node_cid]);
        const renamed = Named.filter(row => !isAutoName(row.name)).length;
        if (renamed > 0) touched_by.push(`device.name (${renamed})`);

        return { untouched: touched_by.length === 0, touched_by };
    }

    /**
     * Does the new hardware carry everything the old configuration points at?
     *
     * ★ THE GATE IS THE REFERENCES, NOT THE DEVICE TYPE. Type equality is a
     * proxy for this and is both too strict and too loose: a dimmer replaced by
     * a colour bulb passes here (the extra clusters are capability nobody
     * references yet) and a dimmer replaced by an on/off-only switch fails,
     * naming LevelControl. That is why no device-type compatibility table exists
     * anywhere in this codebase, and none should be added.
     *
     * Re-pair skips this: the same unit on the same firmware returns an
     * identical layout by construction, so a failure here would mean something
     * else is wrong and the caller should stop rather than reconcile.
     *
     * @param {string} old_node_cid
     * @param {string} new_node_cid
     * @returns {Promise<{ok: boolean, missing: Array<{cid: string, used_by: string}>}>}
     */
    async checkStructure(old_node_cid, new_node_cid) {
        const used     = await this._referencedCids(old_node_cid);
        const missing  = [];

        for (const [cid, where] of used) {
            const moved = this._substitute(cid, old_node_cid, new_node_cid);
            const { endpoint_cid } = parseId(moved);
            if (!endpoint_cid) continue;                       // node-depth cid: moves by definition

            if (!this.App.DeviceService?.getAllEndpoints?.()[endpoint_cid]) {
                missing.push({ cid: moved, used_by: [...where].join(', ') });
            }
        }

        return { ok: missing.length === 0, missing };
    }

    // ========================================================================
    // DOING
    // ========================================================================

    /**
     * Move every reference from `old_node_cid` onto `new_node_cid`.
     *
     * ORDERING MATTERS AND IS NOT REARRANGEABLE. Both nodes exist at this point
     * — commissioning already minted and named the new side — so the new side's
     * rows have to go before the old ones can take their cids, or
     * device_service.endpoint_cid (a primary key) collides and the whole thing
     * fails halfway.
     *
     * ★ THE OLD NODE ROW IS UPDATED, NOT REPLACED BY THE NEW ONE. It carries
     * `enabled` (the user's disable switch) and `importance` (how loudly an
     * outage is announced) — both user settings that a keep-the-new-row version
     * silently resets to defaults. Updating in place makes the default PRESERVE,
     * which is the right default for an operation whose entire purpose is
     * preservation; deleting makes the default LOSE and leaves correctness
     * depending on remembering to copy two columns forever.
     *
     * @param {object}  Params
     * @param {string}  Params.old_node_cid
     * @param {string}  Params.new_node_cid
     * @param {boolean} Params.same_unit  - true = re-pair, false = replace (§11)
     * @param {string}  [Params.reason]   - logged
     * @returns {Promise<{moved: Map<string, number>, orphaned: Map<string, number>,
     *                     fabric_removed: boolean|null}>} fabric_removed is null
     *          for a Replace (nothing to retire) and false when the old fabric
     *          entry survived — the caller must tell the user about that one.
     */
    async remap({ old_node_cid, new_node_cid, same_unit, reason = 'remap' }) {
        if (!isProtocolCid(old_node_cid) || !isProtocolCid(new_node_cid)) {
            throw new Error('RemapService.remap: both cids must be protocol cids');
        }
        if (old_node_cid === new_node_cid) {
            throw new Error('RemapService.remap: old and new node are the same');
        }
        if (typeof same_unit !== 'boolean') {
            throw new Error('RemapService.remap: same_unit must be stated explicitly');
        }

        const OldNode = await this.App.Database.get('SELECT * FROM node WHERE node_cid = ?', [old_node_cid]);
        const NewNode = await this.App.Database.get('SELECT * FROM node WHERE node_cid = ?', [new_node_cid]);
        if (!OldNode) throw new Error(`RemapService.remap: no such node ${old_node_cid}`);
        if (!NewNode) throw new Error(`RemapService.remap: no such node ${new_node_cid}`);

        // ★ VALIDATED HERE, ACTED ON AT THE END. A re-pair that cannot retire the
        // old fabric entry must not start at all: it would commit the whole
        // remap and then leave the ghost it exists to prevent. Checked before
        // the transaction so the refusal costs nothing.
        let Adapter = null;
        if (same_unit) {
            Adapter = this.App[OldNode.protocol];
            if (!Adapter) {
                throw new Error(
                    `RemapService.remap: no adapter registered for ${OldNode.protocol} — ` +
                    `cannot retire the old fabric entry, so the re-pair would leave a ghost`);
            }
            if (!Adapter.can_remove_node) {
                throw new Error(
                    `RemapService.remap: ${OldNode.protocol} does not own pairing, so the old ` +
                    `node cannot be unpaired and the next sync would re-admit it. ` +
                    `A protocol with stable node ids does not need a re-pair.`);
            }
        }

        const { untouched, touched_by } = await this.describeTouched(new_node_cid);
        if (!untouched) {
            throw new Error(
                `RemapService.remap: ${new_node_cid} has already been configured ` +
                `(${touched_by.join('; ')}) — the offer to adopt it is gone`);
        }

        log(this.App, 'INFO', 'RemapService',
            `${same_unit ? 'Re-pair' : 'Replace'} ${old_node_cid} → ${new_node_cid} (${reason})`);

        const moved = new Map();

        await this.App.Database.transaction(async (tx) => {

            // 1. The new side's auto-minted rows. Untouched (checked above), so
            //    there is nothing here to lose and nothing to reconcile.
            await tx.run(`DELETE FROM device_service WHERE device_cid IN
                          (SELECT device_cid FROM device WHERE node_cid = ?)`, [new_node_cid]);
            await tx.run('DELETE FROM device WHERE node_cid = ?', [new_node_cid]);

            // 2. Every cid column in the registry. Untyped on purpose: a column
            //    that never holds a protocol cid simply matches nothing, so
            //    there is no classification to keep in step with the registry.
            for (const Reference of CID_REFERENCES) {
                if (_HISTORY_TABLES.has(Reference.table) && !same_unit) continue;   // §11.2

                const n = await this._substitutePrefix(
                    tx, Reference.table, Reference.column, old_node_cid, new_node_cid);
                if (n > 0) moved.set(`${Reference.table}.${Reference.column}`, n);
            }

            // 3. The node rows. The registry auto-exempts <table>_cid identity
            //    columns, so node.node_cid is not in the walk above and is the
            //    one thing that must be handled by hand.
            if (same_unit) {
                // One unit, two rows — collapse to one, keeping the OLD row so
                // its user settings survive (see the header note).
                await tx.run('DELETE FROM node WHERE node_cid = ?', [new_node_cid]);
                await tx.run(
                    `UPDATE node
                        SET node_cid = ?, node_id = ?, status = ?, date_commissioned = ?,
                            serial_number = ?, unique_id = ?, hardware_id = ?,
                            offline_acked_since = NULL
                      WHERE node_cid = ?`,
                    [new_node_cid, NewNode.node_id, NewNode.status, NewNode.date_commissioned,
                     NewNode.serial_number ?? OldNode.serial_number,
                     // The NEW value wins where there is one. unique_id in
                     // particular is REPLACED rather than kept: it changes across
                     // a factory reset, so the old row's copy is stale the moment
                     // the device comes back (which is why it is not an
                     // IDENTITY_COLUMN — see the note there).
                     NewNode.unique_id     ?? OldNode.unique_id,
                     NewNode.hardware_id   ?? OldNode.hardware_id,
                     old_node_cid]);
                moved.set('node.node_cid', 1);
            } else {
                // Two units that both exist. The old row stays and keeps its own
                // `enabled`; only `importance` follows the role to the new
                // hardware (§11.4). The old node is now a device with no
                // configuration — which is what a spare part is.
                await tx.run('UPDATE node SET importance = ? WHERE node_cid = ?',
                             [OldNode.importance, new_node_cid]);
            }
        });

        // ------------------------------------------------------------------
        // Rebuild, OUTSIDE the transaction: these read the live in-memory index
        // and re-derive rows from it, and holding a write lock across them would
        // serialize the whole sync path behind a UI action.
        // ------------------------------------------------------------------
        // ------------------------------------------------------------------
        // ⚠ ORDER IS NOT A PREFERENCE. The unpair happens AFTER the rows have
        // moved, never before, because unpairing fires `node_removed` →
        // SyncService.removeNode() → sweepCidReferences(), which DELETES group
        // membership, kits, favourites, timers, settings and interlocks — the
        // exact config this operation exists to preserve (spec §4). Once the
        // remap has committed, that same event finds nothing under the old cid
        // and is the harmless no-op NODE_REMOVE already relies on.
        //
        // A failure here does NOT undo the re-pair: the config moved and works.
        // It is reported instead of thrown, because the leftover is a separate
        // and recoverable problem, and swallowing it would hand the user the
        // silent ghost with no way to know why it appeared.
        // ------------------------------------------------------------------
        let fabric_removed = null;
        if (same_unit) {
            try {
                await Adapter.removeNode(OldNode.node_id);
                fabric_removed = true;
                log(this.App, 'INFO', 'RemapService',
                    `Retired old fabric entry ${OldNode.protocol} node ${OldNode.node_id}`);
            } catch (error) {
                fabric_removed = false;
                log(this.App, 'ERROR', 'RemapService',
                    `Re-pair succeeded but the old fabric entry (${OldNode.protocol} node ` +
                    `${OldNode.node_id}) could not be retired — the next sync will re-admit it ` +
                    `as a new offline device. Remove it by hand.`, error);
            }
        }

        if (same_unit) this._evict(old_node_cid);       // that cid names nothing now
        await this._rebuild(new_node_cid);
        if (!same_unit) await this._rebuild(old_node_cid);

        await this.App.AutoName?.refreshAll();

        // A re-pair IS the re-point that clears a dangling flag, and nothing
        // else will clear it. A watch left flagged is a watch the engine never
        // loads — a silent outage, not a label.
        await this._clearDangling(new_node_cid);

        // Last, and expected to find NOTHING. Same unit + same firmware returns
        // an identical layout, and a Replace was gated on the references
        // existing, so anything reported here means an assumption broke.
        const orphaned = await sweepCidReferences(this.App, { reason: `${reason} ${old_node_cid}→${new_node_cid}` });
        if (orphaned.size > 0) {
            log(this.App, 'WARN', 'RemapService',
                `Sweep after remap repaired rows it should not have found: ` +
                [...orphaned].map(([t, n]) => `${t} -${n}`).join(', '));
        }

        return { moved, orphaned, fabric_removed };
    }

    // ========================================================================
    // INTERNALS
    // ========================================================================

    /**
     * Rewrite one column's OLD prefix to NEW.
     *
     * ★ PREFIX MATCHING, NOT parseId/accepts — for three reasons that each broke
     * something once. Several registry entries declare no `accepts` at all, so a
     * walk keyed on it silently skips them. The ":<attribute_id>" suffix a group
     * watch source carries rides at the END of the cid, where a prefix does not
     * care about it and parseId does. And a column holding entity cids matches
     * nothing here, so no column has to be classified in the first place.
     *
     * The trailing "." in the LIKE is load-bearing: without it node 3 is a
     * prefix of node 30 and a remap of one silently rewrites the other.
     */
    async _substitutePrefix(db, table, column, old_cid, new_cid) {
        const result = await db.run(
            `UPDATE ${table} SET ${column} = ? || substr(${column}, ?)
              WHERE ${column} = ? OR ${column} LIKE ?`,
            [new_cid, old_cid.length + 1, old_cid, `${old_cid}.%`]);
        return result?.changes ?? 0;
    }

    async _countPrefixed(db, table, column, node_cid) {
        try {
            const row = await db.get(
                `SELECT COUNT(*) AS n FROM ${table}
                  WHERE ${column} = ? OR ${column} LIKE ?`,
                [node_cid, `${node_cid}.%`]);
            return row?.n ?? 0;
        } catch (error) {
            // A registry entry for a table this database has not migrated yet.
            log(this.App, 'DEBUG', 'RemapService', `Skipped ${table}.${column}: ${error.message}`);
            return 0;
        }
    }

    /** Every distinct cid under this node that some row points at, and who points. */
    async _referencedCids(node_cid) {
        const used = new Map();                 // cid → Set(table.column)

        for (const Reference of CID_REFERENCES) {
            if (_HISTORY_TABLES.has(Reference.table)) continue;   // history is not config

            let rows = [];
            try {
                rows = await this.App.Database.all(
                    `SELECT ${Reference.column} AS v FROM ${Reference.table}
                      WHERE ${Reference.column} = ? OR ${Reference.column} LIKE ?`,
                    [node_cid, `${node_cid}.%`]);
            } catch { continue; }

            for (const row of rows) {
                const cid = String(row.v);
                if (!used.has(cid)) used.set(cid, new Set());
                used.get(cid).add(`${Reference.table}.${Reference.column}`);
            }
        }
        return used;
    }

    _substitute(cid, old_cid, new_cid) {
        if (cid === old_cid) return new_cid;
        if (cid.startsWith(old_cid + '.')) return new_cid + cid.slice(old_cid.length);
        return cid;
    }

    /**
     * Re-read one node from the database and rebuild its devices and services.
     *
     * `new NodeDef(row)` is how SyncService._ensureNodeIndexed hydrates a node
     * from a row; the same spelling is used here so both paths agree on what a
     * database row means.
     */
    async _rebuild(node_cid) {
        const row = await this.App.Database.get('SELECT * FROM node WHERE node_cid = ?', [node_cid]);
        if (!row) return;

        const Rebuilt = new NodeDef(row);
        this.App.DeviceService?.indexNode?.(Rebuilt);
        await this.App.Device?.syncNode?.(Rebuilt);
    }

    /**
     * Drop a node that no longer exists from the flat indexes.
     *
     * Re-pair only. In a Replace the old hardware is still on the fabric and its
     * endpoints are still real — evicting them would make a working device
     * vanish from the UI until the next sync.
     */
    _evict(node_cid) {
        this.App.DeviceService?.removeClustersByNode?.(node_cid);
        this.App.DeviceService?.removeEndpointsByNode?.(node_cid);
        this.App.DeviceService?.removeNode?.(node_cid);
    }

    /**
     * Clear the dangling flags a removal set, now that the targets are back.
     *
     * deriveWatchDangling owns the definition for watches and is the only thing
     * allowed to CLEAR one, so it is called rather than reimplemented. Routine
     * actions carry their own flag and clear when their target resolves again.
     */
    async _clearDangling(node_cid) {
        const db = this.App.Database;

        // routine_action has no single-column key — it is (routine_cid,
        // execution_order) — so the clear is keyed on the pair rather than on an
        // id the table does not have.
        const actions = await db.all(
            `SELECT routine_cid, execution_order, target_cid FROM routine_action
              WHERE is_dangling = 1
                AND (target_cid = ? OR target_cid LIKE ?)`,
            [node_cid, `${node_cid}.%`]);

        let cleared = 0;
        for (const Action of actions) {
            // cidExists is the same definition _danglingFields uses. Asked here
            // rather than assumed: the flag means the target is GONE, so it may
            // only be cleared by proving the target is back.
            if (!await cidExists(this.App, Action.target_cid)) continue;
            await db.run(
                `UPDATE routine_action SET is_dangling = 0, dangling_cid = NULL
                  WHERE routine_cid = ? AND execution_order = ?`,
                [Action.routine_cid, Action.execution_order]);
            cleared++;
        }

        const watches = await db.all(
            `SELECT DISTINCT watch_cid FROM watch_source
              WHERE target_cid = ? OR target_cid LIKE ?`,
            [node_cid, `${node_cid}.%`]);
        for (const Watch of watches) {
            await deriveWatchDangling(this.App, Watch.watch_cid);
        }

        if (cleared > 0 || watches.length > 0) {
            log(this.App, 'INFO', 'RemapService',
                `Re-pointed ${cleared} routine action(s) and re-derived ${watches.length} watch(es) for ${node_cid}`);
        }
    }
}

export default RemapService;
