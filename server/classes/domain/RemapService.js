// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// REMAP SERVICE — moving a configuration onto the same unit's new node id
// ============================================================================
// RE-PAIR: the SAME physical unit, factory-reset, back on the fabric under a new
// node id. Detected automatically by identity, never chosen from a list. The
// configuration moves by rewriting one segment of a protocol cid:
//
//     Matter.<fabric>.<OLD>.…   →   Matter.<fabric>.<NEW>.…
//
// The old node row is absorbed rather than deleted, and history moves with it,
// because it is the same unit's history.
//
// ★ THIS DELIBERATELY DOES NOT MOVE A CONFIGURATION ONTO DIFFERENT HARDWARE.
// That operation ("Replace") was built and then removed; do not reintroduce it
// here on the grounds that the rewrite is the same rewrite. It is not the same
// question: a re-pair KNOWS the layout comes back identical because it is the
// same unit on the same firmware, and everything below rests on that.
//
// ★★ WHY THIS IS SAFE AT ALL: NOTHING THAT DECIDES may sit on the incoming
// node — the freshly-paired stranger, not the old row that carries the config.
// Everything the user attached to it falls in one of two buckets, and the
// REGISTRY says which (`on_remap`, in CidReferences.js):
//
//   BLOCK    a routine, watch, time-curve, group, kit, timer or interlock. Each
//            of these decides when or whether something happens — or is read by
//            something that does — so re-pointing it would silently change what
//            the user's logic means. The re-pair refuses; there is no cleanup
//            that makes it safe, and that is why no merge logic exists here.
//   CLEAR    a name someone typed, favourites, the device's own service settings,
//            its job as another service's override indicator. Step 1 removes
//            these before the rewrite, and the caller shows the user the list
//            first. This is how "there is nothing to reconcile" is MADE true
//            rather than merely demanded.
//
// ⚠ The split is not a courtesy, it is correctness: three of these columns key
// on the cid, so an incoming row left in place makes step 2 collide and roll the
// whole re-pair back — and the ones without a constraint simply survive,
// pointing at a cid that now means the OLD device's role.
//
// ★ PROTOCOL-AGNOSTIC. The caller supplies two node cids and nothing else. A
// YoLink node_id IS the vendor deviceId and survives a reset, so YoLink never
// needs a re-pair at all — which is why the adapter is asked for
// `can_remove_node` rather than told.
//
// ★★ A RE-PAIR MUST ALSO RETIRE THE OLD FABRIC ENTRY. Our tables are a
// projection of the fabric, and the fabric is the source. A factory reset wipes
// the device's copy of the fabric but not the CONTROLLER's copy, so the old node
// id is still commissioned and still enumerated. Delete our row without
// unpairing and the next sync reads that entry, finds no matching row, and
// admits it as a brand new device — an auto-named ghost that is permanently
// offline and can never come back. NODE_REMOVE already refuses for exactly this
// reason ("the next sync rebuilds it from the vendor account"); the same rule
// binds here. That is why a re-pair demands `can_remove_node` up front.

import { log, isAutoName } from '../../../shared/Utils.js';
import { parseId, isProtocolCid, nodeCidOf } from '../../../shared/cid.js';
import { BLOCK } from '../../../shared/RoutineBlocks.js';
import {
    CID_REFERENCES,
    sweepCidReferences,
    refreshMemory,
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

// Which columns sync mints itself, which columns a re-pair can clean up, and
// which forbid one outright are all declared in the REGISTRY as `on_remap` —
// there is
// deliberately no second list of them here. A copy in this file is exactly the
// drift CidReferences exists to prevent, and the boot audit already demands the
// field from every column that can name a service.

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
     * Is this node one half of a re-pair, and which half?
     *
     * ONE question answering BOTH things the UI needs, because they are the same
     * identity collision read from opposite ends:
     *
     *   direction: 'adopt'      this node is the NEWCOMER and an offline node
     *                           carries its identity — offer to continue as it
     *   direction: 'superseded' this node is the OLD one and a live node now
     *                           carries its identity — it is not offline, it is
     *                           DEFUNCT, and its page should say so
     *
     * Nothing is stored (spec §0.2). The prompt shown seconds after commissioning
     * and the label shown on a dead device's page a week later are the same
     * derivation, so they can never disagree, and both stop being true on their
     * own — the offer the moment the user touches the newcomer, the label the
     * moment either node is removed.
     *
     * @param {string} node_cid
     * @returns {Promise<{direction: string, node_cid: string, name: string|null,
     *                    matched_on: string[], can_remap: boolean,
     *                    touched_by: string[]}|null>}
     */
    async offerFor(node_cid) {
        const Self = await this.App.Database.get(
            `SELECT status, ${IDENTITY_COLUMNS.join(', ')} FROM node WHERE node_cid = ?`, [node_cid]);
        if (!Self) return null;

        const Counterpart = await this._identityTwin(node_cid, Self);
        if (!Counterpart) return null;

        // Exactly one of the pair is live. Whichever that is, is the newcomer —
        // the same unit cannot be on the fabric twice, and _identityTwin already
        // refuses the both-online case as two units sharing an identity string.
        const self_is_live = Self.status === 1;
        const direction    = self_is_live ? 'adopt' : 'superseded';
        const subject      = self_is_live ? node_cid : Counterpart.node_cid;

        // The offer only stands while nothing DECIDING sits on the NEWCOMER,
        // whichever side is asking. A label saying "re-paired as X" beside a
        // Re-pair button that would refuse is worse than no label. `discards`
        // rides along so the adopt dialog can name what it will clear.
        const { can_remap, blocked_by, discards } = await this.describeTouched(subject);

        return {
            direction,
            node_cid:   Counterpart.node_cid,
            name:       Counterpart.name,
            matched_on: Counterpart.matched_on,
            can_remap,
            blocked_by,
            discards,
        };
    }

    /**
     * The one other node that carries this node's identity, or null.
     *
     * Both refusals live here rather than in offerFor: an ambiguous match (the
     * columns naming different nodes) and a pair that is both online. Keeping
     * them here is what let the second reader of this question — a
     * findSameUnit() that asked it from the newcomer's side alone — be deleted
     * without changing a single answer.
     */
    async _identityTwin(node_cid, Self) {
        const matches = new Map();

        for (const column of IDENTITY_COLUMNS) {
            const value = Self[column];
            if (value == null || value === '') continue;   // never match on absence

            const rows = await this.App.Database.all(
                `SELECT node_cid, status FROM node WHERE ${column} = ? AND node_cid != ?`,
                [value, node_cid]);

            for (const row of rows) {
                if (!matches.has(row.node_cid)) {
                    matches.set(row.node_cid, { columns: [], status: row.status });
                }
                matches.get(row.node_cid).columns.push(column);
            }
        }

        if (matches.size === 0) return null;

        if (matches.size > 1) {
            log(this.App, 'WARN', 'RemapService',
                `Identity of ${node_cid} matches ${matches.size} nodes ` +
                `(${[...matches.keys()].join(', ')}) — offering nothing`);
            return null;
        }

        const [twin_cid, Match] = [...matches][0];

        // Both live is not a re-pair; it is two units answering to one identity
        // string, and adopting one onto the other would be a disaster that looks
        // like a success.
        if (Self.status === 1 && Match.status === 1) {
            log(this.App, 'WARN', 'RemapService',
                `${node_cid} shares an identity with ONLINE node ${twin_cid} — offering nothing`);
            return null;
        }

        const Named = await this.App.Database.get(
            'SELECT name FROM device WHERE node_cid = ? ORDER BY bridge_cid IS NOT NULL LIMIT 1',
            [twin_cid]);

        return { node_cid: twin_cid, status: Match.status, matched_on: Match.columns, name: Named?.name ?? null };
    }

    /**
     * What the user has attached to each node, split by what a re-pair can do
     * about it — one pass, all nodes.
     *
     * The `CID_REFERENCES` walk run BACKWARDS, bucketed by each column's
     * declared `on_remap`:
     *
     *   blocked_by  the attachment encodes a DECISION — when or whether
     *               something happens — so re-pointing it would silently change
     *               what the user's logic does. No cleanup makes that safe.
     *   discards    cleaned up before the rewrite and named in the dialog: no
     *               decision, restored in one gesture, visibly absent after.
     *
     * ★ THE CLASSIFICATION LIVES IN THE REGISTRY, NOT HERE. A second list in
     * this file is exactly the drift the registry exists to prevent, and the boot
     * audit already demands the field from every column that can name a service.
     * An undeclared column reads as BLOCKING, which withholds the operation
     * rather than quietly discarding something real.
     *
     * ★ WHOLE-TREE, and the ONLY implementation of the question. It was written
     * that way to feed a picker that no longer exists (Replace, removed), and it
     * stays that way because describeTouched — its one caller — is a lookup in
     * the map, so the derived offer and the commit-time gate cannot answer
     * differently. The cost is bounded by the REGISTRY (46 reads), not by the
     * server, so narrowing it to one node buys nothing worth the second code
     * path.
     *
     * ★ The node is taken from `nodeCidOf`, not a `LIKE` prefix. Parsing is
     * exact where a prefix is not: node 3 is a prefix of node 30, which is the
     * hazard the trailing "." guards against everywhere a LIKE survives here.
     *
     * @returns {Promise<Map<string, {blocked_by: string[], discards: string[]}>>}
     */
    async _touchedNodes() {
        const counts = new Map();          // node_cid → { blocked: Map, discard: Map }
        const bump = (node_cid, bucket, key) => {
            if (!counts.has(node_cid)) counts.set(node_cid, { blocked: new Map(), discard: new Map() });
            const Seen = counts.get(node_cid)[bucket];
            Seen.set(key, (Seen.get(key) ?? 0) + 1);
        };

        for (const Reference of CID_REFERENCES) {
            const key = `${Reference.table}.${Reference.column}`;
            if (_HISTORY_TABLES.has(Reference.table)) continue;      // the device reporting is not the user acting
            if (Reference.on_remap === 'structural') continue;        // sync minted it

            const bucket = Reference.on_remap === 'clear' ? 'discard' : 'blocked';

            let rows = [];
            try {
                rows = await this.App.Database.all(
                    `SELECT ${Reference.column} AS v FROM ${Reference.table}
                      WHERE ${Reference.column} IS NOT NULL`);
            } catch (error) {
                // A registry entry for a table this database has not migrated yet.
                log(this.App, 'DEBUG', 'RemapService', `Skipped ${key}: ${error.message}`);
                continue;
            }

            // A non-protocol cid (a Group, Routine or Mode) parses to no node and
            // is skipped, which is why no column has to be classified first.
            for (const row of rows) {
                const node_cid = nodeCidOf(String(row.v));
                if (node_cid) bump(node_cid, bucket, key);
            }
        }

        // ── Two attachments the backwards walk structurally cannot see ───────

        // A device the user renamed. The leading "·" IS the flag that the server
        // still owns a name, so isAutoName is the whole test. It is a DISCARD:
        // the re-pair deletes the new side's device row, so the typed name goes
        // with it and the old device's name takes over — which is the point.
        const Named = await this.App.Database.all(
            'SELECT node_cid, name FROM device WHERE node_cid IS NOT NULL');
        for (const row of Named) {
            if (!isAutoName(row.name)) bump(row.node_cid, 'discard', 'device.name');
        }

        // ★ A service FOLLOWING a time-curve, which BLOCKS. It cannot come out of
        // the walk above: `service_settings.level_curve_cid` names the CURVE, so
        // walking it backwards finds curves, not devices. The device is the row's
        // KEY, not its value — the one relationship in the registry that points
        // the other way.
        let Curved = [];
        try {
            Curved = await this.App.Database.all(
                'SELECT endpoint_cid FROM service_settings WHERE level_curve_cid IS NOT NULL');
        } catch { Curved = []; }
        for (const row of Curved) {
            const node_cid = nodeCidOf(String(row.endpoint_cid));
            if (node_cid) bump(node_cid, 'blocked', 'service_settings.level_curve_cid');
        }

        // Structured, not pre-formatted: the confirm dialog has to render these
        // in the user's own words, and a string like "user_favorites.cid (2)"
        // cannot be translated. `_spell` is for logs and exceptions only.
        const touched = new Map();
        const shape   = Seen => [...Seen].map(([key, count]) => {
            const [table, column] = key.split('.');
            return { table, column, count };
        });
        for (const [node_cid, Buckets] of counts) {
            touched.set(node_cid, {
                blocked_by: shape(Buckets.blocked),
                discards:   shape(Buckets.discard),
            });
        }
        return touched;
    }

    /**
     * May a re-pair onto this node proceed, and what does it cost?
     *
     * ⚠ `can_remap` IS NOT "PRISTINE". A device with favourites, settings and a
     * name of its own can still be re-paired onto — those are cleared first.
     * The question this answers is only whether anything DECIDING sits there.
     *
     * @param {string} node_cid
     * @returns {Promise<{can_remap: boolean, blocked_by: string[], discards: string[]}>}
     */
    async describeTouched(node_cid) {
        const Entry      = (await this._touchedNodes()).get(node_cid);
        const blocked_by = Entry?.blocked_by ?? [];
        const discards   = Entry?.discards   ?? [];
        return { can_remap: blocked_by.length === 0, blocked_by, discards };
    }

    /**
     * What would move, in the terms the user thinks in.
     *
     * The probe's job is to show that the configuration survives — the answer to
     * "will I lose my groups", which is the whole reason this is taken instead of
     * Remove. Counted through CID_REFERENCES so it cannot drift from what the
     * remap actually does, and reported by TABLE because the client already has
     * words for those things.
     *
     * ★ HISTORY IS IN THE LIST. It is the same unit, so event_log, telemetry and
     * notification_log move with it — see the note on `_HISTORY_TABLES`.
     *
     * @param {string} old_node_cid
     * @returns {Promise<Array<{table: string, count: number}>>}
     */
    async describeMoving(old_node_cid) {
        const moving = [];

        for (const Reference of CID_REFERENCES) {
            if (Reference.on_remap === 'structural') continue;   // sync re-mints it on the new side

            const n = await this._countPrefixed(
                this.App.Database, Reference.table, Reference.column, old_node_cid);
            if (n > 0) moving.push({ table: Reference.table, count: n });
        }
        return moving;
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
     * @param {object} Params
     * @param {string} Params.old_node_cid - the node row the configuration is on
     * @param {string} Params.new_node_cid - the node id the same unit came back as
     * @param {string} [Params.reason]     - logged
     * @returns {Promise<{moved: Map<string, number>, cleared: Map<string, number>,
     *                     orphaned: Map<string, number>, fabric_removed: boolean|null}>}
     *          `cleared` is what the incoming device lost to make room (the minor
     *          attachments the confirm dialog named). fabric_removed is false when
     *          the old fabric entry survived the unpair — the caller must tell the
     *          user about that one, because it comes back as a ghost.
     */
    async remap({ old_node_cid, new_node_cid, reason = 'repair' }) {
        if (!isProtocolCid(old_node_cid) || !isProtocolCid(new_node_cid)) {
            throw new Error('RemapService.remap: both cids must be protocol cids');
        }
        if (old_node_cid === new_node_cid) {
            throw new Error('RemapService.remap: old and new node are the same');
        }

        const OldNode = await this.App.Database.get('SELECT * FROM node WHERE node_cid = ?', [old_node_cid]);
        const NewNode = await this.App.Database.get('SELECT * FROM node WHERE node_cid = ?', [new_node_cid]);
        if (!OldNode) throw new Error(`RemapService.remap: no such node ${old_node_cid}`);
        if (!NewNode) throw new Error(`RemapService.remap: no such node ${new_node_cid}`);

        // ★ VALIDATED HERE, ACTED ON AT THE END. A re-pair that cannot retire the
        // old fabric entry must not start at all: it would commit the whole
        // remap and then leave the ghost it exists to prevent. Checked before
        // the transaction so the refusal costs nothing.
        const Adapter = this.App.adapterFor(OldNode.protocol);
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

        // ⚠ ONLY THE BLOCKERS REFUSE. Minor attachments — the incoming device's
        // own settings, favourites, a name someone typed — are cleaned up in
        // step 1 below, which is what makes "there is nothing to reconcile" TRUE
        // rather than merely required. The caller has already shown the user that
        // list; this is the last check, not the first.
        const { can_remap, blocked_by, discards } = await this.describeTouched(new_node_cid);
        if (!can_remap) {
            throw new Error(
                `RemapService.remap: ${new_node_cid} carries configuration a re-pair cannot ` +
                `re-point (${this._spell(blocked_by)}) — clear it there first`);
        }

        log(this.App, 'INFO', 'RemapService',
            `Re-pair ${old_node_cid} → ${new_node_cid} (${reason})` +
            (discards.length > 0 ? ` — clearing ${this._spell(discards)}` : ''));

        const moved   = new Map();
        const cleared = new Map();

        await this.App.Database.transaction(async (tx) => {

            // 1. The new side's own rows, so the old ones can take their cids.
            //
            //    ★★ THIS IS NOT TIDYING, IT IS THE ONLY THING THAT MAKES THE
            //    REWRITE LEGAL. Three of these columns key on the cid —
            //    device_service.endpoint_cid and service_settings.endpoint_cid are
            //    PRIMARY KEYs, user_favorites is PK (user_id, cid), and `timer`
            //    carries partial UNIQUE indexes on target_cid — so an incoming row
            //    left in place does not merely clutter: step 2 collides with it and
            //    the whole re-pair rolls back. The columns WITHOUT a constraint
            //    are worse, because nothing errors — the row survives, still
            //    naming a cid that now means the OLD device's role.
            // removed-names: not a removal — the old rows take these cids over.
            await tx.run(`DELETE FROM device_service WHERE device_cid IN
                          (SELECT device_cid FROM device WHERE node_cid = ?)`, [new_node_cid]);
            await tx.run('DELETE FROM device WHERE node_cid = ?', [new_node_cid]);

            //    …and everything the registry marks `clear`, by its OWN removal
            //    policy rather than a second vocabulary invented here: `delete`
            //    drops the row, `null_out` drops only the pointer. The user was
            //    shown this list before confirming.
            for (const Reference of CID_REFERENCES) {
                if (Reference.on_remap !== 'clear') continue;

                const n = await this._clearPrefixed(
                    tx, Reference.table, Reference.column, Reference.policy, new_node_cid);
                if (n > 0) cleared.set(`${Reference.table}.${Reference.column}`, n);
            }

            // 2. Every cid column in the registry. Untyped on purpose: a column
            //    that never holds a protocol cid simply matches nothing, so
            //    there is no classification to keep in step with the registry.
            for (const Reference of CID_REFERENCES) {
                const n = await this._substitutePrefix(
                    tx, Reference.table, Reference.column, old_node_cid, new_node_cid);
                if (n > 0) moved.set(`${Reference.table}.${Reference.column}`, n);
            }

            // 3. The node rows. The registry auto-exempts <table>_cid identity
            //    columns, so node.node_cid is not in the walk above and is the
            //    one thing that must be handled by hand.
            // One unit, two rows — collapse to one, keeping the OLD row so its
            // user settings survive (see the header note).
            // removed-names: not a removal — the old row takes this cid over.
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

        this._evict(old_node_cid);                      // that cid names nothing now
        await this._rebuild(new_node_cid);
        // Every table the rewrite touched may be mirrored in memory — group and
        // kit membership, calculated readings, Ranges, placements, interlocks,
        // each service's settings, armed timers — and each mirror still names
        // the OLD cid until it is read again: a group command aimed at nothing,
        // a re-paired lock with no interlock in force, a light no longer
        // following its curve, a timer firing at the old cid. Which mirror reads which table is CidReferences' one list,
        // shared with the sweep.
        const touched = [...moved.keys(), ...cleared.keys()].map(key => key.split('.')[0]);
        await refreshMemory(this.App, touched);
        // The incoming unit made its own calculated readings when it was paired,
        // and the old unit's now sit on the same cids: syncNode keeps the old one
        // of each pair, and makes any the unit can host and does not have.
        await this.App.Calc?.syncNode(new_node_cid);

        await this.App.AutoName?.refreshAll();

        // A re-pair IS the re-point that clears a dangling flag, and nothing
        // else will clear it. A watch left flagged is a watch the engine never
        // loads — a silent outage, not a label.
        const watches = await this.App.Watch?.watchesReaching(new_node_cid) ?? [];
        await this._clearDangling(new_node_cid, watches);

        // The watch engine's own state — held times, reminders — is keyed by
        // the cids just rewritten, so a held When on the unit was timing the
        // old cid and nothing was timing the new one. Each watch reaching it
        // is armed again from what is stored now, the way a save arms it (and,
        // like a save, without firing a time already passed). After the flag is
        // cleared: the engine does not load a dangling watch.
        for (const watch_cid of watches) await this.App.Watch.changed(watch_cid);

        // Last, and expected to find NOTHING. Same unit + same firmware returns an
        // identical layout, so anything reported here means an assumption broke.
        const orphaned = await sweepCidReferences(this.App, { reason: `${reason} ${old_node_cid}→${new_node_cid}` });
        if (orphaned.size > 0) {
            log(this.App, 'WARN', 'RemapService',
                `Sweep after remap repaired rows it should not have found: ` +
                [...orphaned].map(([t, n]) => `${t} -${n}`).join(', '));
        }

        return { moved, cleared, orphaned, fabric_removed };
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

    /**
     * Remove what a node carries in one column, by that column's own policy.
     *
     * `delete` drops the row (a favourite, a settings row); `null_out` drops only
     * the pointer (another service's override indicator, whose row is somebody
     * else's and must survive). Any other policy is not a `clear` column and
     * never reaches here — the registry is the one that decides.
     *
     * Same trailing-"." LIKE as everything else in this file: without it node 3
     * is a prefix of node 30 and clearing one empties the other.
     */
    async _clearPrefixed(db, table, column, policy, node_cid) {
        const where  = `WHERE ${column} = ? OR ${column} LIKE ?`;
        const params = [node_cid, `${node_cid}.%`];
        try {
            const result = policy === 'null_out'
                ? await db.run(`UPDATE ${table} SET ${column} = NULL ${where}`, params)
                : await db.run(`DELETE FROM ${table} ${where}`, params);
            return result?.changes ?? 0;
        } catch (error) {
            log(this.App, 'DEBUG', 'RemapService', `Could not clear ${table}.${column}: ${error.message}`);
            return 0;
        }
    }

    /** `{table, column, count}` rows as one log line. Never shown to a user. */
    _spell(entries) {
        return entries.map(E => `${E.table}.${E.column} (${E.count})`).join('; ');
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

    /**
     * Re-read one node from the database and rebuild its devices and services.
     *
     * `new NodeDef(row)` is how SyncService.ensureNodeIndexed hydrates a node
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
     * Safe because the old node id is gone from the fabric too, retired above:
     * the unit answers to the new cid now and nothing is left to speak for.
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
     * allowed to CLEAR one, so it is called rather than reimplemented — for
     * every watch reaching the unit (Watch.watchesReaching). Routine actions
     * carry their own flag and clear when their target resolves again.
     */
    async _clearDangling(node_cid, watches) {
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

        // An If step dangles on what its TESTS read (migration 3007), so its
        // flag names a test's target rather than its own target_cid. Cleared
        // only once every test it holds resolves again.
        const Ifs_ = await db.all(
            `SELECT routine_cid, execution_order FROM routine_action
              WHERE is_dangling = 1 AND action_type = ?
                AND (dangling_cid = ? OR dangling_cid LIKE ?)`,
            [BLOCK.IF, node_cid, `${node_cid}.%`]);
        for (const If_ of Ifs_) {
            const targets = await db.all(
                `SELECT target_cid FROM routine_condition
                  WHERE routine_cid = ? AND execution_order = ? AND target_cid IS NOT NULL`,
                [If_.routine_cid, If_.execution_order]);
            let all_back = true;
            for (const T_ of targets) {
                if (!await cidExists(this.App, T_.target_cid)) { all_back = false; break; }
            }
            if (!all_back) continue;
            await db.run(
                `UPDATE routine_action SET is_dangling = 0, dangling_cid = NULL
                  WHERE routine_cid = ? AND execution_order = ?`,
                [If_.routine_cid, If_.execution_order]);
            cleared++;
        }

        for (const watch_cid of watches) {
            await deriveWatchDangling(this.App, watch_cid);
        }

        if (cleared > 0 || watches.length > 0) {
            log(this.App, 'INFO', 'RemapService',
                `Re-pointed ${cleared} routine action(s) and re-derived ${watches.length} watch(es) for ${node_cid}`);
        }
    }
}

export default RemapService;
